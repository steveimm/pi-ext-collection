import { getSelectListTheme, type ExtensionCommandContext, type Theme } from "@earendil-works/pi-coding-agent";
import { Editor, matchesKey, SelectList, Text, truncateToWidth, visibleWidth, type SelectItem } from "@earendil-works/pi-tui";

export const CLEAR_OPTION = "off";

export type OverrideSelectorItem = { value: string; label: string; on: boolean };
export type OverrideSelectorOptions = {
	getItems: () => OverrideSelectorItem[];
	getPreview: () => string;
	toggle: (value: string) => void;
	validateDraft: (draft: string) => string | undefined;
	remove: (value: string) => void;
};

const PLACEHOLDER = "Type the override as a JSON object, such as {\"reasoning_strength\": \"low\"}";

/** Draws dialog lines inside a rounded border, like the other extensions' dialogs. */
function frame(lines: readonly string[], width: number, theme: Theme): string[] {
	const inner = Math.max(1, width - 4);
	const border = (text: string) => theme.fg("border", text);
	return [
		border(`╭${"─".repeat(Math.max(0, width - 2))}╮`),
		...lines.map(line => `${border("│")} ${truncateToWidth(line, inner, "…", true)} ${border("│")}`),
		border(`╰${"─".repeat(Math.max(0, width - 2))}╯`),
	];
}

export function showOverrideSelector(ctx: ExtensionCommandContext, options: OverrideSelectorOptions): Promise<void> {
	return ctx.ui.custom<void>((tui, theme, _keys, done) => {
		let closed = false;
		let mode: "list" | "create" | "confirm" = "list";
		let confirmValue: string | undefined;
		let notice = "";
		let list: SelectList;
		let source: SelectItem[] = [];
		// Reuse Pi's own editor for the draft: cursor, arrows, paste, and scrolling for free.
		const editor = new Editor(tui, { borderColor: text => theme.fg("borderMuted", text), selectList: getSelectListTheme() });
		editor.disableSubmit = true;
		editor.focused = true;
		const finish = () => {
			if (closed) return;
			closed = true;
			done();
		};
		function rebuild() {
			const previous = list?.getSelectedItem()?.value;
			source = options.getItems().map(item => ({
				value: item.value,
				label: `${item.on ? "●" : "○"} ${item.label}`,
			}));
			list = new SelectList(source, 10, getSelectListTheme());
			list.setSelectedIndex(Math.max(0, source.findIndex(item => item.value === previous)));
		}
		function enterCreateMode() {
			mode = "create";
			notice = "";
			editor.setText("");
		}
		function exitCreateMode() {
			mode = "list";
			notice = "";
			editor.setText("");
			rebuild();
		}
		function enterConfirmMode(value: string) {
			mode = "confirm";
			confirmValue = value;
		}
		function exitConfirmMode() {
			mode = "list";
			confirmValue = undefined;
			rebuild();
		}
		rebuild();
		const title = new Text(theme.fg("accent", theme.bold("Chat template kwargs")), 0, 0);
		const hint = (key: string, action: string) => theme.style(key, { fg: "text", bold: true }) + theme.fg("dim", ` ${action}`);
		const listHints = new Text([hint("↑/↓", "select"), hint("space", "toggle"), hint("n", "new"), hint("d", "delete"), hint("esc", "close")].join(" · "), 0, 0);
		const createHints = new Text([hint("enter", "save"), hint("shift+enter", "newline"), hint("esc", "back")].join(" · "), 0, 0);
		const confirmHints = new Text([hint("enter", "delete"), hint("esc", "back")].join(" · "), 0, 0);
		return {
			capturesViewportInput: true,
			render(width: number) {
				const inner = Math.max(1, width - 4);
				const lines = [...title.render(inner)];
				if (mode === "list") {
					const text = truncateToWidth(options.getPreview(), inner);
					lines.push(theme.bg("selectedBg", text + " ".repeat(Math.max(0, inner - visibleWidth(text)))));
					lines.push(...(source.length === 0 ? [theme.fg("dim", "No saved overrides. Press n to create one.")] : list.render(inner)));
					lines.push(theme.fg("dim", "─".repeat(inner)));
					lines.push(...listHints.render(inner));
				} else if (mode === "create") {
					lines.push(theme.fg("dim", PLACEHOLDER));
					lines.push(...editor.render(inner));
					if (notice) lines.push(theme.fg("warning", notice));
					lines.push(...createHints.render(inner));
				} else {
					lines.push(theme.fg("warning", "Delete this override?"));
					lines.push(theme.fg("text", confirmValue ?? ""));
					lines.push(theme.fg("dim", "─".repeat(inner)));
					lines.push(...confirmHints.render(inner));
				}
				return frame(lines, width, theme);
			},
			handleInput(data: string) {
				if (matchesKey(data, "escape")) {
					if (mode === "create") exitCreateMode();
					else if (mode === "confirm") exitConfirmMode();
					else finish();
				} else if (mode === "create") {
					if (matchesKey(data, "enter")) {
						const error = options.validateDraft(editor.getExpandedText());
						if (error === undefined) exitCreateMode();
						else notice = error;
					} else {
						editor.handleInput(data);
					}
				} else if (mode === "confirm") {
					if (matchesKey(data, "enter") && confirmValue) {
						options.remove(confirmValue);
						exitConfirmMode();
					}
				} else if (matchesKey(data, "n")) {
					enterCreateMode();
				} else if (matchesKey(data, "d")) {
					const item = list.getSelectedItem();
					if (item) enterConfirmMode(item.value);
				} else if (matchesKey(data, "space")) {
					const item = list.getSelectedItem();
					if (item) {
						options.toggle(item.value);
						rebuild();
					}
				} else {
					list.handleInput(data);
				}
				tui.requestRender();
			},
			invalidate() { title.invalidate(); list.invalidate(); editor.invalidate(); listHints.invalidate(); createHints.invalidate(); confirmHints.invalidate(); },
			dispose() { closed = true; },
		};
	});
}
