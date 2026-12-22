const RESET = "\x1b[0m";
// Exact lime green (#86b42b) sampled from the user's editor theme; 24-bit so the
// terminal palette cannot mute it.
const GREEN = "\x1b[38;2;134;180;43m";
const RED = "\x1b[31m";
const PEAK_WINDOWS_UTC: readonly (readonly [number, number])[] = [[1, 4], [6, 10]];
const BEIJING_OFFSET_MS = 8 * 3_600_000;

// State Council holiday arrangement as Beijing dates; DeepSeek bills them off-peak all day.
// Refresh yearly; 2028 entries are provisional until the arrangement is announced.
const CN_HOLIDAYS: readonly (readonly [string, string])[] = [
	["2026-09-25", "2026-09-27"], // Mid-Autumn 2026
	["2026-10-01", "2026-10-07"], // National Day 2026
	["2027-01-01", "2027-01-03"], // New Year's Day 2027
	["2027-02-05", "2027-02-13"], // Spring Festival 2027
	["2027-04-03", "2027-04-05"], // Qingming 2027
	["2027-05-01", "2027-05-05"], // Labor Day 2027
	["2027-06-09", "2027-06-09"], // Dragon Boat 2027
	["2027-09-15", "2027-09-15"], // Mid-Autumn 2027
	["2027-10-01", "2027-10-07"], // National Day 2027
	["2028-01-01", "2028-01-03"], // New Year's Day 2028 (provisional)
	["2028-01-26", "2028-01-26"], // Spring Festival 2028 (provisional)
	["2028-04-04", "2028-04-04"], // Qingming 2028 (provisional)
	["2028-05-01", "2028-05-05"], // Labor Day 2028 (provisional)
	["2028-05-28", "2028-05-28"], // Dragon Boat 2028 (provisional)
	["2028-10-01", "2028-10-08"], // National Day + Mid-Autumn 2028 (provisional)
];

function beijingDateKey(now: number): string {
	return new Date(now + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

function isCnHoliday(now: number): boolean {
	const key = beijingDateKey(now);
	return CN_HOLIDAYS.some(([from, to]) => key >= from && key <= to);
}

export function isDeepSeekPeak(now: number): boolean {
	if (isCnHoliday(now)) return false;
	const date = new Date(now);
	const day = date.getUTCDay();
	if (day === 0 || day === 6) return false;
	const hour = date.getUTCHours() + date.getUTCMinutes() / 60;
	return PEAK_WINDOWS_UTC.some(([start, end]) => hour >= start && hour < end);
}

export function deepSeekBadge(now: number): string {
	return ` · ${isDeepSeekPeak(now) ? RED : GREEN}DS${RESET}`;
}
