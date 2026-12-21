export interface OpenKodoUsage {
	plan?: string;
	plan_code?: string;
	email?: string;
	credits_remaining_micros?: number;
	credits_included_micros?: number;
	cost_5h_micros?: number;
	credits_per_5h_micros?: number;
	cost_7d_micros?: number;
	credits_per_week_micros?: number;
	oldest_5h?: string;
	oldest_7d?: string;
	period_end?: string;
	requests_5h?: number;
	requests_7d?: number;
	requests_limit_5h?: number;
}

const DEFAULT_BASE_URL = "https://api.openkodo.ai/v1";
const USAGE_PATH = "/api/plugin/usage";
const USER_AGENT = "omp-openkodo-usage/1.0.0";
const MAX_SERVER_TEXT = 160;
const OPENKODO_DOMAIN = "openkodo.ai";
const LOOPBACK_HOSTS: Record<string, true> = {
	localhost: true,
	"127.0.0.1": true,
	"[::1]": true,
	"::1": true,
};

// CSI/OSC/single-character escapes; must be removed before control characters,
// otherwise the ESC is stripped and the sequence payload leaks through.
const ANSI_ESCAPE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-_])/g;
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;

export function isOpenKodoModel(
	model: { provider?: string; baseUrl?: string } | undefined | null,
): boolean {
	if (!model) return false;
	if (typeof model.provider === "string" && model.provider.trim().toLowerCase() === "openkodo") {
		return true;
	}
	if (typeof model.baseUrl !== "string" || model.baseUrl.trim() === "") return false;
	let hostname: string;
	try {
		hostname = new URL(model.baseUrl).hostname.toLowerCase();
	} catch {
		return false;
	}
	return hostname === OPENKODO_DOMAIN || hostname.endsWith(`.${OPENKODO_DOMAIN}`);
}

export function openKodoUsageUrl(baseUrl?: string): string {
	const raw = typeof baseUrl === "string" && baseUrl !== "" ? baseUrl.trim() : DEFAULT_BASE_URL;
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		throw new Error("invalid OpenKodo base URL");
	}
	const loopback = LOOPBACK_HOSTS[parsed.hostname.toLowerCase()] === true;
	if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
		throw new Error("OpenKodo base URL must use https");
	}
	const root = `${parsed.origin}${parsed.pathname}`
		.replace(/\/+$/, "")
		.replace(/\/v1$/i, "");
	return `${root}${USAGE_PATH}`;
}

export function sanitizeServerText(text: unknown, max = MAX_SERVER_TEXT): string {
	if (typeof text !== "string") return "";
	const cleaned = text
		.replace(ANSI_ESCAPE, " ")
		.replace(CONTROL_CHARS, " ")
		.replace(/\s+/g, " ")
		.trim();
	const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : MAX_SERVER_TEXT;
	return cleaned.length > limit ? cleaned.slice(0, limit) : cleaned;
}

export function redactSecret(text: string, apiKey: string): string {
	if (typeof apiKey !== "string" || apiKey === "") return text;
	return text.split(apiKey).join("[redacted]");
}

export async function fetchOpenKodoUsage(options: {
	baseUrl?: string;
	apiKey: string;
	signal?: AbortSignal;
}): Promise<OpenKodoUsage> {
	const { apiKey, signal } = options;
	const url = openKodoUsageUrl(options.baseUrl);
	const response = await request(url, apiKey, signal);

	let body: unknown;
	try {
		body = await response.json();
	} catch (error) {
		if (signal?.aborted) throw error;
		if (!(error instanceof SyntaxError)) throw new Error("cannot reach OpenKodo");
		body = undefined;
	}
	if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");

	if (response.status === 401 || response.status === 403) throw new Error("invalid API key");
	if (!response.ok) throw new Error(`HTTP ${response.status}${errorDetail(body, apiKey)}`);
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		throw new Error("invalid OpenKodo response");
	}
	return normalizeUsage(body);
}

async function request(url: string, apiKey: string, signal?: AbortSignal) {
	try {
		return await fetch(url, {
			method: "GET",
			headers: {
				accept: "application/json",
				authorization: `Bearer ${apiKey}`,
				"user-agent": USER_AGENT,
			},
			signal,
			redirect: "error",
		});
	} catch (error) {
		if (signal?.aborted) throw error;
		throw new Error("cannot reach OpenKodo");
	}
}

function errorDetail(body: unknown, apiKey: string): string {
	if (typeof body !== "object" || body === null || Array.isArray(body) || !("error" in body)) {
		return "";
	}
	const error = body.error;
	if (typeof error !== "object" || error === null || !("message" in error)) return "";
	const message = error.message;
	if (typeof message !== "string") return "";
	const sanitized = sanitizeServerText(redactSecret(message, apiKey), MAX_SERVER_TEXT);
	return sanitized === "" ? "" : `: ${sanitized}`;
}

function normalizeUsage(source: object): OpenKodoUsage {
	const usage: OpenKodoUsage = {};
	if ("plan" in source && typeof source.plan === "string") usage.plan = source.plan;
	if ("plan_code" in source && typeof source.plan_code === "string") usage.plan_code = source.plan_code;
	if ("email" in source && typeof source.email === "string") usage.email = source.email;
	if ("oldest_5h" in source && typeof source.oldest_5h === "string") usage.oldest_5h = source.oldest_5h;
	if ("oldest_7d" in source && typeof source.oldest_7d === "string") usage.oldest_7d = source.oldest_7d;
	if ("period_end" in source && typeof source.period_end === "string") usage.period_end = source.period_end;
	if ("credits_remaining_micros" in source && isFiniteNumber(source.credits_remaining_micros)) {
		usage.credits_remaining_micros = source.credits_remaining_micros;
	}
	if ("credits_included_micros" in source && isFiniteNumber(source.credits_included_micros)) {
		usage.credits_included_micros = source.credits_included_micros;
	}
	if ("cost_5h_micros" in source && isFiniteNumber(source.cost_5h_micros)) {
		usage.cost_5h_micros = source.cost_5h_micros;
	}
	if ("credits_per_5h_micros" in source && isFiniteNumber(source.credits_per_5h_micros)) {
		usage.credits_per_5h_micros = source.credits_per_5h_micros;
	}
	if ("cost_7d_micros" in source && isFiniteNumber(source.cost_7d_micros)) {
		usage.cost_7d_micros = source.cost_7d_micros;
	}
	if ("credits_per_week_micros" in source && isFiniteNumber(source.credits_per_week_micros)) {
		usage.credits_per_week_micros = source.credits_per_week_micros;
	}
	if ("requests_5h" in source && isFiniteNumber(source.requests_5h)) usage.requests_5h = source.requests_5h;
	if ("requests_7d" in source && isFiniteNumber(source.requests_7d)) usage.requests_7d = source.requests_7d;
	if ("requests_limit_5h" in source && isFiniteNumber(source.requests_limit_5h)) {
		usage.requests_limit_5h = source.requests_limit_5h;
	}
	return usage;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}
