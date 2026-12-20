import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const OVERRIDES_FILE_PATH = join(getAgentDir(), "chat-template-kwargs.json");

export function isKwargs(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Key-order-independent identity, so hand-edited files and typed arguments compare equal.
export function canonicalize(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
	if (typeof value === "object" && value !== null) {
		const record = value as Record<string, unknown>;
		return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

export function loadOverrides(): Record<string, unknown>[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(OVERRIDES_FILE_PATH, "utf8"));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	if (!Array.isArray(parsed) || !parsed.every(isKwargs)) throw new Error("the file must contain a JSON array of objects");
	return parsed;
}

export function saveOverrides(overrides: Record<string, unknown>[]): void {
	const temporary = `${OVERRIDES_FILE_PATH}.tmp-${process.pid}`;
	writeFileSync(temporary, `${JSON.stringify(overrides, null, "\t")}\n`, { mode: 0o600 });
	renameSync(temporary, OVERRIDES_FILE_PATH);
}
