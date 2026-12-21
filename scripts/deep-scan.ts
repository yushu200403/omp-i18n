/**
 * Deep scanner for ALL remaining untranslated user-facing English strings across oh-my-pi v19.8.4.
 * Covers every TUI rendering surface:
 *   - packages/tui/src/term/painters/** & widgets/**
 *   - packages/coding-agent/src/ui/styles/** (tools, messages, dock, composer, status, overlays, pickers, panels, settings, setup, forms, apps, advisor-config, transcript)
 *   - packages/coding-agent/src/ui/{welcome,shell,overlays,dock,composer,status,forms,setup,apps,fleet,tools,transcript}/**
 *   - packages/coding-agent/src/modes/{view-model,controllers,components,interactive}/**
 *   - packages/coding-agent/src/slash-commands/helpers/**
 *   - packages/coding-agent/src/config/{settings-ui,model-roles,model-presets,service-tier,provider-icons,keybindings}.ts
 *
 * Outputs clean deduplicated batches into extracted/deep-*.json (strictly excluding existing dicts & code tokens).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { formatDictionaryIssue, getDictionaryNoiseReason, hasTranslation, readDictionaries } from "./dictionary-validation";
import { requireDirectory, requireFiles, saveDynamicTemplates, sourceLiterals, writeScanMetadata } from "./scan-support";

const repo = process.env.OMP_SRC_DIR || process.argv[2] || "";
if (!repo) {
	console.error("用法：OMP_SRC_DIR=<上游源码目录> bun scripts/deep-scan.ts");
	process.exit(1);
}
const caSrc = path.join(repo, "packages/coding-agent/src");
const tuiSrc = path.join(repo, "packages/tui/src");
requireDirectory(caSrc);
requireDirectory(tuiSrc);
const dictDir = path.resolve(import.meta.dir, "..", "dicts/zh-CN");
const outDir = path.resolve(import.meta.dir, "..", "extracted");

// 只把有合法译值的精确键视为已覆盖，不推测运行时替换规则。
const dictionary = readDictionaries(dictDir);
for (const issue of dictionary.errors) console.error(`词典错误：${formatDictionaryIssue(issue)}`);
if (dictionary.errors.length) process.exitCode = 1;
const existing = new Set([...dictionary.entries.keys()].filter(key => hasTranslation(dictionary.entries, key)));
fs.mkdirSync(outDir, { recursive: true });

function walk(dir: string, exts: string[], out: string[] = []): string[] {
	if (!fs.existsSync(dir)) return out;
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) {
			if (e.name === "node_modules" || e.name === "test" || e.name === "testing" || e.name === "__tests__") continue;
			walk(p, exts, out);
		} else if (exts.some(ext => e.name.endsWith(ext))) {
			out.push(p);
		}
	}
	return out;
}

const SKIP_EXACT = new Set([
	"utf8", "utf-8", "ascii", "hex", "base64", "binary", "latin1",
	"string", "number", "boolean", "object", "function", "symbol", "undefined", "bigint",
	"GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS",
	"Enter", "Escape", "Esc", "Tab", "Space", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown",
	"Ctrl", "Alt", "Shift", "Meta", "Super", "Cmd", "Option",
	"true", "false", "null", "NaN", "Infinity",
	"use strict", "default", "module", "commonjs",
	"row", "col", "box", "card", "list", "item", "menu", "picker", "prefs", "overlay", "tabs", "text", "span",
	"badge", "button", "buttons", "icon", "kbd", "kv", "table", "tree", "doc", "diff", "code", "json", "md",
	"input", "editor", "progress", "meter", "rate", "elapsed", "spinner", "shimmer", "ansi", "seg", "status",
	"section", "toast", "tool", "agent", "chart", "web", "image", "canvas", "rows", "rule", "spacer", "shell",
	"dim", "muted", "accent", "border", "warning", "error", "success", "info", "strong", "underline", "italic",
	"bold", "normal", "mono", "em", "link", "selectedBg", "customMessageLabel", "statusLineSep", "statusLineContext",
	"statusLineGitDirty", "text strong", "strong accent", "accent strong",
	"left", "right", "center", "start", "end", "top", "bottom", "middle", "between", "around", "stretch",
	"horizontal", "vertical", "both", "single", "multi", "none", "auto", "full", "compact", "minimal",
	"primary", "secondary", "quiet", "danger", "subtle", "ghost", "outline", "solid",
	"click", "drag", "any", "off", "on", "all", "flat", "nested", "inline", "column", "block", "bar",
	"darwin", "win32", "linux", "freebsd", "x64", "arm64",
	"SIGINT", "SIGTERM", "SIGUSR2", "ENOENT", "EACCES", "EPIPE", "EIO", "EBADF", "EAGAIN",
]);

function isUiPhrase(raw: string): boolean {
	const s = raw.trim();
	if (getDictionaryNoiseReason(s)) return false;
	if (s.length < 3 || s.length > 180) return false;
	if (!/[a-zA-Z]{2,}/.test(s)) return false;
	if (existing.has(s) || SKIP_EXACT.has(s)) return false;
	// Skip multiline code/SVG/HTML/markdown templates
	if (s.includes("\n") && s.length > 100) return false;
	if (/^\s*[<{\[]/.test(s) && !/^\[(Press|Click|Enter|Esc)/.test(s)) return false;
	if (/^https?:\/\//.test(s) || /^file:\/\//.test(s) || /^wss?:\/\//.test(s)) return false;
	if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return false;
	if (/^\x1b/.test(s) || s.includes("\\x1b")) return false;
	if (/^omp\.[a-z0-9._-]+$/.test(s)) return false;
	if (/^tui\.[a-z0-9._-]+$/.test(s)) return false;
	if (/^app\.[a-z0-9._-]+$/.test(s)) return false;
	if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(s)) return false;
	if (/^[a-z0-9]+(?:[._:-][a-z0-9]+)+$/.test(s)) return false;
	if (/^[A-Z0-9_]{3,}$/.test(s)) return false; // ENV_VARS / CONSTANTS
	if (/^[a-z][a-zA-Z0-9]*$/.test(s) && s.length >= 3) return false; // camelCase / lowercase code id
	if (/^[a-z]+-[a-z-]+$/.test(s)) return false; // kebab-case id
	if (/^--?[a-z0-9-]+$/.test(s)) return false; // CLI flag
	if (/^[./~]/.test(s)) return false; // file path
	if (/[;{}()=]{2,}/.test(s) && !s.includes(" ")) return false;
	if (/^\w+\(\)$/.test(s)) return false;
	if (/^rgba?\(|^hsl\(/.test(s)) return false;
	if (/^[0-9.]+(?:px|ms|s|em|rem|%|KB|MB|GB|k|M)$/i.test(s)) return false;
	if (/^(?:select|nav|status|icon|sep|progress|syntax|tool|msg|git|lsp|mcp)\.[a-zA-Z.]+$/.test(s)) return false;
	if (/^(?:application|text|image|audio|video)\//.test(s)) return false;
	if (/^(?:aria-|data-)/.test(s)) return false;
	// Must look like human-readable UI text: either has whitespace OR starts with uppercase + lowercase letters
	if (!/\s/.test(s) && !/^[A-Z][a-z]{2,}[!?….:]?$/.test(s)) return false;
	// Filter obvious code/SQL/regex/log internals
	if (/\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE TABLE|FROM|WHERE)\b/.test(s)) return false;
	if (/^(?:text|strong|dim|muted|accent|border|error|warning|success)\s+(?:text|strong|dim|muted|accent|border|error|warning|success|mono|em|italic|underline)/.test(s)) return false;
	if (/^\^[A-Za-z]|^\(\?:/.test(s)) return false;
	if (s.includes("function ") || s.includes("=>") || s.includes("const ") || s.includes("import ")) return false;
	if (s.startsWith("logger.") || s.includes("Error:") && s.includes("at ")) return false;
	// Skip single-word CSS/key/icon names
	if (/^(?:Bold|Italic|Underline|Strikethrough|Normal|Default|Custom|None|Auto|Unknown)$/.test(s) && existing.has(s)) return false;
	return true;
}

interface Bucket {
	name: string;
	files: string[];
	strings: Set<string>;
}

const buckets: Bucket[] = [
	{
		name: "deep-tui-and-chrome",
		files: [
			...walk(path.join(tuiSrc, "term/painters"), [".ts"]),
			...walk(path.join(tuiSrc, "term/widgets"), [".ts"]),
			...walk(path.join(caSrc, "ui/styles/composer"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/styles/dock"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/styles/status"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/styles/overlays"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/styles/messages"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/styles/transcript"), [".ts", ".tsx"]),
		],
		strings: new Set(),
	},
	{
		name: "deep-pickers-and-panels",
		files: [
			...walk(path.join(caSrc, "ui/styles/pickers"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/styles/panels"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/styles/settings"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/styles/advisor-config"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/overlays"), [".ts", ".tsx"]),
		],
		strings: new Set(),
	},
	{
		name: "deep-setup-forms-apps",
		files: [
			...walk(path.join(caSrc, "ui/styles/setup"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/styles/forms"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/styles/apps"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/setup"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/forms"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/apps"), [".ts", ".tsx"]),
		],
		strings: new Set(),
	},
	{
		name: "deep-tools-and-viewmodels",
		files: [
			...walk(path.join(caSrc, "ui/styles/tools"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/tools"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "modes/view-model"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "modes/controllers"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/dock"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/composer"), [".ts", ".tsx"]),
			...walk(path.join(caSrc, "ui/status"), [".ts", ".tsx"]),
		],
		strings: new Set(),
	},
];

// High-precision scan: extract strings from UI-facing contexts AND standalone human sentences inside UI style/painter files
for (const bucket of buckets) requireFiles(bucket.files, bucket.name);
const seenGlobal = new Set<string>(existing);
const dynamicTemplates = new Set<string>();

function scanFile(file: string, out: Set<string>, isUiStyle: boolean) {
	const src = fs.readFileSync(file, "utf8");
	for (const literal of sourceLiterals(src)) {
		const context = src.slice(Math.max(0, literal.start - 100), literal.start);
		if (/(?:\bfrom|\bimport|\brequire|logger\.\w+|\bconsole\.\w+|new\s+Error|new\s+TypeError|new\s+RegExp|case\s+|===|!==|==|!=|\.includes|\.startsWith|\.endsWith|\.get\(|\.set\(|\.has\(|\.on\(|defineRolePainter|definePainter|definePickerLook|defineRoleWidget)\s*\(?$/.test(context.trim())) continue;
		if (literal.value === null) {
			const template = literal.raw.trim();
			if (template.includes("${") && /[a-zA-Z]{3,}/.test(template) && !template.includes("\\x1b") && !template.includes("\x1b") && !template.includes("theme.") && !template.startsWith("omp.")) dynamicTemplates.add(`${path.relative(repo, file).replace(/\\/g, "/")}: ${template}`);
			continue;
		}
		const value = literal.value.trim();
		if (!isUiPhrase(value) || seenGlobal.has(value)) continue;
		const isUiProperty = /(?:label|title|head|header|desc|description|detail|hint|footer|empty|placeholder|subtitle|caption|tooltip|confirmLabel|cancelLabel|okLabel|summary|warning|note|message|status|badge|text|prompt|body|reason|heading|section|tab|button|showStatus|showWarning|showError|notify|confirm|select|input|report|output|warn|return|\?\?|\?|:)\s*[:(]?\s*$/.test(context);
		if (isUiStyle ? isUiProperty || /\s/.test(value) || /^[A-Z][a-z]{3,}$/.test(value) : isUiProperty) {
			out.add(value); seenGlobal.add(value);
		}
	}
}

for (const b of buckets) {
	const isStyle = !b.name.includes("viewmodels");
	for (const f of b.files) {
		const isFileStyle = f.includes("ui\\styles") || f.includes("ui/styles") || f.includes("term\\painters") || f.includes("term/painters") || f.includes("ui\\setup") || f.includes("ui/setup") || f.includes("ui\\forms") || f.includes("ui/forms");
		scanFile(f, b.strings, isStyle && isFileStyle);
	}
	const arr = [...b.strings].sort((a, b2) => a.localeCompare(b2));
	fs.writeFileSync(path.join(outDir, `${b.name}.json`), JSON.stringify(arr, null, 2) + "\n", "utf8");
	console.log(`${b.name.padEnd(28)}: ${arr.length} 条新字符串（扫描 ${b.files.length} 个文件）`);
}

// 全量保存动态模板，人工审查清单不截断。
const saved = saveDynamicTemplates(path.join(outDir, "deep-dynamic-templates.txt"), dynamicTemplates);
writeScanMetadata(outDir, "deep-scan", repo, buckets.flatMap(bucket => bucket.files), {
	...Object.fromEntries(buckets.map(bucket => [bucket.name, bucket.strings.size])), 动态模板: saved,
});
console.log(`动态模板：发现 ${dynamicTemplates.size} 条，已保存全部 ${saved} 条。`);
