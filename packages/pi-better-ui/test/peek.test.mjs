import assert from "node:assert/strict";
import test from "node:test";
import { initTheme, SessionManager } from "@earendil-works/pi-coding-agent";
import { getKeybindings, ScrollView, stripTerminalSequences, Text, TuiAltScreen, visibleWidth, VStack } from "@earendil-works/pi-tui";
import { createPeekLayout, peekMessages, pinEntryType, pinnedMessage, registerPeek, showPeek } from "../peek.ts";
import { assertKeyHints } from "../../../test/helpers.mjs";

const { renderLayoutFrame, getScrollViewBox } = await import(new URL("./layout.js", import.meta.resolve("@earendil-works/pi-tui")));
const { theme } = await import(new URL("./modes/interactive/theme/theme.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
initTheme("dark");

function history() {
	const session = SessionManager.inMemory();
	session.appendMessage({ role: "user", content: [{ type: "text", text: "Original question" }, { type: "image", data: "", mimeType: "image/png" }], timestamp: Date.now() });
	session.appendMessage({ role: "assistant", content: [{ type: "thinking", thinking: "PRIVATE_THINKING" },
		{ type: "text", text: Array.from({ length: 100 }, (_, i) => `ANSWER_${i}`).join("\n\n") }], timestamp: Date.now() });
	session.appendCustomEntry("pi-better-ui/worked", { text: "Worked for 1s" });
	return session;
}

test("peek includes user and assistant text and restores branch-local pins without changing model context", () => {
	const session = history();
	const events = new Map();
	const messages = peekMessages(session.getBranch());
	assert.equal(messages.length, 2);
	assert.equal(messages[0].text, "Original question\n\n[Image]");
	assert(!JSON.stringify(messages).includes("PRIVATE_THINKING"));
	assert(!JSON.stringify(messages).includes("Worked for"));
	const before = session.buildSessionProjection().messages;
	session.appendCustomEntry(pinEntryType, { id: messages[1].id });
	assert.deepEqual(pinnedMessage(session.getBranch()), messages[1]);
	assert.deepEqual(session.buildSessionProjection().messages, before);
	const state = registerPeek({ on: (name, handler) => events.set(name, handler), registerCommand() {} });
	events.get("session_start")({}, { sessionManager: session });
	assert.deepEqual(state.message, messages[1]);
	session.appendCustomEntry(pinEntryType, { id: null });
	events.get("session_tree")({}, { sessionManager: session });
	assert.equal(state.message, undefined);
	assert.deepEqual(session.buildSessionProjection().messages, before);
});

test("the pinned pane uses one third of the viewport and scrolls separately from the chat", () => {
	const terminal = { columns: 100, rows: 24, write() {} };
	const tui = new TuiAltScreen(terminal);
	const chatScroll = new ScrollView(new Text("CHAT\n".repeat(100), 0, 0), { primary: true });
	const chat = new VStack([{ component: chatScroll, basis: 0, grow: 1 }, new Text("EDITOR", 0, 0)]);
	const state = { message: undefined, requestRender() {} };
	const pane = createPeekLayout(tui, chat, state, () => theme);
	const frame = () => renderLayoutFrame(pane.root, terminal.columns, terminal.rows, () => {});
	assert.equal(getScrollViewBox(frame(), chatScroll).rect.width, 100);
	state.message = peekMessages(history().getBranch())[1];
	let split = frame();
	assert.equal(getScrollViewBox(split, chatScroll).rect.width, 66);
	assert.equal(getScrollViewBox(split, pane.scroll).rect.width, 33);
	assert.equal(split.primaryScrollView, chatScroll);
	assert(split.lines.map(stripTerminalSequences).some(line => line.includes("Pinned · Assistant")));
	pane.scroll.scrollBy(30);
	split = frame();
	assert.equal(chatScroll.scrollTop, 0);
	assert.equal(pane.scroll.scrollTop, 30);
	terminal.columns = 47;
	split = frame();
	assert(split.lines.every(line => visibleWidth(line) <= 47));
	state.message = undefined;
	assert.equal(getScrollViewBox(frame(), chatScroll).rect.width, 47);
});

test("peek previews and scrolls a message, pins it, and unpins through the browser", async () => {
	const session = history();
	const tui = new TuiAltScreen({ columns: 90, rows: 25, write() {} });
	tui.requestRender = () => {};
	const state = { message: undefined, requestRender() {} };
	let browser;
	const ctx = { sessionManager: session, ui: { custom: factory => new Promise(done => {
		browser = factory(tui, theme, getKeybindings(), done);
	}) } };
	const pin = message => { state.message = message; };
	const opened = showPeek(ctx, state, pin);
	assert(browser.render(80).map(stripTerminalSequences).join("\n").includes("Assistant: ANSWER_0"));
	browser.handleInput("\r");
	let lines = browser.render(80);
	assert(lines.map(stripTerminalSequences).join("\n").includes("Peek · Assistant"));
	assertKeyHints(lines.find(line => stripTerminalSequences(line).includes("p pin")), ["↑/↓", "p", "esc"]);
	browser.handleInput("\x1b[6~");
	assert(!/\bANSWER_0\b/.test(browser.render(80).map(stripTerminalSequences).join("\n")));
	browser.handleInput("p");
	await opened;
	assert.equal(state.message.role, "assistant");
	const reopened = showPeek(ctx, state, pin);
	browser.render(80);
	browser.handleInput("x");
	assert.equal(state.message, undefined);
	browser.handleInput("\x1b");
	await reopened;
});

test("regular-mode preview stays open when pinning is unavailable", async () => {
	let browser;
	const ctx = { sessionManager: history(), ui: { custom: factory => new Promise(done => {
		browser = factory({ terminal: { rows: 25 }, requestRender() {} }, theme, getKeybindings(), done);
	}) } };
	const opened = showPeek(ctx, { message: undefined }, () => assert.fail("Must not pin in regular mode"));
	browser.render(80);
	browser.handleInput("\r");
	browser.handleInput("p");
	assert(browser.render(80).map(stripTerminalSequences).join("\n").includes("Pinning requires fullscreen mode."));
	browser.handleInput("\x1b");
	browser.handleInput("\x1b");
	await opened;
});
