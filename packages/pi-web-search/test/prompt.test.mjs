import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { default: extension } = await createJiti(import.meta.url).import("../index.ts");

function searchSnippet() {
	const tools = new Map();
	extension({ registerTool: tool => tools.set(tool.name, tool), on() {} });
	return tools.get("web_search").promptSnippet;
}

test("adds rate limit guidance to the web_search prompt line only when EXA_API_KEY is unset", () => {
	const previous = process.env.EXA_API_KEY;
	try {
		delete process.env.EXA_API_KEY;
		assert.match(searchSnippet(), /^Search the web .*rate_limited/);

		process.env.EXA_API_KEY = "test-key";
		assert.match(searchSnippet(), /^Search the web /);
		assert.doesNotMatch(searchSnippet(), /rate_limited/);
	} finally {
		if (previous === undefined) delete process.env.EXA_API_KEY;
		else process.env.EXA_API_KEY = previous;
	}
});
