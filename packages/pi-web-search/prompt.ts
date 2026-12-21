import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const WEB_SEARCH_GUIDANCE = `\`web_search\` has a rate limit. If it returns \`rate_limited\`, do not retry right away or in a loop. Continue with other work and retry after a while.`;

export function registerWebSearchPrompt(pi: ExtensionAPI): void {
	pi.on("before_agent_start", event => {
		if (process.env.EXA_API_KEY?.trim()) {
			delete event.systemPromptOptions.sections.web_tool;
		} else {
			event.systemPromptOptions.sections.web_tool = WEB_SEARCH_GUIDANCE;
		}
	});
}
