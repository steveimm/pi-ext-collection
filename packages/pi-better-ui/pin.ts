import {
	getMarkdownTheme, getSelectListTheme, type ExtensionAPI, type ExtensionContext, type SessionEntry, type Theme,
} from "@earendil-works/pi-coding-agent";
import {
	HStack, isViewportTUI, Markdown, matchesKey, ScrollView, SelectList,
	stripTerminalSequences, Text, truncateToWidth, VStack, type Component, type TUI,
} from "@earendil-works/pi-tui";
import type { LAYOUT_NODE as PiTuiLayoutNode } from "@earendil-works/pi-tui/dist/layout-node.js";

// pi-tui keeps its layout key out of the package entry, and Pi only maps entry imports for installed extensions.
// Symbol.for returns the same key pi-tui registers. The type-only import above is removed from the emitted code.
const LAYOUT_NODE: typeof PiTuiLayoutNode = Symbol.for("@earendil-works/pi-tui/layout-node") as typeof PiTuiLayoutNode;

export const PIN_ENTRY_TYPE = "pi-better-ui/pin";
export type PinMessage = { id: string; role: "user" | "assistant"; text: string };
export type PinState = { message: PinMessage | undefined; requestRender: () => void; unpin: () => void };

export function pinnableMessages(entries: readonly SessionEntry[]): PinMessage[] {
	return entries.flatMap(entry => {
		if (entry.type !== "message" || (entry.message.role !== "user" && entry.message.role !== "assistant")) return [];
		const { role, content } = entry.message;
		const text = typeof content === "string" ? content : content.map(block =>
			block.type === "text" ? block.text : block.type === "image" ? "[Image]" : "").filter(Boolean).join("\n\n");
		return text.trim() ? [{ id: entry.id, role, text }] : [];
	});
}

export function pinnedMessage(entries: readonly SessionEntry[]): PinMessage | undefined {
	const saved = [...entries].reverse().find(entry => entry.type === "custom" && entry.customType === PIN_ENTRY_TYPE);
	const data = saved?.type === "custom" ? saved.data as { id?: string | null } | undefined : undefined;
	return data?.id ? pinnableMessages(entries).find(message => message.id === data.id) : undefined;
}

const roleLabel = (message: PinMessage) => message.role === "user" ? "You" : "Assistant";
// The close button is " x " at the right end of the pinned pane's heading.
const CLOSE_WIDTH = 3;

export function createPinLayout(tui: TUI, chat: Component, state: PinState, theme: () => Theme) {
	let displayed: PinMessage | undefined;
	const content = new Markdown("", 1, 0, getMarkdownTheme());
	const scroll = new ScrollView(content, { overscroll: "contain", scrollbar: "auto" });
	const heading: Component = {
		render(width) {
			if (displayed !== state.message) {
				displayed = state.message;
				content.setText(displayed?.text ?? "");
				scroll.scrollToStart();
			}
			const title = theme().fg("accent", ` Pinned · ${displayed ? roleLabel(displayed) : ""}`);
			if (width <= CLOSE_WIDTH) return [truncateToWidth(title, width)];
			return [`${truncateToWidth(title, width - CLOSE_WIDTH, "…", true)} ${theme().style("x", { fg: "text", bold: true })} `];
		},
		invalidate() { content.invalidate(); },
	};
	const pane: Component = new VStack([
		{ component: heading, grow: 0, shrink: 0 },
		{ component: scroll, basis: 0, grow: 1, minSize: 1 },
	]);
	pane.handleMouse = event => {
		if (event.type === "wheel") {
			scroll.scrollBy(event.wheelDelta ?? 0);
			return { handled: true };
		}
		const onClose = event.y === 0 && event.width > CLOSE_WIDTH && event.x >= event.width - CLOSE_WIDTH && event.button === "left";
		if (!onClose || (event.type !== "press" && event.type !== "click")) return;
		if (event.type === "click") state.unpin();
		return { handled: true };
	};
	const divider: Component = {
		render() { return Array.from({ length: tui.terminal.rows }, () => theme().fg("dim", "│")); },
		invalidate() {},
	};
	const root = new HStack([chat, divider, pane]);
	root[LAYOUT_NODE] = () => {
		const width = tui.terminal.columns;
		const right = Math.floor(Math.max(0, width - 1) / 3);
		return {
			type: "hstack", gap: 0, align: "stretch",
			entries: state.message ? [
				{ component: chat, basis: width - right - 1 },
				{ component: divider, basis: 1 },
				{ component: pane, basis: right },
			] : [{ component: chat, basis: width }],
		};
	};
	return { root, scroll, pane };
}

export async function showPinList(ctx: ExtensionContext, state: PinState, pin: (message: PinMessage | undefined) => void): Promise<void> {
	const messages = pinnableMessages(ctx.sessionManager.getBranch()).reverse();
	await ctx.ui.custom<void>((tui, theme, keys, done) => {
		let pageSize = 1;
		let list: SelectList;
		let listHeight = 0;
		let notice = "";
		const items = messages.map(message => ({
			value: message.id,
			label: `${roleLabel(message)}: ${stripTerminalSequences(message.text).replace(/\s+/gu, " ").slice(0, 200)}`,
		}));
		const hint = (key: string, action: string) => theme.style(key, { fg: "text", bold: true }) + theme.fg("dim", ` ${action}`);
		const border = (text: string) => theme.fg("border", text);
		const selected = () => messages.find(message => message.id === list.getSelectedItem()?.value);
		function resizeList(height: number) {
			if (height === listHeight) return;
			const current = list?.getSelectedItem()?.value ?? state.message?.id;
			list = new SelectList(items, height, getSelectListTheme());
			list.setSelectedIndex(Math.max(0, items.findIndex(item => item.value === current)));
			listHeight = height;
		}
		resizeList(8);
		return {
			capturesViewportInput: true,
			render(width) {
				const inner = Math.max(1, width - 4);
				const current = selected();
				const actions = [hint("↑/↓", "select")];
				if (current) actions.push(current.id === state.message?.id ? hint("x", "unpin") : hint("p", "pin"));
				actions.push(hint("esc", "close"));
				const footer = [theme.fg("dim", "─".repeat(inner)),
					...(notice ? new Text(theme.fg("warning", notice), 0, 0).render(inner) : []),
					...new Text(actions.join(" · "), 0, 0).render(inner)];
				// Three rows hold the top border, the title, and the bottom border.
				pageSize = Math.max(1, Math.floor(tui.terminal.rows * 0.8) - 3 - footer.length);
				resizeList(pageSize);
				const lines = items.length ? list.render(inner).slice(0, pageSize) : new Text("No previous messages.", 0, 0).render(inner);
				const body = [theme.fg("accent", theme.bold("Pin")), ...lines, ...Array(Math.max(0, pageSize - lines.length)).fill(""), ...footer];
				return [
					border(`╭${"─".repeat(Math.max(0, width - 2))}╮`),
					...body.map(line => `${border("│")} ${truncateToWidth(line, inner, "…", true)} ${border("│")}`),
					border(`╰${"─".repeat(Math.max(0, width - 2))}╯`),
				];
			},
			handleInput(data) {
				notice = "";
				const current = selected();
				const pinned = current !== undefined && current.id === state.message?.id;
				if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) done();
				else if (matchesKey(data, "x")) { if (pinned) pin(undefined); }
				else if (matchesKey(data, "p")) {
					if (current && !pinned) {
						if (isViewportTUI(tui)) pin(current);
						else notice = "Pinning requires fullscreen mode.";
					}
				} else list.handleInput(data);
				tui.requestRender();
			},
			invalidate() { list.invalidate(); },
			handleMouse(event) {
				if (event.type === "wheel") {
					list.handleMouse(event);
					return { handled: true };
				}
				if (event.y >= 2 && event.y < 2 + pageSize) return list.handleMouse({ ...event, y: event.y - 2, height: pageSize });
				return undefined;
			},
		};
	}, { overlay: true, overlayOptions: { width: "90%", maxHeight: "90%", anchor: "center" } });
}

export function registerPin(pi: ExtensionAPI): PinState {
	const state: PinState = { message: undefined, requestRender() {}, unpin: () => pin(undefined) };
	function pin(message: PinMessage | undefined) {
		state.message = message;
		pi.appendEntry(PIN_ENTRY_TYPE, { id: message?.id ?? null });
		state.requestRender();
	}
	const restore = (ctx: ExtensionContext) => {
		state.message = pinnedMessage(ctx.sessionManager.getBranch());
		state.requestRender();
	};
	pi.on("session_start", (_event, ctx) => restore(ctx));
	pi.on("session_tree", (_event, ctx) => restore(ctx));
	pi.on("session_shutdown", () => { state.requestRender = () => {}; });
	pi.registerCommand("pin", {
		description: "Pin a previous message beside the chat",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") { ctx.ui.notify("/pin requires TUI mode.", "error"); return; }
			await showPinList(ctx, state, pin);
		},
	});
	return state;
}
