import * as fs from "node:fs";
import * as path from "node:path";

const repo = process.env.OMP_SRC_DIR || process.argv[2] || "";
if (!repo) {
	console.error("Usage: OMP_SRC_DIR=/path/to/oh-my-pi bun scripts/deep-scan-clean.ts");
	process.exit(1);
}
const caSrc = path.join(repo, "packages/coding-agent/src");
const dictDir = path.resolve(import.meta.dir, "..", "dicts/zh-CN");
const outDir = path.resolve(import.meta.dir, "..", "extracted");

const existing = new Set<string>();
for (const f of fs.readdirSync(dictDir)) {
	if (!f.endsWith(".json")) continue;
	const obj = JSON.parse(fs.readFileSync(path.join(dictDir, f), "utf8")) as Record<string, string>;
	for (const k of Object.keys(obj)) existing.add(k.trim());
}

function isCleanPhrase(s: string): boolean {
	const t = s.trim();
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
	const arr = JSON.parse(fs.readFileSync(path.join(outDir, name), "utf8")) as string[];
	return [...new Set(arr.filter(isCleanPhrase))];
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
].filter(f => fs.existsSync(f));

for (const f of interactiveFiles) {
	const src = fs.readFileSync(f, "utf8");
	// showStatus / showWarning / showError / notify / confirm / select / input / title / placeholder / label
	for (const m of src.matchAll(/\b(?:showStatus|showWarning|showError|notify|confirm|setStatus|setTitle)\(\s*(["'])((?:\\.|(?!\1).){3,150})\1/g)) {
		const v = m[2]!.trim();
		if (isCleanPhrase(v) && !seen.has(v)) {
			extra.add(v);
			seen.add(v);
		}
	}
	for (const m of src.matchAll(/\b(?:title|label|empty|placeholder|hint|footer|confirmLabel|cancelLabel|description|detail|summary|message|heading)\s*:\s*(["'])((?:\\.|(?!\1).){3,150})\1/g)) {
		const v = m[2]!.trim();
		if (isCleanPhrase(v) && !seen.has(v)) {
			extra.add(v);
			seen.add(v);
		}
	}
}

// High-signal UI labels in ui/styles/tools/* (headers, status badges, empty labels)
const toolFiles = walk(path.join(caSrc, "ui/styles/tools"), [".ts", ".tsx"]);
for (const f of toolFiles) {
	const src = fs.readFileSync(f, "utf8");
	for (const m of src.matchAll(/\b(?:title|label|empty|hint|summary|status|badge|placeholder|heading)\s*:\s*(["'])((?:\\.|(?!\1).){3,80})\1/g)) {
		const v = m[2]!.trim();
		if (isCleanPhrase(v) && !seen.has(v) && /^[A-Z(]/.test(v)) {
			extra.add(v);
			seen.add(v);
		}
	}
}

const extraArr = [...extra].sort((a, b) => a.localeCompare(b));

fs.writeFileSync(path.join(outDir, "v2-pickers-panels.json"), JSON.stringify(pickers, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(outDir, "v2-setup-forms-apps.json"), JSON.stringify(setupApps, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(outDir, "v2-tools-viewmodels.json"), JSON.stringify(toolsVm, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(outDir, "v2-interactive-git-tools.json"), JSON.stringify(extraArr, null, 2) + "\n", "utf8");

console.log("=== Clean v2 Extraction Summary ===");
console.log(`  v2-pickers-panels.json        : ${pickers.length}`);
console.log(`  v2-setup-forms-apps.json      : ${setupApps.length}`);
console.log(`  v2-tools-viewmodels.json      : ${toolsVm.length}`);
console.log(`  v2-interactive-git-tools.json : ${extraArr.length}`);
console.log(`  TOTAL brand-new clean strings : ${pickers.length + setupApps.length + toolsVm.length + extraArr.length}`);
