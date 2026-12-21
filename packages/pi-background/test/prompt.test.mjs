import assert from "node:assert/strict";
import test from "node:test";
import { registerBackgroundPrompt } from "../prompt.ts";

test("registers background guidance on before_agent_start", () => {
	const handlers = new Map();
	registerBackgroundPrompt({ on: (name, handler) => handlers.set(name, handler) });
	const event = { systemPromptOptions: { sections: {} } };
	assert.equal(handlers.get("before_agent_start")(event), undefined);
	assert.equal(typeof event.systemPromptOptions.sections.background_tool, "string");
	assert.ok(event.systemPromptOptions.sections.background_tool.length > 0);
});
