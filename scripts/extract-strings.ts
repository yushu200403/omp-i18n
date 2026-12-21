/**
 * 从本地 oh-my-pi 源码提取面向用户的界面字符串（目标版本 v19.8.4）。
 * 处理嵌套模板、注释和字符串拼接。
 *
 * 用法：
 *   bun scripts/extract-strings.ts <上游源码目录> [输出目录]
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { getDictionaryNoiseReason } from "./dictionary-validation";
import { requireDirectory, requireFiles, sourceLiterals, writeScanMetadata } from "./scan-support";

const repoRoot = process.argv[2];
const outDir = process.argv[3] ?? path.resolve(import.meta.dir, "..", "extracted");

if (!repoRoot) {
	console.error("用法：bun scripts/extract-strings.ts <上游源码目录> [输出目录]");
	process.exit(1);
}

requireDirectory(repoRoot);
const caSrc = path.join(repoRoot, "packages", "coding-agent", "src");
const tuiSrc = path.join(repoRoot, "packages", "tui", "src");
requireDirectory(caSrc);
requireDirectory(tuiSrc);
const scannedFiles = new Set<string>();
fs.mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------------------
// Robust JS/TS scanner helpers (properly handles nested `${...}` templates)
// ---------------------------------------------------------------------------
function skipStringOrTemplate(src: string, start: number): { value: string | null; end: number } {
	const quote = src[start]!;
	let i = start + 1;
	let out = "";
	let dynamic = false;
	while (i < src.length) {
		const ch = src[i]!;
		if (ch === "\\") {
			const next = src[i + 1];
			if (next === undefined) {
				i = src.length;
				break;
			}
			if (next === "n") out += "\n";
			else if (next === "t") out += "\t";
			else if (next === "r") out += "\r";
			else if (next === "u" && src[i + 2] === "{") {
				const close = src.indexOf("}", i + 3);
				if (close > 0) {
					out += String.fromCodePoint(parseInt(src.slice(i + 3, close), 16));
					i = close + 1;
					continue;
				}
			} else if (next === "u" && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) {
				out += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16));
				i += 6;
				continue;
			} else if (next === "x" && /^[0-9a-fA-F]{2}$/.test(src.slice(i + 2, i + 4))) {
				out += String.fromCharCode(parseInt(src.slice(i + 2, i + 4), 16));
				i += 4;
				continue;
			} else {
				out += next;
			}
			i += 2;
			continue;
		}
		if (quote === "`" && ch === "$" && src[i + 1] === "{") {
			dynamic = true;
			i += 2;
			let depth = 1;
			while (i < src.length && depth > 0) {
				const c = src[i]!;
				if (c === "/" && src[i + 1] === "/") {
					const nl = src.indexOf("\n", i + 2);
					i = nl === -1 ? src.length : nl + 1;
					continue;
				}
				if (c === "/" && src[i + 1] === "*") {
					const end = src.indexOf("*/", i + 2);
					i = end === -1 ? src.length : end + 2;
					continue;
				}
				if (c === '"' || c === "'" || c === "`") {
					i = skipStringOrTemplate(src, i).end;
					continue;
				}
				if (c === "{") depth++;
				else if (c === "}") depth--;
				i++;
			}
			continue;
		}
		if (ch === quote) {
			return { value: dynamic ? null : out, end: i + 1 };
		}
		out += ch;
		i++;
	}
	return { value: null, end: i };
}

function skipWS(src: string, idx: number): number {
	let i = idx;
	while (i < src.length) {
		const ch = src[i]!;
		if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
			i++;
			continue;
		}
		if (ch === "/" && src[i + 1] === "/") {
			const nl = src.indexOf("\n", i + 2);
			i = nl === -1 ? src.length : nl + 1;
			continue;
		}
		if (ch === "/" && src[i + 1] === "*") {
			const end = src.indexOf("*/", i + 2);
			i = end === -1 ? src.length : end + 2;
			continue;
		}
		break;
	}
	return i;
}

function extractObjectStringProps(src: string, propNames: Set<string>): Map<string, string[]> {
	const found = new Map<string, string[]>();
	let i = 0;
	while (i < src.length) {
		const ch = src[i]!;
		if (ch === "/" && src[i + 1] === "/") {
			const nl = src.indexOf("\n", i + 2);
			i = nl === -1 ? src.length : nl + 1;
			continue;
		}
		if (ch === "/" && src[i + 1] === "*") {
			const end = src.indexOf("*/", i + 2);
			i = end === -1 ? src.length : end + 2;
			continue;
		}
		if (ch === '"' || ch === "'" || ch === "`") {
			i = skipStringOrTemplate(src, i).end;
			continue;
		}
		if (/[a-zA-Z_]/.test(ch)) {
			let j = i + 1;
			while (j < src.length && /[a-zA-Z0-9_]/.test(src[j]!)) j++;
			const ident = src.slice(i, j);
			if (propNames.has(ident)) {
				const k = skipWS(src, j);
				if (src[k] === ":") {
					const vStart = skipWS(src, k + 1);
					const c0 = src[vStart];
					if (c0 === '"' || c0 === "'" || c0 === "`") {
						let acc = "";
						let p = vStart;
						let ok = true;
						while (p < src.length) {
							const pc = src[p];
							if (pc !== '"' && pc !== "'" && pc !== "`") {
								ok = false;
								break;
							}
							const part = skipStringOrTemplate(src, p);
							if (part.value === null) {
								ok = false;
								p = part.end;
								break;
							}
							acc += part.value;
							const after = skipWS(src, part.end);
							if (src[after] === "+") {
								p = skipWS(src, after + 1);
								continue;
							}
							p = after;
							break;
						}
						if (ok && acc) {
							const list = found.get(ident) ?? [];
							list.push(acc);
							found.set(ident, list);
						}
						i = p;
						continue;
					}
				}
			}
			i = j;
			continue;
		}
		i++;
	}
	return found;
}

function isHumanText(s: string): boolean {
	const t = s.trim();
	if (getDictionaryNoiseReason(t)) return false;
	if (t.length < 2) return false;
	if (!/[a-zA-Z]/.test(t)) return false;
	if (/^https?:\/\//.test(t)) return false;
	if (/^#[0-9a-fA-F]{3,8}$/.test(t)) return false;
	if (/^\x1b/.test(t)) return false;
	if (/^omp\.[a-z0-9._-]+$/.test(t)) return false;
	if (/^[a-z0-9]+(?:[._\/:-][a-z0-9]+)+$/.test(t) && !/\s/.test(t)) return false;
	if (/^[a-z_][a-zA-Z0-9_]*$/.test(t) && !/^[A-Z]/.test(t)) {
		const keep = new Set([
			"off", "on", "auto", "all", "none", "yes", "no", "ok", "save", "cancel",
			"close", "done", "back", "next", "skip", "quit", "exit", "copy", "edit",
			"delete", "remove", "add", "new", "open", "reset", "clear", "retry", "stop",
			"start", "run", "kill", "pause", "resume", "help", "search", "filter",
			"enabled", "disabled", "default", "custom", "global", "project", "user",
			"always", "never", "manual", "fast", "slow", "full", "compact", "minimal",
			"low", "medium", "high", "max", "text", "json", "raw", "top", "bottom",
			"left", "right", "show", "hide", "info", "warn", "warning", "error", "debug",
			"idle", "busy", "ready", "failed", "pending", "running", "active", "muted",
			"light", "dark", "system", "local", "remote", "session", "model", "models",
			"theme", "themes", "plugins", "skills", "agents", "tools", "tasks", "files",
			"memory", "context", "shell", "providers", "appearance", "interaction",
			"thinking", "loading", "updating", "saving", "searching", "connecting",
			"true", "false", "unknown", "empty", "status", "cancel", "confirm", "continue",
			"select", "toggle", "apply", "refresh", "reload", "install", "uninstall",
			"update", "upgrade", "enable", "disable", "create", "rename", "export", "import",
		]);
		return keep.has(t);
	}
	return true;
}

function walkFiles(dir: string, exts: string[], out: string[] = []): string[] {
	if (!fs.existsSync(dir)) return out;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "node_modules" || entry.name === "test" || entry.name === "testing" || entry.name === "__tests__") continue;
			walkFiles(full, exts, out);
		} else if (exts.some(e => entry.name.endsWith(e))) {
			out.push(full);
			scannedFiles.add(full);
		}
	}
	return out;
}

function addUnique(set: Set<string>, s: string) {
	const trimmed = s.trim();
	if (isHumanText(trimmed)) set.add(trimmed);
}

// ---------------------------------------------------------------------------
// 1. Slash Commands (builtin-*.ts + live rpc dump if present)
// ---------------------------------------------------------------------------
const slashSet = new Set<string>();
const slashDir = path.join(caSrc, "slash-commands");
requireDirectory(slashDir);
const slashFiles = walkFiles(slashDir, [".ts"]);
requireFiles(slashFiles, "斜杠命令源码");
for (const file of slashFiles) {
	const src = fs.readFileSync(file, "utf8");
	const found = extractObjectStringProps(src, new Set(["description", "acpDescription", "inlineHint", "usage", "title", "placeholder", "empty", "label"]));
	for (const list of found.values()) for (const s of list) addUnique(slashSet, s);
	for (const literal of sourceLiterals(src)) {
		if (literal.value === null) continue;
		const context = src.slice(Math.max(0, literal.start - 240), literal.start);
		if (/\bspeedToggle\(\s*"[^"]+"\s*,\s*$/.test(context) || /\b(?:output|warn|report|notify|showStatus|showWarning|showError)\(\s*$/.test(context)) addUnique(slashSet, literal.value);
	}
}

// Merge live RPC builtin commands if omp.exe is available
const liveRpcPath = path.join(outDir, "live-builtin-commands.json");
if (fs.existsSync(liveRpcPath)) {
	try {
		const cmds = JSON.parse(fs.readFileSync(liveRpcPath, "utf8").replace(/^\uFEFF/, "")) as Array<{
			description?: string;
			input?: { hint?: string };
			subcommands?: Array<{ description?: string; usage?: string }>;
		}>;
		for (const cmd of cmds) {
			if (cmd.description) addUnique(slashSet, cmd.description);
			if (cmd.input?.hint) addUnique(slashSet, cmd.input.hint);
			for (const sub of cmd.subcommands ?? []) {
				if (sub.description) addUnique(slashSet, sub.description);
				if (sub.usage) addUnique(slashSet, sub.usage);
			}
		}
	} catch (error) {
		throw new Error(`无法读取命令快照 ${liveRpcPath}：${error instanceof Error ? error.message : String(error)}`);
	}
}

// ---------------------------------------------------------------------------
// 2. Settings
// ---------------------------------------------------------------------------
const settingsGroups = new Set<string>();
const settingsLabels = new Set<string>();
const settingsDescs = new Set<string>();
const settingsWarnings = new Set<string>();
const settingsExtras = new Set<string>();

const defsPath = path.join(caSrc, "config", "settings-defs.ts");
const allSettingsPath = path.join(caSrc, "config", "all-settings.ts");
const tipsPath = path.join(caSrc, "ui", "welcome", "tips.txt");
requireFiles([defsPath, allSettingsPath, tipsPath], "设置与欢迎提示源码");
for (const file of [defsPath, allSettingsPath, tipsPath]) scannedFiles.add(file);
const defsSrc = fs.readFileSync(defsPath, "utf8");
const tabGroupsMatch = defsSrc.match(/export const TAB_GROUPS[\s\S]*?\n\};/);
if (tabGroupsMatch) {
	for (const m of tabGroupsMatch[0].matchAll(/"([^"]+)"/g)) addUnique(settingsGroups, m[1]!);
}
const settingTabsMatch = defsSrc.match(/export const SETTING_TABS[\s\S]*?\];/);
if (settingTabsMatch) {
	for (const m of settingTabsMatch[0].matchAll(/"([^"]+)"/g)) {
		const tab = m[1]!;
		addUnique(settingsGroups, tab);
		addUnique(settingsGroups, tab[0]!.toUpperCase() + tab.slice(1));
	}
}

const allSettingsSrc = fs.readFileSync(allSettingsPath, "utf8");
const settingsFiles = new Set<string>();
for (const m of allSettingsSrc.matchAll(/from\s+"([^"]+)"/g)) {
	const rel = m[1]!;
	if (rel === "./registry") continue;
	const resolved = path.resolve(caSrc, "config", rel + ".ts");
	if (fs.existsSync(resolved)) settingsFiles.add(resolved);
}
for (const f of walkFiles(caSrc, [".ts"])) {
	if (f.includes("settings")) settingsFiles.add(f);
}

for (const file of settingsFiles) {
	const src = fs.readFileSync(file, "utf8");
	const found = extractObjectStringProps(src, new Set(["label", "description", "warning", "group"]));
	for (const s of found.get("label") ?? []) addUnique(settingsLabels, s);
	for (const s of found.get("description") ?? []) addUnique(settingsDescs, s);
	for (const s of found.get("warning") ?? []) addUnique(settingsWarnings, s);
	for (const s of found.get("group") ?? []) addUnique(settingsGroups, s);
}

// Settings UI overlays & plugin settings
for (const file of [
	...walkFiles(path.join(caSrc, "ui", "styles", "settings"), [".ts", ".tsx"]),
	...walkFiles(path.join(caSrc, "modes", "view-model", "overlays"), [".ts", ".tsx"]),
]) {
	if (!fs.existsSync(file)) continue;
	const src = fs.readFileSync(file, "utf8");
	const found = extractObjectStringProps(src, new Set(["label", "description", "title", "hint", "empty", "placeholder", "head", "warning", "footer", "detail"]));
	for (const list of found.values()) for (const s of list) addUnique(settingsExtras, s);
}

// ---------------------------------------------------------------------------
// 3. Tips & Welcome
// ---------------------------------------------------------------------------
const tipsLines = fs
	.readFileSync(tipsPath, "utf8")
	.split("\n")
	.map(l => l.trim())
	.filter(l => l.length > 0 && !getDictionaryNoiseReason(l));
const welcomeExtras = [
	"Please use nerdfont 😭.",
	"Tip: ",
	"Tip:",
	"NEW!",
	"next launch",
	"update failed",
	"updating…",
];

// ---------------------------------------------------------------------------
// 4. UI Chrome (painters, ui/styles, view-model, controllers, overlays, etc.)
// ---------------------------------------------------------------------------
const chromeSet = new Set<string>();
const chromeProps = new Set([
	"label", "title", "head", "header", "desc", "description", "detail",
	"hint", "placeholder", "empty", "text", "summary", "footer", "note",
	"message", "warning", "confirmLabel", "cancelLabel", "okLabel", "button",
	"caption", "subtitle", "sub", "badge", "tooltip", "body", "prompt",
	"searchPlaceholder", "emptyText", "loadingText", "errorText",
	"headerTitle", "tabLabel", "sectionTitle",
]);
const chromeDirs = [
	path.join(tuiSrc, "term", "painters"),
	path.join(tuiSrc, "term", "widgets"),
	path.join(caSrc, "ui", "styles"),
	path.join(caSrc, "ui", "welcome"),
	path.join(caSrc, "ui", "shell"),
	path.join(caSrc, "ui", "overlays"),
	path.join(caSrc, "ui", "dock"),
	path.join(caSrc, "ui", "composer"),
	path.join(caSrc, "ui", "status"),
	path.join(caSrc, "ui", "forms"),
	path.join(caSrc, "ui", "setup"),
	path.join(caSrc, "modes", "view-model"),
	path.join(caSrc, "modes", "controllers"),
];
for (const dir of chromeDirs) {
	for (const file of walkFiles(dir, [".ts", ".tsx"])) {
		const src = fs.readFileSync(file, "utf8");
		const found = extractObjectStringProps(src, chromeProps);
		for (const list of found.values()) for (const s of list) addUnique(chromeSet, s);
		// Common inline UI labels inside painters & styles
		if (dir.includes("painters") || dir.includes("styles") || dir.includes("view-model") || dir.includes("controllers")) {
			for (const literal of sourceLiterals(src)) {
				if (literal.value === null) continue;
				const context = src.slice(Math.max(0, literal.start - 240), literal.start);
				const value = literal.value.trim();
				if (/\?\?\s*$/.test(context) && value.length <= 120 && !/[{}<>]/.test(value) && /^[A-Z]/.test(value)) addUnique(chromeSet, value);
				if (/\b(?:showStatus|showWarning|showError|notify)\(\s*$/.test(context) || /\bconst\s+[A-Z0-9_]*(?:TITLE|LABEL|HINT|EMPTY|FOOTER|HEAD|HEADER|MSG|PROMPT|TEXT|TAB|TAG|PLACEHOLDER)[A-Z0-9_]*\s*=\s*$/.test(context)) addUnique(chromeSet, value);
			}
		}
	}
}

// ---------------------------------------------------------------------------
// Deduplicate & write
// ---------------------------------------------------------------------------
const sortArr = (s: Iterable<string>) => [...new Set(s)].sort((a, b) => a.localeCompare(b));
const writeJson = (name: string, data: unknown) => {
	fs.writeFileSync(path.join(outDir, name), JSON.stringify(data, null, 2) + "\n", "utf8");
};

const slashArr = sortArr(slashSet);
const groupsArr = sortArr(settingsGroups);
const labelsArr = sortArr([...settingsLabels].filter(s => !settingsGroups.has(s)));
const descsArr = sortArr([...settingsDescs].filter(s => !settingsLabels.has(s) && !settingsGroups.has(s)));
const warningsArr = sortArr(settingsWarnings);
const used = new Set([...slashArr, ...groupsArr, ...labelsArr, ...descsArr, ...warningsArr, ...tipsLines, ...welcomeExtras]);
const extrasArr = sortArr([...settingsExtras].filter(s => !used.has(s)));
for (const s of extrasArr) used.add(s);
const chromeArr = sortArr([...chromeSet].filter(s => !used.has(s)));

writeJson("slash-commands.json", slashArr);
writeJson("settings-groups.json", groupsArr);
writeJson("settings-labels.json", labelsArr);
writeJson("settings-descriptions.json", descsArr);
writeJson("settings-warnings.json", warningsArr);
writeJson("settings-extras.json", extrasArr);
writeJson("tips.json", [...tipsLines, ...welcomeExtras]);
writeJson("ui-chrome.json", chromeArr);

requireFiles([...scannedFiles], "界面字符串提取");
writeScanMetadata(outDir, "extract-strings", repoRoot, [...scannedFiles], {
	斜杠命令: slashArr.length, 设置分组: groupsArr.length, 设置标签: labelsArr.length,
	设置说明: descsArr.length, 设置警告: warningsArr.length, 设置补充: extrasArr.length,
	提示: tipsLines.length + welcomeExtras.length, 界面标签: chromeArr.length,
});
console.log("=== 界面字符串提取统计 ===");
console.log(`  slash-commands.json       : ${slashArr.length}`);
console.log(`  settings-groups.json      : ${groupsArr.length}`);
console.log(`  settings-labels.json      : ${labelsArr.length}`);
console.log(`  settings-descriptions.json: ${descsArr.length}`);
console.log(`  settings-warnings.json    : ${warningsArr.length}`);
console.log(`  settings-extras.json      : ${extrasArr.length}`);
console.log(`  tips.json                 : ${tipsLines.length + welcomeExtras.length}`);
console.log(`  ui-chrome.json            : ${chromeArr.length}`);
console.log(
	`  唯一字符串总数            : ${slashArr.length + groupsArr.length + labelsArr.length + descsArr.length + warningsArr.length + extrasArr.length + tipsLines.length + welcomeExtras.length + chromeArr.length}`,
);
