import * as fs from "node:fs";
import * as path from "node:path";
import { formatDictionaryIssue, getDictionaryNoiseReason, hasTranslation, readDictionaries } from "./dictionary-validation";
import { requireDirectory, requireFiles, sourceLiterals, writeScanMetadata } from "./scan-support";

const repo = process.env.OMP_SRC_DIR || process.argv[2] || "";
if (!repo) {
	console.error("用法：OMP_SRC_DIR=<上游源码目录> bun scripts/deep-scan-clean.ts");
	process.exit(1);
}
const caSrc = path.join(repo, "packages/coding-agent/src");
requireDirectory(caSrc);
const dictDir = path.resolve(import.meta.dir, "..", "dicts/zh-CN");
const outDir = path.resolve(import.meta.dir, "..", "extracted");

const dictionary = readDictionaries(dictDir);
for (const issue of dictionary.errors) console.error(`词典错误：${formatDictionaryIssue(issue)}`);
if (dictionary.errors.length) process.exitCode = 1;
const existing = new Set([...dictionary.entries.keys()].filter(key => hasTranslation(dictionary.entries, key)));

function isCleanPhrase(s: string): boolean {
	const t = s.trim();
	if (getDictionaryNoiseReason(t)) return false;
	if (t.length < 2 || t.length > 160) return false;
	if (!/[a-zA-Z]{2,}/.test(t)) return false;
	if (existing.has(t)) return false;
	// Reject JSX/TS code fragments
	if (t.includes("\n\t") || t.includes("\t") || t.includes("=>") || t.includes("===") || t.includes("!==")) return false;
	if (t.includes("??") || t.includes("return ") || t.includes("const ") || t.includes("function ")) return false;
	if (t.includes("stringField(") || t.includes("slice(") || t.includes("indexOf(") || t.includes(".includes(")) return false;
	if (t.includes("<code ") || t.includes("<row ") || t.includes("<col ") || t.includes("<text ")) return false;
	if (/^[,;:)(\]{}|]/.test(t) && !/^\([a-zA-Z]/.test(t)) return false;
	if (/^·\s*/.test(t) || /[:;,(]$/.test(t) && t.length < 15 && !/^[A-Z][a-z]+:$/.test(t)) {
		// keep clean `· Foo` ONLY if it has real words, skip truncated fragments like `: ` or `, text:`
		if (t.startsWith("· ") && /^[A-Za-z0-9 \-—']+$/.test(t.slice(2))) return true;
		if (!t.endsWith(":")) return false;
	}
	return true;
}

function cleanFile(name: string): string[] {
	const file = path.join(outDir, name);
	requireFiles([file], "深度扫描产物");
	const arr: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
	if (!Array.isArray(arr) || !arr.every(item => typeof item === "string")) throw new Error(`扫描产物必须是字符串数组：${file}`);
	return [...new Set((arr as string[]).filter(isCleanPhrase))];
}

// 1. Clean existing deep scan outputs
const pickers = cleanFile("deep-pickers-and-panels.json");
const setupApps = cleanFile("deep-setup-forms-apps.json");
const toolsVm = cleanFile("deep-tools-and-viewmodels.json");

// 2. Also scan interactive-mode.ts, interactive/*, cli/git-tui/*, and ui/styles/tools/* clean labels
const extra = new Set<string>();
const seen = new Set([...existing, ...pickers, ...setupApps, ...toolsVm]);

function walk(dir: string, exts: string[], out: string[] = []): string[] {
	if (!fs.existsSync(dir)) return out;
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) {
			if (e.name === "node_modules" || e.name === "test" || e.name === "__tests__") continue;
			walk(p, exts, out);
		} else if (exts.some(ext => e.name.endsWith(ext))) {
			out.push(p);
		}
	}
	return out;
}

const interactiveFiles = [
	path.join(caSrc, "modes/interactive-mode.ts"),
	...walk(path.join(caSrc, "modes/interactive"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "modes/controllers"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "cli/git-tui"), [".ts", ".tsx"]),
];
requireFiles(interactiveFiles, "交互界面源码");

for (const f of interactiveFiles) {
	const src = fs.readFileSync(f, "utf8");
	for (const literal of sourceLiterals(src)) {
		if (literal.value === null) continue;
		const context = src.slice(Math.max(0, literal.start - 100), literal.start);
		if (!/\b(?:(?:showStatus|showWarning|showError|notify|confirm|setStatus|setTitle)\(\s*|(?:title|label|empty|placeholder|hint|footer|confirmLabel|cancelLabel|description|detail|summary|message|heading)\s*:\s*)$/.test(context)) continue;
		const value = literal.value.trim();
		if (isCleanPhrase(value) && !seen.has(value)) { extra.add(value); seen.add(value); }
	}
}

// High-signal UI labels in ui/styles/tools/* (headers, status badges, empty labels)
const toolFiles = walk(path.join(caSrc, "ui/styles/tools"), [".ts", ".tsx"]);
requireFiles(toolFiles, "工具界面源码");
for (const f of toolFiles) {
	const src = fs.readFileSync(f, "utf8");
	for (const literal of sourceLiterals(src)) {
		if (literal.value === null) continue;
		const context = src.slice(Math.max(0, literal.start - 100), literal.start);
		const value = literal.value.trim();
		if (/\b(?:title|label|empty|hint|summary|status|badge|placeholder|heading)\s*:\s*$/.test(context) && isCleanPhrase(value) && !seen.has(value) && /^[A-Z(]/.test(value)) {
			extra.add(value); seen.add(value);
		}
	}
}

const extraArr = [...extra].sort((a, b) => a.localeCompare(b));

fs.writeFileSync(path.join(outDir, "v2-pickers-panels.json"), JSON.stringify(pickers, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(outDir, "v2-setup-forms-apps.json"), JSON.stringify(setupApps, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(outDir, "v2-tools-viewmodels.json"), JSON.stringify(toolsVm, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(outDir, "v2-interactive-git-tools.json"), JSON.stringify(extraArr, null, 2) + "\n", "utf8");

writeScanMetadata(outDir, "deep-scan-clean", repo, [...interactiveFiles, ...toolFiles], {
	选择面板: pickers.length, 设置表单应用: setupApps.length, 工具视图: toolsVm.length, 交互界面: extraArr.length,
});
console.log("=== 清理提取统计 ===");
console.log(`  v2-pickers-panels.json        : ${pickers.length}`);
console.log(`  v2-setup-forms-apps.json      : ${setupApps.length}`);
console.log(`  v2-tools-viewmodels.json      : ${toolsVm.length}`);
console.log(`  v2-interactive-git-tools.json : ${extraArr.length}`);
console.log(`  新增有效字符串总数             : ${pickers.length + setupApps.length + toolsVm.length + extraArr.length}`);
