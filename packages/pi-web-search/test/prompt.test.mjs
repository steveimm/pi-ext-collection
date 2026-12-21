import assert from "node:assert/strict";
import test from "node:test";
import { registerWebSearchPrompt } from "../prompt.ts";

test("adds web search guidance only when EXA_API_KEY is unset", () => {
	const previous = process.env.EXA_API_KEY;
	try {
		const handlers = new Map();
		registerWebSearchPrompt({ on: (name, handler) => handlers.set(name, handler) });
		const handler = handlers.get("before_agent_start");

		delete process.env.EXA_API_KEY;
		const withoutKey = { systemPromptOptions: { sections: {} } };
		assert.equal(handler(withoutKey), undefined);
		assert.equal(typeof withoutKey.systemPromptOptions.sections.web_tool, "string");
		assert.ok(withoutKey.systemPromptOptions.sections.web_tool.length > 0);

		process.env.EXA_API_KEY = "test-key";
		const withKey = { systemPromptOptions: { sections: { web_tool: "stale" } } };
		assert.equal(handler(withKey), undefined);
		assert.equal(withKey.systemPromptOptions.sections.web_tool, undefined);
	} finally {
		if (previous === undefined) delete process.env.EXA_API_KEY;
		else process.env.EXA_API_KEY = previous;
	}
});
