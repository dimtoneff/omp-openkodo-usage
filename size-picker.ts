import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { KeyEvent } from "@oh-my-pi/pi-tui";
import { jsx } from "@oh-my-pi/pi-tui/jsx-runtime";
import { signal } from "@oh-my-pi/pi-tui/reactive";
import { truncate } from "@oh-my-pi/pi-tui/text/width";
import type { PanelSize } from "./panel";

const SIZES: { id: PanelSize; description: string }[] = [
	{ id: "compact", description: "Condensed layout with standard-size text and bars" },
	{ id: "normal", description: "Standard layout" },
	{ id: "large", description: "Wide 30-cell bars; text stays normal size" },
];

export async function showSizePicker(
	ctx: ExtensionContext,
	current: PanelSize,
	preview: (size: PanelSize, width: number) => string[],
	sample: boolean,
): Promise<PanelSize | undefined> {
	const initial = Math.max(0, SIZES.findIndex((option) => option.id === current));
	return ctx.ui.custom<PanelSize | undefined>(
		(ui, theme, _keybindings, done) => {
			const selected = signal(initial);
			let settled = false;
			const finish = (value: PanelSize | undefined): void => {
				if (settled) return;
				settled = true;
				done(value);
			};
			const paint = (width: number): string[] => {
				const rows: string[] = [theme.bold("Panel size"), ""];
				SIZES.forEach((option, index) => {
					const marker = index === selected() ? "> " : "  ";
					const currentMark = option.id === current ? " (current)" : "";
					rows.push(`${marker}${option.id}${currentMark}  ${theme.fg("dim", option.description)}`);
				});
				rows.push("", theme.fg("dim", sample ? "Preview (sample)" : "Preview"));
				// 9 chrome rows; a terminal shorter than that keeps the chrome and drops the preview.
				const previewHeight = Math.max(0, ui.size().rows - 9);
				rows.push(...preview(SIZES[selected()]!.id, width).slice(0, previewHeight));
				rows.push("", theme.fg("dim", "↑↓ move · Enter apply · Esc cancel"));
				return rows.map((row) => truncate(row, width, "…"));
			};
			const onKey = (key: KeyEvent): boolean => {
				if (key.kind === "release" || settled) return false;
				switch (key.id) {
					case "up":
					case "k":
						selected.update((index) => Math.max(0, index - 1));
						return true;
					case "down":
					case "j":
						selected.update((index) => Math.min(SIZES.length - 1, index + 1));
						return true;
					case "enter":
						finish(SIZES[selected()]!.id);
						return true;
					case "escape":
					case "ctrl+c":
					case "q":
						finish(undefined);
						return true;
					default:
						return false;
				}
			};
			return jsx("canvas", { paint, onKey });
		},
		{ overlay: true, mouse: "off" },
	);
}
