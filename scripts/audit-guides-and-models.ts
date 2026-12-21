/**
 * Scans oh-my-pi v19.8.4 for:
 * 1. All model-picker / model-hub / model-browser / model-roles / service-tier / thinking UI strings
 * 2. All operation guides, footers, legends, key hints, empty states, and dialog titles across ALL UI screens
 * Compares against currently loaded dicts/zh-CN/*.json and writes missing strings to extracted/.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { formatDictionaryIssue, getDictionaryNoiseReason, hasTranslation, readDictionaries } from "./dictionary-validation";
import { requireDirectory, requireFiles, saveDynamicTemplates, sourceLiterals, writeScanMetadata } from "./scan-support";

const repo = process.env.OMP_SRC_DIR || process.argv[2] || "";
if (!repo) {
	console.error("用法：OMP_SRC_DIR=<上游源码目录> bun scripts/audit-guides-and-models.ts");
	process.exit(1);
}
const caSrc = path.join(repo, "packages/coding-agent/src");
const tuiSrc = path.join(repo, "packages/tui/src");
requireDirectory(caSrc);
requireDirectory(tuiSrc);
const dictDir = path.resolve(import.meta.dir, "..", "dicts/zh-CN");
const outDir = path.resolve(import.meta.dir, "..", "extracted");

const dictionary = readDictionaries(dictDir);
for (const issue of dictionary.errors) console.error(`词典错误：${formatDictionaryIssue(issue)}`);
const existing = new Set([...dictionary.entries.keys()].filter(key => hasTranslation(dictionary.entries, key)));
fs.mkdirSync(outDir, { recursive: true });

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

function looksLikeUiText(s: string): boolean {
	const t = s.trim();
	if (getDictionaryNoiseReason(t)) return false;
	if (t.length < 2 || t.length > 160) return false;
	if (!/[a-zA-Z]/.test(t)) return false;
	if (/^https?:\/\//.test(t)) return false;
	if (/^#[0-9a-fA-F]{3,8}$/.test(t)) return false;
	if (/^\x1b/.test(t)) return false;
	if (/^omp\.[a-z0-9._-]+$/.test(t)) return false;
	if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(t)) return false;
	if (/^[a-z0-9]+(?:[._-][a-z0-9]+)+$/.test(t) && !/\s/.test(t)) return false;
	if (/^(?:fg|bg|dim|muted|accent|border|text|error|warning|success|strong|underline|italic|mono|code|em)$/.test(t)) return false;
	if (/^(?:row|col|card|section|list|item|picker|prefs|menu|overlay|button|buttons|badge|icon|kbd|kv|tabs|toast|status|tool|agent|doc|diff|md|json|input|editor|table|tree|progress|meter|rate|elapsed|spinner|shimmer|ansi|seg|canvas|rows|rule|spacer|chart|web|image|shell|link|sep|nav|left|right|center|start|end|top|bottom|none|auto|bold|normal|small|large|medium|tight|loose|primary|secondary|quiet|danger|info|warn|horizontal|vertical|both|all|single|multi|choice|switch|number|string|boolean|array|record|enum|user|project|global|local|remote)$/.test(t)) return false;
	return true;
}

// 1. Model picker / hub / browser / roles / thinking files
const modelFiles = [
	...walk(path.join(caSrc, "ui/styles/pickers"), [".ts", ".tsx"]).filter(f => /model|hub-frame|common/.test(path.basename(f))),
	...walk(path.join(caSrc, "modes/view-model/overlays"), [".ts", ".tsx"]).filter(f => /model|selector|picker|role|thinking|tier|preset/.test(path.basename(f))),
	...walk(path.join(caSrc, "modes"), [".ts", ".tsx"]).filter(f => /model-browser|model-picker|selector/.test(path.basename(f))),
	path.join(caSrc, "config/model-roles.ts"),
	path.join(caSrc, "config/model-selector.ts"),
	path.join(caSrc, "config/service-tier.ts"),
	path.join(caSrc, "ui/styles/setup/model.ts"),
	path.join(caSrc, "ui/styles/setup/sign-in.ts"),
	path.join(caSrc, "ui/styles/setup/scenes.ts"),
	path.join(caSrc, "ui/styles/setup/wizard.ts"),
];
requireFiles(modelFiles, "模型选择与设置界面");

const modelStrings = new Map<string, string>(); // text -> first file
const modelTemplates = new Set<string>();

function scanFileForUiStrings(file: string, target: Map<string, string>, tplTarget: Set<string>, aggressive = false) {
	const rel = path.relative(repo, file).replace(/\\/g, "/");
	const src = fs.readFileSync(file, "utf8");
	for (const literal of sourceLiterals(src)) {
		const context = src.slice(Math.max(0, literal.start - 120), literal.start);
		if (/(?:\bfrom|\bimport|\brequire|logger\.\w+|console\.\w+|new\s+(?:Error|RegExp)|===|!==|\.includes|\.startsWith|\.endsWith|\.get|\.set|\.has)\s*\(?\s*$/.test(context)) continue;
		const value = literal.value?.trim();
		if (value === undefined) {
			const template = literal.raw.trim();
			if (template.includes("${") && /\b(?:to |match|model|role|provider|selected|shown|hidden|page|filter|search|sort|tier|effort|cost|price|tok|ctx|press |click |esc|enter|tab|space|saved|loaded|found|available|running|pending|failed|done|open|closed|active|enabled|disabled|pinned|assigned|account|count|total|limit|quota|reset|remaining|used|free|fast|slow)\b/i.test(template) && !template.includes("\\x1b") && !template.includes("\x1b") && !template.includes("theme.")) tplTarget.add(`${rel}: ${template}`);
			continue;
		}
		if (!looksLikeUiText(value) || existing.has(value) || target.has(value)) continue;
		const isProperty = /\b(?:label|title|head|header|desc|description|detail|hint|footer|empty|placeholder|subtitle|caption|tooltip|confirmLabel|cancelLabel|okLabel|action|text|summary|warning|note|message|status|badge|roleLabel|group|tab|button)\s*:\s*$/.test(context);
		const isGuide = /\b(?:to (?:close|cancel|select|confirm|toggle|switch|jump|exit|navigate|search|filter|edit|delete|remove|copy|save|reset|apply|clear|open|preview|expand|collapse|scroll|move|cycle|set|pin|unpin|assign|refresh|retry|quit|back|reorder|show|hide|browse|star|favorite|unfavorite|enable|disable|install|uninstall|update|approve|deny|reject|allow|remember|rename|fork|branch|export|share|stop|kill|pause|resume|send|submit|pick|choose|change|add|create|test|reauth|logout|login)|type to|press |click |drag |no matching|no results|no items|no models|no sessions|no plugins|no tools|no agents|no history|no jobs|no tasks|loading|searching|refreshing|all models|role models|default model|favorite|favorites|recent|assigned|unassigned|pinned|hidden|shown|enabled|disabled|configured|unconfigured|unavailable|available|supported|unsupported|current|active|thinking|effort|context|speed|tier|price|pricing|cost|cache|vision|reasoning|provider|providers|preset|presets|account|accounts|scope|global|project|session|status|sort|filter|group|show |hide |toggle |reset |clear |save |cancel|close|back|next|prev|done|confirm|delete|remove|rename|copy |edit |open |run |start|stop|pause|resume|retry|refresh|reload|install|uninstall|upgrade|update|enable|disable|test|add |new |select |switch |assign |unassign|pin |unpin |star |unstar |only|all|none|any|off|on|auto|manual|free|paid|fast|slow|flex|priority|standard|ultrafast|extended)\b/i.test(value);
		if (isProperty || isGuide || aggressive && /^[A-Z][a-zA-Z0-9 ,./:;()\-+&→·…'"!?]+$/.test(value) && (value.includes(" ") || value.length >= 4)) target.set(value, rel);
	}
}

for (const f of modelFiles) scanFileForUiStrings(f, modelStrings, modelTemplates, true);

// 2. ALL other pages' operation guides / footers / hints
const guideFiles = [
	...walk(path.join(tuiSrc, "term/painters"), [".ts"]),
	...walk(path.join(tuiSrc, "term/widgets"), [".ts"]),
	...walk(path.join(caSrc, "ui/styles/pickers"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "ui/styles/panels"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "ui/styles/settings"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "ui/styles/setup"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "ui/styles/forms"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "ui/styles/apps"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "ui/styles/dock"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "ui/styles/overlays"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "ui/styles/composer"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "ui/styles/status"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "ui/styles/advisor-config"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "modes/view-model/overlays"), [".ts", ".tsx"]),
	...walk(path.join(caSrc, "modes/controllers"), [".ts", ".tsx"]),
].filter(f => !modelFiles.includes(f));

requireFiles(guideFiles, "界面操作引导");
const guideStrings = new Map<string, string>();
const guideTemplates = new Set<string>();
for (const f of guideFiles) scanFileForUiStrings(f, guideStrings, guideTemplates, false);

// Deduplicate guideStrings against modelStrings
for (const k of modelStrings.keys()) guideStrings.delete(k);

// Also extract specific footer/hint lines containing `·` or `keyLabel` / `bindingGlyph` / `caps(`
const footerPatterns = new Set<string>();
const allUiFiles = [...new Set([...modelFiles, ...guideFiles])];
for (const f of allUiFiles) {
	const rel = path.relative(repo, f).replace(/\\/g, "/");
	const src = fs.readFileSync(f, "utf8");
	for (const literal of sourceLiterals(src)) {
		const value = (literal.value ?? literal.raw).trim();
		if (getDictionaryNoiseReason(value) || value.includes("theme.")) continue;
		const context = src.slice(Math.max(0, literal.start - 180), literal.start);
		if (/(?:footer|hint|legend|help|controls|keys|bar)\w*\s*(?:=|:|\([^)]*\)\s*=>)\s*$/i.test(context) || value.includes("·") && /[a-zA-Z]{2,}/.test(value)) footerPatterns.add(`${rel}: ${value}`);
	}
}

fs.writeFileSync(
	path.join(outDir, "model-picker-strings.json"),
	JSON.stringify([...modelStrings.keys()].sort((a, b) => a.localeCompare(b)), null, 2) + "\n",
	"utf8",
);
fs.writeFileSync(
	path.join(outDir, "page-guides-strings.json"),
	JSON.stringify([...guideStrings.keys()].sort((a, b) => a.localeCompare(b)), null, 2) + "\n",
	"utf8",
);
fs.writeFileSync(
	path.join(outDir, "footer-patterns.txt"),
	[...footerPatterns].sort().join("\n") + "\n",
	"utf8",
);
const templateCount = saveDynamicTemplates(path.join(outDir, "ui-templates.txt"), [...modelTemplates, ...guideTemplates]);
writeScanMetadata(outDir, "audit-guides-and-models", repo, allUiFiles, {
	模型界面漏译: modelStrings.size, 操作引导漏译: guideStrings.size, 页脚模式: footerPatterns.size, 动态模板: templateCount,
});
process.exitCode = dictionary.errors.length || modelStrings.size || guideStrings.size ? 1 : 0;
console.log("=== 界面引导与模型覆盖审计 ===");
console.log(`  model-picker-strings.json : ${modelStrings.size}`);
console.log(`  page-guides-strings.json  : ${guideStrings.size}`);
console.log(`  footer-patterns.txt       : ${footerPatterns.size}`);
console.log(`  ui-templates.txt          : ${templateCount}`);
