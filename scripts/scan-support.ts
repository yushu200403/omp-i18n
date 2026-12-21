import * as fs from "node:fs";
import * as path from "node:path";

export function requireDirectory(directory: string): void {
	if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) throw new Error(`必需上游目录不存在：${directory}`);
}

export function requireFiles(files: readonly string[], label: string): void {
	if (!files.length) throw new Error(`扫描输入为 0：${label}`);
	for (const file of files) if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`必需扫描文件不存在：${file}`);
}

export function writeScanMetadata(outDir: string, name: string, repo: string, files: readonly string[], counts: Record<string, number>): void {
	const manifest = path.join(repo, "packages", "coding-agent", "package.json");
	const rootManifest = path.join(repo, "package.json");
	let version: string | null = null;
	for (const file of [manifest, rootManifest]) {
		if (!fs.existsSync(file)) continue;
		const data: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
		if (data && typeof data === "object" && "version" in data && typeof data.version === "string") { version = data.version; break; }
	}
	fs.mkdirSync(outDir, { recursive: true });
	fs.writeFileSync(path.join(outDir, `${name}-metadata.json`), JSON.stringify({
		来源目录: path.resolve(repo), 来源版本: version, 扫描文件数: new Set(files).size,
		扫描文件: [...new Set(files)].map(file => path.relative(repo, file).replace(/\\/g, "/")).sort(), 产物统计: counts,
	}, null, 2) + "\n", "utf8");
}

export function saveDynamicTemplates(file: string, templates: Iterable<string>): number {
	const all = [...new Set(templates)].sort();
	fs.writeFileSync(file, all.length ? all.join("\n") + "\n" : "", "utf8");
	return all.length;
}

export interface SourceLiteral {
	start: number;
	end: number;
	value: string | null;
	raw: string;
}

/** 跳过注释并成对处理字符串及嵌套模板，避免把注释或插值中的引号当成 UI 文本。 */
export function* sourceLiterals(source: string): Generator<SourceLiteral> {
	function readLiteral(start: number): SourceLiteral {
		const quote = source[start]!;
		let offset = start + 1;
		let value = "";
		let dynamic = false;
		while (offset < source.length) {
			const character = source[offset]!;
			if (character === "\\") {
				const escaped = source[offset + 1];
				if (escaped === undefined) break;
				if (escaped === "n") value += "\n";
				else if (escaped === "r") value += "\r";
				else if (escaped === "t") value += "\t";
				else if (escaped === "x" && /^[\da-f]{2}$/i.test(source.slice(offset + 2, offset + 4))) {
					value += String.fromCharCode(parseInt(source.slice(offset + 2, offset + 4), 16)); offset += 4; continue;
				} else if (escaped === "u" && /^[\da-f]{4}$/i.test(source.slice(offset + 2, offset + 6))) {
					value += String.fromCharCode(parseInt(source.slice(offset + 2, offset + 6), 16)); offset += 6; continue;
				} else if (escaped === "u" && source[offset + 2] === "{") {
					const close = source.indexOf("}", offset + 3);
					const digits = source.slice(offset + 3, close);
					if (close > 0 && /^[\da-f]+$/i.test(digits) && parseInt(digits, 16) <= 0x10ffff) {
						value += String.fromCodePoint(parseInt(digits, 16)); offset = close + 1; continue;
					}
					value += escaped;
				} else if (escaped !== "\n") value += escaped;
				offset += 2; continue;
			}
			if (quote === "`" && character === "$" && source[offset + 1] === "{") {
				dynamic = true; offset += 2;
				let depth = 1;
				while (offset < source.length && depth) {
					const current = source[offset]!;
					if (current === '"' || current === "'" || current === "`") { offset = readLiteral(offset).end; continue; }
					if (source.startsWith("//", offset)) { const end = source.indexOf("\n", offset + 2); offset = end < 0 ? source.length : end + 1; continue; }
					if (source.startsWith("/*", offset)) { const end = source.indexOf("*/", offset + 2); offset = end < 0 ? source.length : end + 2; continue; }
					if (current === "{") depth++;
					if (current === "}") depth--;
					offset++;
				}
				continue;
			}
			if (character === quote) return { start, end: offset + 1, value: dynamic ? null : value, raw: source.slice(start + 1, offset) };
			value += character; offset++;
		}
		return { start, end: offset, value: null, raw: source.slice(start + 1, offset) };
	}
	let offset = 0;
	while (offset < source.length) {
		if (source.startsWith("//", offset)) { const end = source.indexOf("\n", offset + 2); offset = end < 0 ? source.length : end + 1; continue; }
		if (source.startsWith("/*", offset)) { const end = source.indexOf("*/", offset + 2); offset = end < 0 ? source.length : end + 2; continue; }
		if (source[offset] === "/" && /(?:[=(:,\[!&|?{};]|\b(?:return|throw|case|yield|typeof|void|delete))\s*$/.test(source.slice(Math.max(0, offset - 40), offset))) {
			let end = offset + 1;
			let inClass = false;
			while (end < source.length && source[end] !== "\n") {
				if (source[end] === "\\") { end += 2; continue; }
				if (source[end] === "[") inClass = true;
				else if (source[end] === "]") inClass = false;
				else if (source[end] === "/" && !inClass) { end++; break; }
				end++;
			}
			if (source[end - 1] === "/") {
				while (end < source.length && /[a-z]/i.test(source[end]!)) end++;
				offset = end; continue;
			}
		}
		if (source[offset] === '"' || source[offset] === "'" || source[offset] === "`") {
			const literal = readLiteral(offset); yield literal; offset = literal.end; continue;
		}
		offset++;
	}
}
