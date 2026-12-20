import { CustomEditor, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

/** Other extensions emit `{ key, text }` on this channel to show text in the input box's bottom border. Omit text to remove it. */
export const INPUT_STATUS_CHANNEL = "pi-better-ui:input-status";

type BorderRenderer = { renderBottomBorder(this: CustomEditor, width: number, hiddenLineCount: number): string };

export function registerInputStatus(pi: ExtensionAPI, redraw: () => void): void {
	const statuses = new Map<string, string>();
	let theme: (() => Theme) | undefined;
	pi.events.on(INPUT_STATUS_CHANNEL, data => {
		const { key, text } = (data ?? {}) as { key?: unknown; text?: unknown };
		if (typeof key !== "string") return;
		if (typeof text === "string" && text) statuses.set(key, text);
		else statuses.delete(key);
		redraw();
	});

	// Patching the class instead of replacing the editor keeps extensions that wrap Pi's editor, such as pi-background, working.
	const prototype = CustomEditor.prototype as unknown as Partial<BorderRenderer>;
	const original = typeof prototype.renderBottomBorder === "function" ? prototype.renderBottomBorder : undefined;
	const saved = original ? Object.getOwnPropertyDescriptor(prototype, "renderBottomBorder") : undefined;
	let warned = false;
	let patch: BorderRenderer["renderBottomBorder"] | undefined;
	if (original) {
		patch = function renderBottomBorder(this: CustomEditor, width: number, hiddenLineCount: number): string {
			const text = theme && statuses.size ? ` ${[...statuses.values()].join(" · ")} ` : "";
			if (!text || visibleWidth(text) + 8 > width) return original.call(this, width, hiddenLineCount);
			return original.call(this, width - visibleWidth(text) - 1, hiddenLineCount) + theme!().fg("muted", text) + this.borderColor("─");
		};
	}

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		if (!patch) {
			if (!warned) {
				warned = true;
				ctx.ui.notify("pi-better-ui input status is not available with this Pi input editor.", "warning");
			}
			return;
		}
		theme = () => ctx.ui.theme;
		prototype.renderBottomBorder = patch;
	});
	pi.on("session_shutdown", () => {
		theme = undefined;
		if (!patch || prototype.renderBottomBorder !== patch) return;
		if (saved) Object.defineProperty(prototype, "renderBottomBorder", saved);
		else delete (prototype as Partial<BorderRenderer>).renderBottomBorder;
	});
}
