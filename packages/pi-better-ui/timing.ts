import { estimateTokens, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

export const TIMING_ENTRY_TYPE = "pi-better-ui/worked";
type TimingEntry = { text: string; durationMs: number; completedAt: string };
type Message = Parameters<typeof estimateTokens>[0];

export function formatDuration(milliseconds: number): string {
	const seconds = Math.max(0, Math.floor(milliseconds / 1000));
	const hours = Math.floor(seconds / 3600);
	const minutes = Math.floor(seconds / 60) % 60;
	return hours ? `${hours}h ${minutes}m ${seconds % 60}s`
		: minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

// Same thresholds as Pi's footer token counts.
export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

export function workingText(durationMs: number, outputTokens: number): string {
	const tokens = outputTokens ? ` · ${formatTokens(outputTokens)} ${outputTokens === 1 ? "token" : "tokens"}` : "";
	return `Working · ${formatDuration(durationMs)}${tokens}`;
}

export function completionText(durationMs: number, completedAt: Date): string {
	const time = completedAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
	return `Worked for ${formatDuration(durationMs)} · ${time}`;
}

export function registerTiming(pi: ExtensionAPI): void {
	let started: number | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	// Output tokens of this run's finished responses, plus the streaming response, which is estimated until it ends.
	let finishedTokens = 0;
	let streaming: Message | undefined;

	function stop() {
		if (timer) clearInterval(timer);
		timer = undefined;
		started = undefined;
		finishedTokens = 0;
		streaming = undefined;
	}

	pi.registerEntryRenderer<TimingEntry>(TIMING_ENTRY_TYPE, (entry, _options, theme) => entry.data
		? new Text(theme.fg("dim", entry.data.text), pi.getSettings().outputPad ?? 1, 0) : undefined);

	// Earlier builds stored timing lines as conversation messages.
	const keepMessage = (message: { role: string; customType?: string }) => message.role !== "custom" || message.customType !== TIMING_ENTRY_TYPE;
	pi.registerMessageRenderer(TIMING_ENTRY_TYPE, (message, options, theme) =>
		new Text(theme.fg("dim", typeof message.content === "string" ? message.content : ""), options.outputPad ?? 1, 0));
	pi.on("context", event => ({ messages: event.messages.filter(keepMessage) }));
	pi.on("session_before_compact", ({ preparation }) => {
		preparation.messagesToSummarize = preparation.messagesToSummarize.filter(keepMessage);
		preparation.turnPrefixMessages = preparation.turnPrefixMessages.filter(keepMessage);
	});
	pi.on("session_before_tree", ({ preparation }) => {
		const entries = preparation.entriesToSummarize;
		for (let i = entries.length - 1; i >= 0; i--) {
			const entry = entries[i]!;
			if (entry.type === "custom_message" && entry.customType === TIMING_ENTRY_TYPE) entries.splice(i, 1);
		}
	});
	pi.on("message_update", ({ message }) => { if (started !== undefined && message.role === "assistant") streaming = message; });
	pi.on("message_end", ({ message }) => {
		if (started === undefined || message.role !== "assistant") return;
		streaming = undefined;
		finishedTokens += message.usage.output || estimateTokens(message);
	});
	pi.on("agent_start", (_event, ctx) => {
		if (ctx.mode !== "tui" || started !== undefined) return;
		started = performance.now();
		const update = () => {
			if (started === undefined) return;
			ctx.ui.setWorkingMessage(workingText(performance.now() - started, finishedTokens + (streaming ? estimateTokens(streaming) : 0)));
		};
		update();
		// Sub-second ticks keep the label from lagging behind or skipping a second.
		timer = setInterval(update, 250);
		timer.unref();
	});
	pi.on("agent_settled", (_event, ctx) => {
		if (started === undefined) return;
		const durationMs = performance.now() - started;
		const completedAt = new Date();
		stop();
		ctx.ui.setWorkingMessage();
		pi.appendEntry<TimingEntry>(TIMING_ENTRY_TYPE, {
			text: completionText(durationMs, completedAt),
			durationMs,
			completedAt: completedAt.toISOString(),
		});
	});
	pi.on("session_shutdown", (_event, ctx) => {
		stop();
		if (ctx.mode === "tui") ctx.ui.setWorkingMessage();
	});
}
