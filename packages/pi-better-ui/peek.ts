import { getMarkdownTheme, getSelectListTheme, type ExtensionAPI, type ExtensionContext, type SessionEntry, type Theme } from "@earendil-works/pi-coding-agent";
import { HStack, isViewportTUI, Markdown, matchesKey, ScrollView, SelectList, stripTerminalSequences, Text, truncateToWidth, VStack, type Component, type TUI } from "@earendil-works/pi-tui";
import { LAYOUT_NODE } from "@earendil-works/pi-tui/dist/layout-node.js";

export const pinEntryType = "pi-better-ui/pin";
export type PeekMessage = { id: string; role: "user" | "assistant"; text: string };
export type PeekState = { message: PeekMessage | undefined; requestRender: () => void };

export function peekMessages(entries: readonly SessionEntry[]): PeekMessage[] {
	return entries.flatMap(entry => {
		if (entry.type !== "message" || (entry.message.role !== "user" && entry.message.role !== "assistant")) return [];
		const { role, content } = entry.message;
		const text = typeof content === "string" ? content : content.map(block =>
			block.type === "text" ? block.text : block.type === "image" ? "[Image]" : "").filter(Boolean).join("\n\n");
		return text.trim() ? [{ id: entry.id, role, text }] : [];
	});
}

export function pinnedMessage(entries: readonly SessionEntry[]): PeekMessage | undefined {
	const saved = [...entries].reverse().find(entry => entry.type === "custom" && entry.customType === pinEntryType);
	const data = saved?.type === "custom" ? saved.data as { id?: string | null } | undefined : undefined;
	return data?.id ? peekMessages(entries).find(message => message.id === data.id) : undefined;
}

const roleLabel = (message: PeekMessage) => message.role === "user" ? "You" : "Assistant";

export function createPeekLayout(tui: TUI, chat: Component, state: PeekState, theme: () => Theme) {
	let displayed: PeekMessage | undefined;
	const content = new Markdown("", 1, 0, getMarkdownTheme());
	const scroll = new ScrollView(content, { overscroll: "contain", scrollbar: "auto" });
	const heading: Component = {
		render(width) {
			if (displayed !== state.message) {
				displayed = state.message;
				content.setText(displayed?.text ?? "");
				scroll.scrollToStart();
			}
			return [theme().fg("accent", truncateToWidth(` Pinned · ${displayed ? roleLabel(displayed) : ""}`, width))];
		},
		invalidate() { content.invalidate(); },
	};
	const pane: Component = new VStack([
		{ component: heading, grow: 0, shrink: 0 },
		{ component: scroll, basis: 0, grow: 1, minSize: 1 },
	]);
	pane.handleMouse = event => {
		if (event.type !== "wheel") return;
		scroll.scrollBy(event.wheelDelta ?? 0);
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
	return { root, scroll };
}

export async function showPeek(ctx: ExtensionContext, state: PeekState, pin: (message: PeekMessage | undefined) => void): Promise<void> {
	const messages = peekMessages(ctx.sessionManager.getBranch()).reverse();
	await ctx.ui.custom<void>((tui, theme, keys, done) => {
		let preview: PeekMessage | undefined;
		let content: Markdown | undefined;
		let offset = 0;
		let pageSize = 1;
		let list: SelectList;
		let listHeight = 0;
		let notice = "";
		const items = messages.map(message => ({
			value: message.id,
			label: `${roleLabel(message)}: ${stripTerminalSequences(message.text).replace(/\s+/gu, " ").slice(0, 200)}`,
		}));
		const hint = (key: string, action: string) => theme.style(key, { fg: "text", bold: true }) + theme.fg("dim", ` ${action}`);
		function resizeList(height: number) {
			if (height === listHeight) return;
			const selected = list?.getSelectedItem()?.value ?? state.message?.id;
			list = new SelectList(items, height, getSelectListTheme());
			list.setSelectedIndex(Math.max(0, items.findIndex(item => item.value === selected)));
			list.onSelect = item => {
				preview = messages.find(message => message.id === item.value);
				content = preview ? new Markdown(preview.text, 1, 0, getMarkdownTheme()) : undefined;
				offset = 0;
			};
			listHeight = height;
		}
		resizeList(8);
		return {
			capturesViewportInput: true,
			render(width) {
				const title = new Text(theme.fg("accent", theme.bold(preview ? `Peek · ${roleLabel(preview)}` : "Peek")), 1, 0).render(width);
				const actions = preview ? [hint("↑/↓", "scroll"), hint("p", "pin")] : [hint("↑/↓", "select"), hint("enter", "view")];
				if (state.message) actions.push(hint("x", "unpin"));
				actions.push(hint("esc", preview ? "back" : "close"));
				const footer = [theme.fg("dim", "─".repeat(width)),
					...(notice ? new Text(theme.fg("warning", notice), 1, 0).render(width) : []),
					...new Text(actions.join(" · "), 1, 0).render(width)];
				pageSize = Math.max(1, Math.floor(tui.terminal.rows * 0.8) - title.length - footer.length);
				let lines: readonly string[];
				if (content) {
					const all = content.render(width);
					offset = Math.max(0, Math.min(offset, all.length - pageSize));
					lines = all.slice(offset, offset + pageSize);
				} else {
					resizeList(pageSize);
					lines = items.length ? list.render(width).slice(0, pageSize) : new Text("No previous messages.", 1, 0).render(width);
				}
				return [...title, ...lines, ...Array(Math.max(0, pageSize - lines.length)).fill(""), ...footer];
			},
			handleInput(data) {
				notice = "";
				if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) {
					if (preview) { preview = undefined; content = undefined; }
					else done();
				} else if (matchesKey(data, "x") && state.message) {
					pin(undefined);
				} else if (matchesKey(data, "p") && preview) {
					if (!isViewportTUI(tui)) notice = "Pinning requires fullscreen mode.";
					else { pin(preview); done(); }
				} else if (preview) {
					if (keys.matches(data, "tui.select.up")) offset--;
					else if (keys.matches(data, "tui.select.down")) offset++;
					else if (keys.matches(data, "tui.select.pageUp")) offset -= pageSize;
					else if (keys.matches(data, "tui.select.pageDown")) offset += pageSize;
					else if (matchesKey(data, "home")) offset = 0;
					else if (matchesKey(data, "end")) offset = Number.MAX_SAFE_INTEGER;
				} else list.handleInput(data);
				tui.requestRender();
			},
			invalidate() { content?.invalidate(); list.invalidate(); },
			handleMouse(event) {
				if (event.type === "wheel") {
					if (preview) offset += event.wheelDelta ?? 0;
					else list.handleMouse(event);
					return { handled: true };
				}
				if (!preview && event.y > 0 && event.y <= pageSize) return list.handleMouse({ ...event, y: event.y - 1, height: pageSize });
				return undefined;
			},
		};
	}, { overlay: true, overlayOptions: { width: "90%", maxHeight: "90%", anchor: "center" } });
}

export function registerPeek(pi: ExtensionAPI): PeekState {
	const state: PeekState = { message: undefined, requestRender() {} };
	const restore = (ctx: ExtensionContext) => {
		state.message = pinnedMessage(ctx.sessionManager.getBranch());
		state.requestRender();
	};
	pi.on("session_start", (_event, ctx) => restore(ctx));
	pi.on("session_tree", (_event, ctx) => restore(ctx));
	pi.on("session_shutdown", () => { state.requestRender = () => {}; });
	pi.registerCommand("peek", {
		description: "Browse previous messages and pin one beside the chat",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") { ctx.ui.notify("/peek requires TUI mode.", "error"); return; }
			await showPeek(ctx, state, message => {
				state.message = message;
				pi.appendEntry(pinEntryType, { id: message?.id ?? null });
				state.requestRender();
			});
		},
	});
	return state;
}
