import { truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { deepSeekBadge } from "./deepseek";
import { sanitizeServerText, type OpenKodoUsage } from "./usage";

export type PanelSize = "compact" | "normal" | "large";
export type PanelAlign = "left" | "right";

const NORMAL_BAR_WIDTH = 28;
const LARGE_BAR_WIDTH = 30;
const MAX_LINES = 10;
const MAX_TEXT = 160;

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";

const FILLED = "█";
const EMPTY = "░";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export function alignPanelLines(lines: string[], columns: number, align: PanelAlign): string[] {
	if (align === "left") return lines;
	const meterWidth = lines.reduce(
		(widest, line) => (line.includes("█") || line.includes("░") ? Math.max(widest, visibleWidth(line)) : widest),
		0,
	);
	const meterPad = Math.max(0, columns - meterWidth);
	return lines.map((line) => {
		if (line === "") return line;
		if (line.includes("█") || line.includes("░")) return " ".repeat(meterPad) + line;
		const pad = columns - visibleWidth(line);
		return pad > 0 ? " ".repeat(pad) + line : line;
	});
}
const WINDOW_5H_MS = 5 * HOUR_MS;
const WINDOW_7D_MS = 7 * DAY_MS;

function groupThousands(digits: string): string {
	return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function finiteOrZero(value: number | null | undefined): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function formatCommas(n: number | undefined | null): string {
	const value = Math.trunc(finiteOrZero(n));
	const sign = value < 0 ? "-" : "";
	return sign + groupThousands(Math.abs(value).toString());
}

export function formatUsd(micros: number | undefined | null): string {
	if (typeof micros !== "number" || !Number.isFinite(micros)) return "$0.00";
	const cents = Math.round(Math.abs(micros) / 10_000);
	const sign = micros < 0 && cents > 0 ? "-" : "";
	const dollars = Math.floor(cents / 100);
	const remainder = (cents % 100).toString().padStart(2, "0");
	return `${sign}$${groupThousands(dollars.toString())}.${remainder}`;
}

export function percent(used: number, limit: number): number {
	if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return 0;
	const value = (used / limit) * 100;
	return Math.min(999, Math.max(0, value));
}

export function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "0s";
	if (ms < 60_000) return `${Math.round(ms / 1_000)}s`;
	if (ms < HOUR_MS) return `${Math.round(ms / 60_000)}m`;
	const days = Math.floor(ms / DAY_MS);
	const hours = Math.floor((ms % DAY_MS) / HOUR_MS);
	if (days >= 1) return hours === 0 ? `${days}d` : `${days}d${hours}h`;
	const minutes = Math.floor((ms % HOUR_MS) / 60_000);
	return minutes === 0 ? `${hours}h` : `${hours}h${minutes}m`;
}

export function untilWindowStart(
	oldest: string | undefined,
	windowMs: number,
	now: number,
): string {
	const started = typeof oldest === "string" ? Date.parse(oldest) : Number.NaN;
	if (!Number.isFinite(started)) return "no usage yet";
	const remaining = windowMs - (now - started);
	if (!Number.isFinite(remaining) || remaining <= 0) return "frees up now";
	return `frees up in ${formatDuration(remaining)}`;
}

function renewalSuffix(periodEnd: string | undefined, now: number): string {
	const ends = typeof periodEnd === "string" ? Date.parse(periodEnd) : Number.NaN;
	if (!Number.isFinite(ends)) return "";
	const remaining = ends - now;
	if (!Number.isFinite(remaining) || remaining <= 0) return "renews now";
	return `renews in ${formatDuration(remaining)}`;
}

function renderBar(value: number, size: PanelSize): string {
	const width = size === "large" ? LARGE_BAR_WIDTH : NORMAL_BAR_WIDTH;
	const color = value >= 90 ? RED : value >= 70 ? YELLOW : GREEN;
	const fill = Math.round((Math.min(100, Math.max(0, value)) / 100) * width);
	return `${color}${FILLED.repeat(fill)}${DIM}${EMPTY.repeat(width - fill)}${RESET}`;
}

interface Meter {
	label: string;
	used: number;
	limit: number;
	suffix: string;
}

function renderMeter(meter: Meter, spend: string, spendWidth: number, size: PanelSize): string {
	const value = percent(meter.used, meter.limit);
	const percentText = `${Math.round(value)}%`.padStart(4);
	const suffix = meter.suffix ? `   ${meter.suffix}` : "";
	return `${meter.label.padEnd(7)} ${renderBar(value, size)} ${percentText}  ${spend.padEnd(spendWidth)}${suffix}`.trimEnd();
}

function boxPanel(lines: string[], width?: number): string[] {
	const widest = lines.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
	const labelWidth = visibleWidth(lines[0] ?? "");
	const cap =
		typeof width === "number" && Number.isFinite(width)
			? Math.max(6, Math.floor(width))
			: Number.POSITIVE_INFINITY;
	// The top border spends 5 cells on "╭─ ", " " and "╮", so the box must be at least
	// labelWidth + 5 wide or the label (header plus badge) gets truncated away.
	const boxWidth = Math.min(Math.max(widest + 4, labelWidth + 5), cap);
	const inner = Math.max(0, boxWidth - 4);
	const label = truncate(lines[0] ?? "", Math.max(0, boxWidth - 5), "…");
	const dashes = Math.max(0, boxWidth - 5 - visibleWidth(label));
	const top = `${DIM}╭─ ${RESET}${label}${DIM} ${"─".repeat(dashes)}╮${RESET}`;
	const body = lines.slice(1).map((line) => {
		const text = truncate(line, inner, "…");
		const pad = Math.max(0, inner - visibleWidth(text));
		return `${DIM}│${RESET} ${text}${" ".repeat(pad)} ${DIM}│${RESET}`;
	});
	const bottom = `${DIM}╰${"─".repeat(Math.max(0, boxWidth - 2))}╯${RESET}`;
	return [top, ...body, bottom];
}

function withDeepSeekBadge(lines: string[], now: number): string[] {
	if (lines.length === 0) return [deepSeekBadge(now)];
	return [`${lines[0]}${deepSeekBadge(now)}`, ...lines.slice(1)];
}

export function buildPanelLines(
	state: { usage?: OpenKodoUsage; loading: boolean; error?: string },
	now: number,
	size: PanelSize = "normal",
	width?: number,
): string[] {
	const compact = size === "compact";
	const header = `${BOLD}OpenKodo${RESET}`;
	const errorText = state.error ? sanitizeServerText(state.error, MAX_TEXT) : "";
	const errorLine = `${DIM}${errorText}${RESET}`;
	const usage = state.usage;

	if (!usage) {
		const lines = compact ? [] : [header];
		if (state.loading) lines.push(`${DIM}loading usage…${RESET}`);
		else {
			lines.push(`${DIM}usage unavailable${RESET}`);
			if (errorText) lines.push(errorLine);
		}
		return boxPanel(withDeepSeekBadge(lines, now).slice(0, MAX_LINES - 1), width);
	}

	const plan = sanitizeServerText(usage.plan, MAX_TEXT);
	const planCode = sanitizeServerText(usage.plan_code, MAX_TEXT);
	const email = sanitizeServerText(usage.email, MAX_TEXT);
	const planText = plan && planCode ? `${plan} (${planCode})` : plan || (planCode ? `(${planCode})` : "");
	const meta = [planText, email].filter((part) => part.length > 0);
	const title = meta.length > 0 ? `${header}  ·  ${meta.join("  ·  ")}` : header;

	const included = Math.max(0, finiteOrZero(usage.credits_included_micros));
	const remaining = Math.max(0, finiteOrZero(usage.credits_remaining_micros));
	const meters: Meter[] = [];

	if (included > 0) {
		meters.push({
			label: "month",
			used: Math.max(0, included - remaining),
			limit: included,
			suffix: renewalSuffix(usage.period_end, now),
		});
	}

	const limit5h = Math.max(0, finiteOrZero(usage.credits_per_5h_micros));
	if (limit5h > 0) {
		meters.push({
			label: "5 hours",
			used: Math.max(0, finiteOrZero(usage.cost_5h_micros)),
			limit: limit5h,
			suffix: untilWindowStart(usage.oldest_5h, WINDOW_5H_MS, now),
		});
	}

	const limit7d = Math.max(0, finiteOrZero(usage.credits_per_week_micros));
	if (limit7d > 0) {
		meters.push({
			label: "7 days",
			used: Math.max(0, finiteOrZero(usage.cost_7d_micros)),
			limit: limit7d,
			suffix: untilWindowStart(usage.oldest_7d, WINDOW_7D_MS, now),
		});
	}

	const spends = meters.map((meter) => `${formatUsd(meter.used)} / ${formatUsd(meter.limit)}`);
	const spendWidth = spends.reduce((widest, spend) => Math.max(widest, spend.length), 0);

	const requests5h = Math.max(0, finiteOrZero(usage.requests_5h));
	const requests7d = Math.max(0, finiteOrZero(usage.requests_7d));
	const requestsLimit5h = Math.max(0, finiteOrZero(usage.requests_limit_5h));

	let footer = `${DIM}credits${RESET} ${BOLD}${formatUsd(remaining)}${RESET} remaining`;
	if (requestsLimit5h > 0) {
		footer += `   ·   ${formatCommas(requests5h)} / ${formatCommas(requestsLimit5h)} requests (5h)`;
	}
	footer += `   ·   ${formatCommas(requests7d)} requests (7d)`;

	const compactMeta = [
		plan || planCode,
		email,
		`${formatUsd(remaining)} left`,
		requestsLimit5h > 0 ? `${formatCommas(requests5h)}/${formatCommas(requestsLimit5h)} (5h)` : "",
	].filter((part) => part.length > 0);
	const compactTitle = `${header}${compactMeta.length > 0 ? `  ·  ${compactMeta.join("  ·  ")}` : ""}`;

	const rows = meters.map((meter, index) => renderMeter(meter, spends[index] ?? "", spendWidth, size));
	const lines = compact ? [compactTitle, ...rows] : [title, "", ...rows, "", footer];
	if (errorText) lines.push(errorLine);
	return boxPanel(withDeepSeekBadge(lines, now).slice(0, MAX_LINES - 1), width);
}
