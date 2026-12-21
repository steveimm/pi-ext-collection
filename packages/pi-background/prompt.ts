import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const BACKGROUND_GUIDANCE = `Use \`bash\` for quick commands and \`bg_process\` for long, slow, or delayed commands you do not need yet. Do not run \`sleep\` in the foreground just to wait. Start the delayed command with \`bg_process\` and finish the turn.

A \`bg_process\` command should do the work itself. Do not put polling, retry loops, or readiness and health checks in it. Use \`bg_watch\` for those checks instead. For example, start a server with \`bg_process\` and check its health with an \`until_success\` watcher. For a plain delay or recurring reminder, use \`interval\`, not a \`sleep\` command.`;

export function registerBackgroundPrompt(pi: ExtensionAPI): void {
	pi.on("before_agent_start", event => {
		event.systemPromptOptions.sections.background_tool = BACKGROUND_GUIDANCE;
	});
}
