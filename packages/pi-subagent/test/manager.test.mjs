import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { lastAssistant, messagesOf, statusOf, textOf } = await jiti.import("../manager.ts");

const user = text => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text, stopReason = "stop") => ({ role: "assistant", stopReason, content: [{ type: "text", text }] });

test("statusOf maps the last assistant stop reason", () => {
	assert.equal(statusOf([]), "completed");
	assert.equal(statusOf([assistant("done")]), "completed");
	assert.equal(statusOf([assistant("halted", "aborted")]), "stopped");
	assert.equal(statusOf([assistant("boom", "error")]), "failed");
	assert.equal(statusOf([user("hi"), assistant("done")]), "completed");
});

test("lastAssistant returns the latest assistant message", () => {
	assert.equal(lastAssistant([]), undefined);
	assert.equal(lastAssistant([user("hi")]), undefined);
	assert.equal(lastAssistant([assistant("first"), user("again"), assistant("second")]).content[0].text, "second");
});

test("textOf joins assistant text blocks only", () => {
	assert.equal(textOf(undefined), "");
	assert.equal(textOf(user("not assistant")), "");
	assert.equal(textOf({ role: "assistant", content: [{ type: "text", text: "one" }, { type: "thinking", text: "hidden" }, { type: "text", text: "two" }] }), "one\ntwo");
	assert.equal(textOf(assistant("  padded  ")), "padded");
});

test("messagesOf prefers live session messages, then saved messages", () => {
	const saved = [assistant("saved")];
	const live = [assistant("live")];
	assert.deepEqual(messagesOf({ session: { messages: live }, saved }), live);
	assert.deepEqual(messagesOf({ saved }), saved);
	assert.deepEqual(messagesOf({}), []);
});
