import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { buildPanelLines, formatDuration } from "./panel";
import { fetchOpenKodoUsage, isOpenKodoModel, type OpenKodoUsage } from "./usage";

const WIDGET_KEY = "openkodo.usage";
const ENTRY_TYPE = "openkodo-usage.enabled";
const MODEL_CHECK_MS = 1_000;
const DEFAULT_POLL_MS = 300_000;
const MIN_POLL_MS = 5_000;
const MAX_POLL_MS = 86_400_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_ERROR_LENGTH = 160;

const OPENKODO_SUBCOMMANDS: { name: string; description: string; usage?: string }[] = [
	{ name: "on", description: "Show the OpenKodo usage panel" },
	{ name: "off", description: "Hide the OpenKodo usage panel" },
	{ name: "refresh", description: "Refresh usage now" },
	{ name: "interval", usage: "<seconds>", description: "Set the refresh interval (5s-24h)" },
];

const NO_KEY_ERROR = "no OpenKodo API key configured";
const KEY_RESOLUTION_ERROR = "could not resolve OpenKodo API key";
const TIMEOUT_ERROR = "request timed out";
const UNREACHABLE_ERROR = "cannot reach OpenKodo";

type RefreshMode = "force" | "routine";
type NotifyType = "info" | "warning" | "error";

interface OwnedTimer {
	clear: () => void;
}

interface OpenKodoCompletionItem {
	value: string;
	label: string;
	description?: string;
	nativeDetail?: string;
	state?: string;
}

interface OpenKodoCompletionResult {
	items: OpenKodoCompletionItem[];
	prefix: string;
}

const SAFE_FETCH_ERROR =
	/^(?:HTTP \d{3}(?:: .+)?|invalid API key|cannot reach OpenKodo|invalid OpenKodo base URL|OpenKodo base URL must use https)$/;

/** Only OpenKodo's own sanitized error shapes reach the panel; anything else gets the generic message. */
const fetchErrorMessage = (error: unknown): string => {
	if (error instanceof Error && SAFE_FETCH_ERROR.test(error.message)) {
		return error.message.slice(0, MAX_ERROR_LENGTH);
	}
	return UNREACHABLE_ERROR;
};

const decorateOpenKodoCompletionItems = (
	items: readonly OpenKodoCompletionItem[],
	enabled: boolean,
): OpenKodoCompletionItem[] =>
	items.map(item => {
		if (item.value !== "openkodo" && item.label !== "openkodo") return item;
		return {
			...item,
			description: enabled ? "OpenKodo: on" : "OpenKodo: off",
			state: enabled ? "on" : "off",
		};
	});

export default function openKodoUsageExtension(pi: ExtensionAPI): void {
	let enabled = true;
	let visible = false;
	let shownSignature = "";
	let usage: OpenKodoUsage | undefined;
	let loading = false;
	let error: string | undefined;
	let activeAbort: AbortController | undefined;
	let generation = 0;
	let inFlight = false;
	let queued = false;
	let pollMs = DEFAULT_POLL_MS;
	let modelCheckTimer: OwnedTimer | undefined;
	let pollTimer: OwnedTimer | undefined;
	let notifiedHideFailure = false;
	const installedAutocompleteUis = new WeakSet<object>();

	const isMainTui = (ctx: ExtensionContext): boolean =>
		ctx.agent.kind === "main" && ctx.mode === "tui" && ctx.hasUI;

	const notify = (ctx: ExtensionContext, message: string, type: NotifyType = "info"): void => {
		if (!ctx.hasUI) return;
		try {
			ctx.ui.notify(message, type);
		} catch {
			// A closed UI must not break the panel state machine.
		}
	};

	const logWarn = (message: string, cause?: unknown): void => {
		try {
			const error = cause instanceof Error ? cause.message : cause === undefined ? undefined : String(cause);
			pi.logger.warn(message, error === undefined ? undefined : { error });
		} catch {
			// Logging is best effort.
		}
	};

	const currentModelSignature = (ctx: ExtensionContext): string => {
		const model = ctx.models.current();
		return model ? `${model.provider}\0${model.id}\0${model.baseUrl ?? ""}` : "";
	};

	const invalidateFetch = (): void => {
		generation++;
		activeAbort?.abort();
		activeAbort = undefined;
		inFlight = false;
		queued = false;
	};

	const render = (ctx: ExtensionContext): void => {
		if (!isMainTui(ctx) || !visible) return;
		try {
			ctx.ui.setWidget(WIDGET_KEY, buildPanelLines({ usage, loading, error }, Date.now()), {
				placement: "aboveEditor",
			});
		} catch (cause) {
			logWarn("openkodo: could not render usage panel", cause);
		}
	};

	const removeWidget = (ctx: ExtensionContext, notifyOnFailure: boolean): void => {
		if (!ctx.hasUI) return;
		try {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
		} catch (cause) {
			logWarn("openkodo: could not remove usage panel", cause);
			if (notifyOnFailure && !notifiedHideFailure) {
				notifiedHideFailure = true;
				notify(ctx, "OpenKodo panel could not be hidden", "warning");
			}
		}
	};

	const startFetch = async (ctx: ExtensionContext): Promise<void> => {
		if (!isMainTui(ctx) || !enabled) return;
		const model = ctx.models.current();
		if (!model || !isOpenKodoModel(model)) return;

		generation++;
		const gen = generation;
		const requestSignature = currentModelSignature(ctx);
		const controller = new AbortController();
		activeAbort = controller;
		inFlight = true;
		loading = !usage;
		error = undefined;

		const timeout = ctx.setTimeout(() => {
			if (gen !== generation) return;
			generation++;
			controller.abort();
			activeAbort = undefined;
			inFlight = false;
			queued = false;
			loading = false;
			error = TIMEOUT_ERROR;
			render(ctx);
		}, FETCH_TIMEOUT_MS);

		const isRequestCurrent = (): boolean =>
			gen === generation &&
			isMainTui(ctx) &&
			enabled &&
			isOpenKodoModel(ctx.models.current()) &&
			currentModelSignature(ctx) === requestSignature;

		try {
			let apiKey: string | undefined;
			try {
				apiKey = await ctx.modelRegistry.getApiKey(model, ctx.sessionManager.getSessionId(), {
					signal: controller.signal,
				});
			} catch {
				if (!isRequestCurrent()) return;
				loading = false;
				error = KEY_RESOLUTION_ERROR;
				render(ctx);
				return;
			}
			if (!isRequestCurrent()) return;
			if (!apiKey || apiKey === "N/A") {
				loading = false;
				error = NO_KEY_ERROR;
				render(ctx);
				return;
			}

			const baseUrl =
				model.baseUrl ??
				ctx.modelRegistry.getProviderBaseUrl(model.provider) ??
				"https://api.openkodo.ai/v1";
			let result: OpenKodoUsage;
			try {
				result = await fetchOpenKodoUsage({ baseUrl, apiKey, signal: controller.signal });
			} catch (cause) {
				if (!isRequestCurrent()) return;
				loading = false;
				error = fetchErrorMessage(cause);
				render(ctx);
				return;
			}
			if (!isRequestCurrent()) return;
			usage = result;
			error = undefined;
			loading = false;
			render(ctx);
		} finally {
			ctx.clearTimer(timeout);
			if (gen === generation) {
				activeAbort = undefined;
				inFlight = false;
				if (queued) {
					queued = false;
					if (isRequestCurrent()) void startFetch(ctx);
				}
			}
		}
	};

	const requestRefresh = (ctx: ExtensionContext, mode: RefreshMode): void => {
		if (!isMainTui(ctx) || !enabled || !isOpenKodoModel(ctx.models.current())) return;
		if (!visible || shownSignature !== currentModelSignature(ctx)) {
			applyVisibility(ctx);
			return;
		}
		if (mode === "force") {
			invalidateFetch();
			void startFetch(ctx);
			return;
		}
		if (inFlight) {
			queued = true;
			return;
		}
		void startFetch(ctx);
	};

	const applyVisibility = (ctx: ExtensionContext): void => {
		if (!isMainTui(ctx)) return;
		const shouldShow = enabled && isOpenKodoModel(ctx.models.current());
		if (!shouldShow) {
			invalidateFetch();
			usage = undefined;
			error = undefined;
			loading = false;
			const wasVisible = visible;
			visible = false;
			shownSignature = "";
			if (wasVisible) removeWidget(ctx, true);
			return;
		}
		const signature = currentModelSignature(ctx);
		if (visible && shownSignature === signature) return;
		invalidateFetch();
		usage = undefined;
		error = undefined;
		loading = true;
		visible = true;
		shownSignature = signature;
		render(ctx);
		void startFetch(ctx);
	};

	const clearOwnedTimer = (owned: OwnedTimer | undefined): void => {
		if (!owned) return;
		try {
			owned.clear();
		} catch (cause) {
			logWarn("openkodo: could not clear timer", cause);
		}
	};

	const stopTimers = (): void => {
		clearOwnedTimer(modelCheckTimer);
		modelCheckTimer = undefined;
		clearOwnedTimer(pollTimer);
		pollTimer = undefined;
	};

	const startTimers = (ctx: ExtensionContext): void => {
		if (!isMainTui(ctx)) return;
		stopTimers();
		const modelCheckHandle = ctx.setInterval(() => applyVisibility(ctx), MODEL_CHECK_MS);
		modelCheckTimer = { clear: () => ctx.clearTimer(modelCheckHandle) };
		const pollHandle = ctx.setInterval(() => {
			if (!visible) return;
			requestRefresh(ctx, "routine");
		}, pollMs);
		pollTimer = { clear: () => ctx.clearTimer(pollHandle) };
	};

	const normalizePollMs = (value: unknown): number | undefined => {
		if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
		if (value < MIN_POLL_MS || value > MAX_POLL_MS) return undefined;
		return Math.round(value);
	};

	const readPanelStateFromBranch = (ctx: ExtensionContext): { enabled: boolean; pollMs: number } => {
		const defaults = { enabled: true, pollMs: DEFAULT_POLL_MS };
		try {
			const branch = ctx.sessionManager.getBranch();
			for (let index = branch.length - 1; index >= 0; index--) {
				const entry = branch[index]!;
				if (entry.type === "reset_boundary") return defaults;
				if (entry.type === "custom" && entry.customType === ENTRY_TYPE) {
					const data = entry.data as { enabled?: unknown; pollMs?: unknown } | undefined;
					return {
						enabled: data?.enabled !== false,
						pollMs: normalizePollMs(data?.pollMs) ?? DEFAULT_POLL_MS,
					};
				}
			}
		} catch (cause) {
			logWarn("openkodo: could not read panel state", cause);
		}
		return defaults;
	};

	const resetSessionState = (ctx: ExtensionContext): void => {
		stopTimers();
		invalidateFetch();
		if (visible) removeWidget(ctx, false);
		usage = undefined;
		error = undefined;
		loading = false;
		visible = false;
		shownSignature = "";
		const restored = readPanelStateFromBranch(ctx);
		enabled = restored.enabled;
		pollMs = restored.pollMs;
		startTimers(ctx);
		applyVisibility(ctx);
	};

	const installAutocompleteState = (ctx: ExtensionContext): void => {
		if (!isMainTui(ctx) || installedAutocompleteUis.has(ctx.ui)) return;
		installedAutocompleteUis.add(ctx.ui);
		ctx.ui.addAutocompleteProvider(
			current =>
				new Proxy(current, {
					get(target, prop) {
						const value = Reflect.get(target, prop, target);
						const decorate = (result: unknown) => {
							if (!result || typeof result !== "object") return result;
							const completion = result as OpenKodoCompletionResult;
							if (!Array.isArray(completion.items)) return result;
							return {
								...completion,
								items: decorateOpenKodoCompletionItems(completion.items, enabled),
							};
						};
						if (prop === "getSuggestions" && typeof value === "function") {
							return async (...args: unknown[]) => {
								const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
								return decorate(result);
							};
						}
						if (prop === "trySyncSlashCompletion" && typeof value === "function") {
							return (...args: unknown[]) =>
								decorate((value as (...a: unknown[]) => unknown).apply(target, args));
						}
						if (prop === "trySyncMidPromptSlashCompletion" && typeof value === "function") {
							return (...args: unknown[]) =>
								decorate((value as (...a: unknown[]) => unknown).apply(target, args));
						}
						return typeof value === "function" ? value.bind(target) : value;
					},
				}),
		);
	};

	const setEnabled = (next: boolean, ctx: ExtensionContext): void => {
		const changed = enabled !== next;
		enabled = next;
		if (changed) {
			try {
				pi.appendEntry(ENTRY_TYPE, { enabled, pollMs });
			} catch (cause) {
				notify(
					ctx,
					`OpenKodo panel is ${enabled ? "on" : "off"} for this session, but the setting could not be saved`,
					"warning",
				);
				logWarn("openkodo: could not save panel toggle", cause);
			}
		}
		applyVisibility(ctx);
		const offProvider = !isOpenKodoModel(ctx.models.current());
		notify(
			ctx,
			`OpenKodo panel: ${enabled ? "on" : "off"}${
				enabled && offProvider ? " (visible when an OpenKodo model is active)" : ""
			}`,
		);
	};

	const setPollMs = (seconds: number, ctx: ExtensionContext): void => {
		const next = normalizePollMs(seconds * 1000);
		if (next === undefined) {
			notify(
				ctx,
				`Refresh interval must be between ${MIN_POLL_MS / 1000} and ${MAX_POLL_MS / 1000} seconds`,
				"warning",
			);
			return;
		}
		pollMs = next;
		try {
			pi.appendEntry(ENTRY_TYPE, { enabled, pollMs });
		} catch (cause) {
			notify(
				ctx,
				`OpenKodo refresh interval is ${formatDuration(pollMs)} for this session, but the setting could not be saved`,
				"warning",
			);
			logWarn("openkodo: could not save refresh interval", cause);
		}
		startTimers(ctx);
		notify(ctx, `OpenKodo refresh interval: ${formatDuration(pollMs)}`);
	};

	pi.registerCommand("openkodo", {
		description: "Toggle, refresh or configure the OpenKodo usage panel",
		getArgumentCompletions: (prefix: string) => {
			if (prefix.includes(" ")) return null;
			const lower = prefix.toLowerCase();
			const matches = OPENKODO_SUBCOMMANDS.filter(subcommand => subcommand.name.startsWith(lower)).map(
				subcommand => ({
					value: `${subcommand.name} `,
					label: subcommand.name,
					description: subcommand.description,
					hint: subcommand.name.slice(lower.length) + (subcommand.usage ? ` ${subcommand.usage}` : ""),
				}),
			);
			return matches.length > 0 ? matches : null;
		},
		handler: async (args, ctx) => {
			if (!isMainTui(ctx)) {
				notify(ctx, "OpenKodo panel is only available in the TUI", "warning");
				return;
			}
			const raw = args.trim().toLowerCase();
			const intervalMatch = /^interval(?:\s+(\S+))?$/.exec(raw);
			if (intervalMatch) {
				const argument = intervalMatch[1];
				if (argument === undefined) {
					notify(ctx, `OpenKodo refresh interval: ${formatDuration(pollMs)}`);
					return;
				}
				const seconds = Number(argument);
				if (!Number.isFinite(seconds)) {
					notify(ctx, "Usage: /openkodo interval <seconds>", "warning");
					return;
				}
				setPollMs(seconds, ctx);
				return;
			}
			if (raw === "refresh") {
				if (!enabled || !isOpenKodoModel(ctx.models.current())) {
					notify(ctx, "OpenKodo panel is only shown with an OpenKodo model while on", "warning");
					return;
				}
				requestRefresh(ctx, "force");
				notify(ctx, "Refreshing OpenKodo usage");
				return;
			}
			if (!raw) {
				setEnabled(!enabled, ctx);
				return;
			}
			if (raw === "on" || raw === "off") {
				setEnabled(raw === "on", ctx);
				return;
			}
			notify(ctx, "Usage: /openkodo [on|off|refresh|interval <seconds>]", "warning");
		},
	});

	pi.on("session_start", (_event, ctx) => {
		if (!isMainTui(ctx)) return;
		const restored = readPanelStateFromBranch(ctx);
		enabled = restored.enabled;
		pollMs = restored.pollMs;
		usage = undefined;
		error = undefined;
		loading = false;
		visible = false;
		shownSignature = "";
		startTimers(ctx);
		applyVisibility(ctx);
		installAutocompleteState(ctx);
	});

	pi.on("session_switch", (_event, ctx) => {
		if (!isMainTui(ctx)) return;
		resetSessionState(ctx);
		installAutocompleteState(ctx);
	});

	pi.on("session_branch", (_event, ctx) => {
		if (!isMainTui(ctx)) return;
		resetSessionState(ctx);
	});

	pi.on("session_tree", (_event, ctx) => {
		if (!isMainTui(ctx)) return;
		resetSessionState(ctx);
	});

	pi.on("session_clear", (_event, ctx) => {
		if (!isMainTui(ctx)) return;
		resetSessionState(ctx);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		stopTimers();
		invalidateFetch();
		if (visible) removeWidget(ctx, false);
		visible = false;
		shownSignature = "";
	});
}
