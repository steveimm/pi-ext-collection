import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

const textOf = message => typeof message.content === "string" ? message.content
	: message.content.filter(part => part.type === "text").map(part => part.text).join("\n");

export default function (pi) {
	pi.on("agent_start", () => rmSync("settled", { force: true }));
	pi.on("agent_settled", () => writeFileSync("settled", ""));
	pi.registerProvider("permissions-test", {
		baseUrl: "https://unused.invalid", apiKey: "fixture", api: "permissions-test",
		models: [{ id: "test", name: "Permissions test", reasoning: false, input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 8192 }],
		streamSimple(model, context, options) {
			const stream = createAssistantMessageEventStream();
			const message = {
				role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], stopReason: "stop", timestamp: Date.now(),
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			};
			const last = context.messages.at(-1);
			setTimeout(() => {
				stream.push({ type: "start", partial: message });
				if (last.role === "user" && textOf(last).startsWith("<transcript>\n")) {
					const text = textOf(last);
					appendFileSync("classifier.jsonl", `${JSON.stringify({ reasoning: options?.reasoning, text })}\n`);
					if (text.includes("explode")) {
						message.stopReason = "error";
						message.errorMessage = "fixture classifier failure";
						stream.push({ type: "error", reason: "error", error: message });
						stream.end();
						return;
					}
					const verdict = text.includes("danger") ? { shouldBlock: true, reason: "It looks dangerous." } : { shouldBlock: false, reason: "" };
					message.content = [{ type: "text", text: JSON.stringify(verdict) }];
				} else if (last.role === "user") {
					const [, tool, argument] = /^(run|read): (.*)$/s.exec(textOf(last)) ?? [];
					const call = tool === "read" ? { name: "read", arguments: { path: argument } } : { name: "bash", arguments: { command: argument ?? "true" } };
					message.content = [{ type: "toolCall", id: `call-${Date.now()}`, ...call }];
					message.stopReason = "toolUse";
				} else {
					message.content = [{ type: "text", text: "FINAL_REPLY" }];
				}
				stream.push({ type: "done", reason: message.stopReason, message });
				stream.end();
			}, 10);
			return stream;
		},
	});
}
