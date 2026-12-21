import * as fs from "node:fs";
import * as path from "node:path";
import { formatDictionaryIssue, getDictionaryNoiseReason, hasTranslation, readDictionaries } from "./dictionary-validation";
import { requireDirectory, requireFiles, saveDynamicTemplates, sourceLiterals, writeScanMetadata } from "./scan-support";

const repo = process.env.OMP_SRC_DIR || process.argv[2] || "";
if (!repo) {
	console.error("用法：OMP_SRC_DIR=<上游源码目录> bun scripts/audit-slash.ts");
	process.exit(1);
}
const slashDir = path.join(repo, "packages/coding-agent/src/slash-commands");
requireDirectory(slashDir);
const files = fs.readdirSync(slashDir).filter(file => file.startsWith("builtin-") && file.endsWith(".ts")).map(file => path.join(slashDir, file));
requireFiles(files, "内置斜杠命令");
const outDir = path.resolve(import.meta.dir, "..", "extracted");
const dictionary = readDictionaries(path.resolve(import.meta.dir, "..", "dicts/zh-CN"));
for (const issue of dictionary.errors) console.error(`词典错误：${formatDictionaryIssue(issue)}`);

const missing = new Set<string>();
let scannedDescriptions = 0;
function auditDescription(text: string): void {
	const value = text.trim();
	if (!value || !/[a-zA-Z]/.test(value) || getDictionaryNoiseReason(value)) return;
	scannedDescriptions++;
	if (!hasTranslation(dictionary.entries, value)) missing.add(value);
}

// 命令快照是此审计的必需输入，损坏或空快照不能产生成功结果。
const livePath = path.join(outDir, "live-builtin-commands.json");
requireFiles([livePath], "内置命令快照");
const live: unknown = JSON.parse(fs.readFileSync(livePath, "utf8").replace(/^\uFEFF/, ""));
if (!Array.isArray(live) || !live.length) throw new Error(`命令快照必须是非空数组：${livePath}`);
function auditCommand(command: unknown): void {
	if (!command || typeof command !== "object" || !("name" in command) || typeof command.name !== "string" || !command.name.trim()) throw new Error("命令快照包含非法命令对象");
	if ("description" in command && command.description !== undefined) {
		if (typeof command.description !== "string" || !command.description.trim()) throw new Error(`命令描述非法：${command.name}`);
		auditDescription(command.description);
	}
	if ("subcommands" in command && command.subcommands !== undefined) {
		if (!Array.isArray(command.subcommands)) throw new Error(`子命令清单非法：${command.name}`);
		for (const child of command.subcommands) auditCommand(child);
	}
}
for (const command of live) auditCommand(command);

const dynamicTemplates = new Set<string>();
for (const file of files) {
	const source = fs.readFileSync(file, "utf8");
	const ranges: Array<{ start: number; end: number }> = [];
	for (const match of source.matchAll(/getTuiAutocompleteDescription:\s*[\s\S]*?(?=\n\t\t(?:handle|subcommands|allowArgs|inlineHint|aliases|icon|modelArgument|acpDescription|description|\}),)/g)) {
		ranges.push({ start: match.index!, end: match.index! + match[0].length });
	}
	for (const match of source.matchAll(/subcommands\(\{[\s\S]*?\n\t\t\}\)/g)) {
		ranges.push({ start: match.index!, end: match.index! + match[0].length });
	}
	for (const literal of sourceLiterals(source)) {
		const context = source.slice(Math.max(0, literal.start - 120), literal.start);
		const range = ranges.find(candidate => literal.start >= candidate.start && literal.end <= candidate.end);
		const direct = /\b(?:inlineChoice\(\s*|(?:description|acpDescription|inlineHint|usage)\s*:\s*)$/.test(context);
		if (!direct && !range) continue;
		if (literal.value === null) {
			if (literal.raw.includes("${")) dynamicTemplates.add(`${path.relative(repo, file).replace(/\\/g, "/")}: ${literal.raw.trim()}`);
			continue;
		}
		const value = literal.value.trim();
		if (!direct && (value.length < 4 || !/[A-Z][a-z]|\s/.test(value) || /^(?:<|\[)/.test(value))) continue;
		auditDescription(value);
	}
}
if (!scannedDescriptions) throw new Error("扫描输入为 0：没有发现任何斜杠命令描述");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "slash-missing-strings.json"), JSON.stringify([...missing].sort(), null, 2) + "\n", "utf8");
const dynamicCount = saveDynamicTemplates(path.join(outDir, "slash-dynamic-templates.txt"), dynamicTemplates);
writeScanMetadata(outDir, "audit-slash", repo, files, { 快照命令: live.length, 已扫描描述: scannedDescriptions, 缺失静态翻译: missing.size, 动态模板: dynamicCount });
console.log(`斜杠命令审计：${scannedDescriptions} 条描述，${missing.size} 条静态漏译，${dynamicCount} 条动态模板待审查。`);
for (const text of [...missing].sort()) console.log(`  漏译：${JSON.stringify(text)}`);
process.exitCode = dictionary.errors.length || missing.size ? 1 : 0;
