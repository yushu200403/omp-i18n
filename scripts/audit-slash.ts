import * as fs from "node:fs";
import * as path from "node:path";

const repo = process.env.OMP_SRC_DIR || process.argv[2] || "";
if (!repo) {
	console.error("Usage: OMP_SRC_DIR=/path/to/oh-my-pi bun scripts/audit-slash.ts");
	process.exit(1);
}
const slashDir = path.join(repo, "packages/coding-agent/src/slash-commands");
const dictDir = path.resolve(import.meta.dir, "..", "dicts/zh-CN");

const dict = new Map<string, string>();
for (const f of fs.readdirSync(dictDir)) {
	if (!f.endsWith(".json")) continue;
	const obj = JSON.parse(fs.readFileSync(path.join(dictDir, f), "utf8")) as Record<string, string>;
	for (const [k, v] of Object.entries(obj)) dict.set(k.trim(), v);
}

// 1. Audit live-builtin-commands.json
const livePath = path.resolve(import.meta.dir, "..", "extracted/live-builtin-commands.json");
const live = JSON.parse(fs.readFileSync(livePath, "utf8").replace(/^\uFEFF/, "")) as Array<{
	name: string;
	description?: string;
	subcommands?: Array<{ name: string; description?: string }>;
}>;

const missing = new Set<string>();
for (const c of live) {
	if (c.description && !dict.has(c.description.trim())) missing.add(c.description.trim());
	for (const s of c.subcommands ?? []) {
		if (s.description && !dict.has(s.description.trim())) missing.add(s.description.trim());
	}
}

// 2. Scan ALL builtin-*.ts for inlineChoice(...), subcommands({...}), getTuiAutocompleteDescription, return "..."
const files = fs.readdirSync(slashDir).filter(f => f.startsWith("builtin-") && f.endsWith(".ts"));
const dynPatterns = new Set<string>();

for (const f of files) {
	const src = fs.readFileSync(path.join(slashDir, f), "utf8");
	// inlineChoice("...")
	for (const m of src.matchAll(/inlineChoice\(\s*(["'])((?:\\.|(?!\1).)+)\1/g)) {
		const s = m[2]!.trim();
		if (!dict.has(s)) missing.add(s);
	}
	// subcommands({ key: "...", key2: ["...", "..."] })
	for (const sm of src.matchAll(/subcommands\(\{([\s\S]*?)\n\t\t\}\)/g)) {
		const body = sm[1]!;
		for (const lm of body.matchAll(/:\s*(?:\[\s*)?(["'])((?:\\.|(?!\1).)+)\1/g)) {
			const s = lm[2]!.trim();
			if (s.length >= 4 && /[a-zA-Z]/.test(s) && !s.startsWith("[") && !s.startsWith("<") && !dict.has(s)) {
				missing.add(s);
			}
		}
	}
	// getTuiAutocompleteDescription blocks — grab ALL static string returns AND template literals
	for (const dm of src.matchAll(/getTuiAutocompleteDescription:\s*[\s\S]*?(?=\n\t\t(?:handle|subcommands|allowArgs|inlineHint|aliases|icon|modelArgument|acpDescription|description|\}),)/g)) {
		const block = dm[0];
		for (const qm of block.matchAll(/(["'])((?:\\.|(?!\1).)+)\1/g)) {
			const s = qm[2]!.trim();
			if (s.length >= 4 && /[A-Z][a-z]/.test(s) && !dict.has(s)) missing.add(s);
		}
		for (const tm of block.matchAll(/`([^`]+)`/g)) {
			const s = tm[1]!.trim();
			if (s.includes("${")) dynPatterns.add(`${f}: ${s}`);
			else if (s.length >= 4 && !dict.has(s)) missing.add(s);
		}
	}
}

console.log(`=== Missing static slash/subcommand descriptions (${missing.size}) ===`);
for (const s of [...missing].sort()) console.log("  -", JSON.stringify(s));
console.log(`\n=== Dynamic getTuiAutocompleteDescription templates (${dynPatterns.size}) ===`);
for (const s of [...dynPatterns].sort()) console.log("  *", s);
