import { AssistantMessageComponent, UserMessageComponent, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import {
	isViewportTUI, Markdown, stripTerminalSequences, truncateToWidth, visibleWidth, VStack, type Component, type ScrollView, type TUI,
} from "@earendil-works/pi-tui";

export type PromptRange = { start: number; end: number; text: string };
type ResponsePosition = { start: number; component: Component };
type ChildLines = { children: readonly Component[]; parts: readonly (readonly string[])[] };

function renderedChildren(component: Component): { component: Component; height: number }[] {
	if (!("childLines" in component) || !component.childLines) return [];
	const { children, parts } = component.childLines as ChildLines;
	return children.map((child, index) => ({ component: child, height: parts[index]?.length ?? 0 }));
}

export function findMessages(document: Component, lines: readonly string[]): { prompts: PromptRange[]; responses: ResponsePosition[] } {
	const prompts: PromptRange[] = [];
	const responses: ResponsePosition[] = [];
	function visit(component: Component, start: number, height: number) {
		if (component instanceof UserMessageComponent) {
			let text = "";
			for (let row = start; row < start + height && row < lines.length && text.length < 512; row++) {
				text = `${text} ${stripTerminalSequences(lines[row]!).replace(/[\u0000-\u001f\u007f]/g, " ")}`.trim().slice(0, 512);
			}
			prompts.push({ start, end: start + height, text: text.replace(/\s+/gu, " ") });
			return;
		}
		if (component instanceof AssistantMessageComponent) {
			for (const child of renderedChildren(component)) {
				let row = start;
				for (const block of renderedChildren(child.component)) {
					if (block.height > 0 && block.component instanceof Markdown) {
						responses.push({ start: row, component });
						return;
					}
					row += block.height;
				}
				start += child.height;
			}
			return;
		}
		let row = start;
		for (const child of renderedChildren(component)) { visit(child.component, row, child.height); row += child.height; }
	}
	visit(document, 0, lines.length);
	return { prompts, responses };
}

export function promptAbove(prompts: readonly PromptRange[], scrollTop: number): string | undefined {
	let selected: string | undefined;
	for (const prompt of prompts) {
		if (prompt.start > scrollTop) break;
		if (prompt.end > scrollTop) return undefined;
		selected = prompt.text || "[attachments]";
	}
	return selected;
}

function layoutRoot(tui: TUI): Component | undefined {
	if (!isViewportTUI(tui) || !("layoutRoot" in tui)) return;
	const root = tui.layoutRoot;
	return root && typeof root === "object" && "render" in root && typeof root.render === "function" ? root as Component : undefined;
}

function findTranscript(component: Component): ScrollView | undefined {
	if ("primary" in component && component.primary === true
		&& "scrollTop" in component && typeof component.scrollTop === "number"
		&& "getContentWidth" in component && typeof component.getContentWidth === "function"
		&& "updateLayout" in component && typeof component.updateLayout === "function") return component as ScrollView;
	if (!("children" in component) || !Array.isArray(component.children)) return;
	for (const child of component.children as Component[]) {
		const scroll = findTranscript(child);
		if (scroll) return scroll;
	}
}

export function attachStickyPrompt(tui: TUI, originalRoot: Component, scroll: ScrollView, theme: () => Theme) {
	const document = scroll.children[0];
	if (!document) throw new Error("Pi's transcript viewport has no document.");
	const originalRender = document.render;
	const originalLayout = scroll.updateLayout;
	let prefetched: { width: number; lines: readonly string[] } | undefined;
	let prompts: PromptRange[] = [];
	let responses: ResponsePosition[] = [];
	let lastJump: (ResponsePosition & { scrollTop: number }) | undefined;
	let width = 0;
	let shown: string | undefined;
	let disposed = false;

	function selected(contentHeight: number, availableHeight: number): string | undefined {
		if (width < 16 || tui.terminal.rows < 6 || availableHeight < 4) return;
		if (!scroll.isFollowingEnd) return promptAbove(prompts, scroll.scrollTop);
		const withoutHeader = promptAbove(prompts, Math.max(0, contentHeight - availableHeight));
		return withoutHeader === undefined ? undefined : promptAbove(prompts, Math.max(0, contentHeight - availableHeight + 1));
	}

	const header: Component = {
		render(columns) {
			if (disposed) return [];
			width = columns;
			const contentWidth = scroll.getContentWidth(columns);
			const lines = originalRender.call(document, contentWidth);
			prefetched = { width: contentWidth, lines };
			({ prompts, responses } = findMessages(document, lines));
			const previous = lastJump;
			if (previous && !responses.some(response => response.component === previous.component && response.start === previous.start)) lastJump = undefined;
			shown = selected(lines.length, scroll.viewportHeight + (shown === undefined ? 0 : 1));
			if (shown === undefined) return [];
			const text = truncateToWidth(` › ${shown}`, columns, "…");
			return [theme().bg("userMessageBg", theme().fg("userMessageText", text + " ".repeat(Math.max(0, columns - visibleWidth(text)))))];
		},
		invalidate() { prefetched = undefined; },
	};
	const renderDocument = (columns: number) => {
		if (prefetched?.width !== columns) return originalRender.call(document, columns);
		const lines = prefetched.lines;
		prefetched = undefined;
		return lines;
	};
	const updateLayout: ScrollView["updateLayout"] = (contentHeight, viewportHeight, requestRender) => {
		originalLayout.call(scroll, contentHeight, viewportHeight, requestRender);
		if (lastJump && lastJump.scrollTop !== scroll.scrollTop) lastJump = undefined;
		// Pi 1.10 reuses component output on scroll-only frames, so the header needs a full render.
		if (!disposed && selected(contentHeight, viewportHeight + (shown === undefined ? 0 : 1)) !== shown) tui.requestRender();
	};
	const root = new VStack([
		{ component: header, basis: "auto", grow: 0, shrink: 0, maxSize: 1 },
		{ component: originalRoot, basis: 0, grow: 1, shrink: 1, minSize: 1 },
	]);
	document.render = renderDocument;
	scroll.updateLayout = updateLayout;
	if (isViewportTUI(tui)) tui.setLayoutRoot(root);
	return {
		root,
		jumpResponse(direction: -1 | 1) {
			if (disposed) return;
			const anchor = lastJump?.scrollTop === scroll.scrollTop ? lastJump.start : scroll.scrollTop;
			const target = direction < 0 ? [...responses].reverse().find(response => response.start < anchor)
				: responses.find(response => response.start > anchor);
			if (!target) return;
			scroll.scrollTo(target.start, { disableFollow: true });
			lastJump = { ...target, scrollTop: scroll.scrollTop };
			tui.requestRender();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			prefetched = undefined;
			prompts = [];
			responses = [];
			lastJump = undefined;
			if (document.render === renderDocument) document.render = originalRender;
			if (scroll.updateLayout === updateLayout) scroll.updateLayout = originalLayout;
			if (isViewportTUI(tui) && layoutRoot(tui) === root) tui.setLayoutRoot(originalRoot);
		},
	};
}

export function registerStickyPrompt(pi: ExtensionAPI, wrapChat?: (tui: TUI, chat: Component, theme: () => Theme) => Component): void {
	let cleanup: (() => void) | undefined;
	let navigate: ((direction: -1 | 1) => void) | undefined;
	pi.registerShortcut("ctrl+alt+up", {
		description: "Jump to the previous assistant response",
		handler: async () => { navigate?.(-1); },
	});
	pi.registerShortcut("ctrl+alt+down", {
		description: "Jump to the next assistant response",
		handler: async () => { navigate?.(1); },
	});
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		cleanup?.();
		cleanup = undefined;
		navigate = undefined;
		ctx.ui.setWidget("pi-better-ui/viewport", (tui) => {
			let attached: { root: Component; jumpResponse(direction: -1 | 1): void; dispose(): void } | undefined;
			const dispose = () => { attached?.dispose(); attached = undefined; };
			cleanup = dispose;
			navigate = direction => {
				if (!isViewportTUI(tui)) { ctx.ui.notify("Response navigation requires fullscreen mode.", "info"); return; }
				const focused = "getFocusedComponent" in tui && typeof tui.getFocusedComponent === "function" ? tui.getFocusedComponent() : undefined;
				if (tui.hasOverlay() || focused?.capturesViewportInput) return;
				attached?.jumpResponse(direction);
			};
			return {
				render() {
					const root = layoutRoot(tui);
					if (root !== attached?.root) {
						dispose();
						if (root) {
							const scroll = findTranscript(root);
							if (scroll) {
								const sticky = attachStickyPrompt(tui, root, scroll, () => ctx.ui.theme);
								const combined = wrapChat?.(tui, sticky.root, () => ctx.ui.theme) ?? sticky.root;
								if (isViewportTUI(tui)) tui.setLayoutRoot(combined);
								attached = {
									root: combined,
									jumpResponse: direction => sticky.jumpResponse(direction),
									dispose() {
										if (isViewportTUI(tui) && layoutRoot(tui) === combined) tui.setLayoutRoot(sticky.root);
										sticky.dispose();
									},
								};
							}
						}
					}
					return [];
				},
				invalidate() {},
				dispose,
			};
		}, { placement: "belowEditor" });
	});
	pi.on("session_shutdown", (_event, ctx) => {
		cleanup?.();
		cleanup = undefined;
		navigate = undefined;
		if (ctx.mode === "tui") ctx.ui.setWidget("pi-better-ui/viewport", undefined);
	});
}
