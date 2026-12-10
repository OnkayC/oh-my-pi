import type { Dirent } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type HindsightMessage, hasSubstantiveContent, stripMemoryTags } from "../hindsight/content";

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function textContent(value: unknown): string {
	if (typeof value === "string") return value;
	if (!Array.isArray(value)) return "";
	const parts: string[] = [];
	for (const item of value) {
		if (typeof item === "string") {
			parts.push(item);
			continue;
		}
		const block = record(item);
		const text = block?.text ?? block?.content ?? block?.output_text ?? block?.input_text;
		if (typeof text === "string") parts.push(text);
	}
	return parts.join("\n");
}

function timestamp(value: unknown): string | undefined {
	if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return value;
	if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
	return undefined;
}

function normalizedMessage(role: string, content: string, at?: string): HindsightMessage | undefined {
	const clean = stripMemoryTags(content).trim();
	if (!hasSubstantiveContent(clean)) return undefined;
	return { role, content: clean, timestamp: at };
}

function syntheticCodexMessage(content: string): boolean {
	const trimmed = content.trimStart();
	return (
		trimmed.startsWith("# AGENTS.md instructions") ||
		trimmed.startsWith("<environment_context>") ||
		trimmed.startsWith("<system-reminder>")
	);
}

function codexEntry(value: unknown): HindsightMessage[] {
	const envelope = record(value);
	if (envelope?.type !== "response_item") return [];
	const payload = record(envelope.payload) ?? envelope;
	const at = timestamp(envelope.timestamp ?? payload.timestamp);
	if (payload.type === "message") {
		const role = payload.role;
		if (role !== "user" && role !== "assistant") return [];
		const content = textContent(payload.content);
		if (syntheticCodexMessage(content)) return [];
		const message = normalizedMessage(role, content, at);
		return message ? [message] : [];
	}
	return [];
}

function grokEntry(value: unknown): HindsightMessage[] {
	const envelope = record(value);
	if (!envelope) return [];
	const message = record(envelope.message) ?? envelope;
	const role = message.role;
	if (role !== "user" && role !== "assistant") return [];
	if (role === "user" && (typeof message.prompt_index !== "number" || !Number.isFinite(message.prompt_index))) {
		return [];
	}
	const at = timestamp(message.timestamp ?? envelope.timestamp);
	const output: HindsightMessage[] = [];
	const content = normalizedMessage(role, textContent(message.content), at);
	if (content) output.push(content);
	return output;
}

function claudeEntry(value: unknown, sessionId: string): HindsightMessage[] {
	const entry = record(value);
	if (!entry || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return [];
	if (
		(entry.sessionId && entry.sessionId !== sessionId) ||
		(entry.requestSessionId && entry.requestSessionId !== sessionId)
	) {
		return [];
	}
	const role = entry.type;
	if (role !== "user" && role !== "assistant") return [];
	const content = record(entry.message)?.content;
	const text = textContent(Array.isArray(content) ? content.filter(block => record(block)?.type === "text") : content);
	const message = normalizedMessage(role, text, timestamp(entry.timestamp));
	return message ? [message] : [];
}

function antigravityEntry(value: unknown): HindsightMessage[] {
	const entry = record(value);
	if (!entry) return [];
	const message = record(entry.message);
	const role = entry.role ?? message?.role ?? entry.type;
	const content = entry.content ?? entry.text ?? message?.content ?? message?.text;
	if (typeof content !== "string") return [];
	let turn: HindsightMessage | undefined;
	if (role === "user" || role === "USER_INPUT") {
		const request = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(content);
		const text = request?.[1] ?? content.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "");
		turn = normalizedMessage("user", text, timestamp(entry.timestamp));
	} else if (role === "assistant" || role === "model" || role === "PLANNER_RESPONSE") {
		turn = normalizedMessage("assistant", content, timestamp(entry.timestamp));
	}
	return turn ? [turn] : [];
}

async function parseJsonLines(
	filePath: string,
	parser: (value: unknown) => HindsightMessage[],
): Promise<HindsightMessage[]> {
	const text = await fs.readFile(filePath, "utf8");
	const messages: HindsightMessage[] = [];
	for (const line of text.split(/\r?\n/u)) {
		if (!line.trim()) continue;
		try {
			messages.push(...parser(JSON.parse(line)));
		} catch {}
	}
	return messages;
}

export async function parseCodexTranscript(filePath: string): Promise<HindsightMessage[]> {
	return await parseJsonLines(filePath, codexEntry);
}

export async function parseGrokTranscript(filePath: string): Promise<HindsightMessage[]> {
	return await parseJsonLines(filePath, grokEntry);
}

export function parseClaudeTranscript(filePath: string, sessionId: string): Promise<HindsightMessage[]> {
	return parseJsonLines(filePath, value => claudeEntry(value, sessionId));
}

export function parseAntigravityTranscript(filePath: string): Promise<HindsightMessage[]> {
	return parseJsonLines(filePath, antigravityEntry);
}

export function expectedGrokTranscriptPath(
	cwd: string,
	sessionId: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const home = env.HOME?.trim() || os.homedir();
	return path.join(home, ".grok", "sessions", encodeURIComponent(cwd), sessionId, "chat_history.jsonl");
}

export async function resolveGrokTranscriptPath(
	cwd: string,
	sessionId: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
	const expected = expectedGrokTranscriptPath(cwd, sessionId, env);
	try {
		await fs.access(expected);
		return expected;
	} catch {
		const sessionsRoot = path.join(env.HOME?.trim() || os.homedir(), ".grok", "sessions");
		const matches: string[] = [];
		async function scan(directory: string, depth: number): Promise<void> {
			if (depth > 4) return;
			let entries: Dirent[];
			try {
				entries = await fs.readdir(directory, { withFileTypes: true });
			} catch {
				return;
			}
			for (const entry of entries) {
				const child = path.join(directory, entry.name);
				if (entry.isDirectory()) {
					await scan(child, depth + 1);
				} else if (
					entry.isFile() &&
					entry.name === "chat_history.jsonl" &&
					path.basename(path.dirname(child)) === sessionId
				) {
					matches.push(child);
				}
			}
		}
		await scan(sessionsRoot, 0);
		if (matches.length === 1) return matches[0];
		if (matches.length > 1) throw new Error(`Multiple Grok transcripts found for session ${sessionId}.`);
		throw new Error(`Grok transcript not found for session ${sessionId}.`);
	}
}
