import * as fs from "node:fs";
import * as path from "node:path";

export interface DictionaryIssue {
	file: string;
	key?: string;
	message: string;
}

export interface DictionaryReport {
	files: number;
	entries: Map<string, string>;
	errors: DictionaryIssue[];
	warnings: DictionaryIssue[];
	identities: number;
}

const styleTokens: Record<string, true> = {
	text: true, strong: true, dim: true, muted: true, accent: true, border: true, error: true, warning: true,
	success: true, info: true, mono: true, em: true, italic: true, underline: true, bold: true, normal: true,
	path: true, num: true, del: true, ins: true, toolDiffAdded: true, toolDiffRemoved: true, toolTitle: true,
	syntaxFunction: true, syntaxNumber: true, syntaxPunctuation: true, syntaxString: true,
};

export interface ParsedDictionary {
	entries: Map<string, string>;
	errors: DictionaryIssue[];
}

const untranslatedDescription = /^(?:Please\b|(?:Open|Close|Show|Hide|Toggle|Enable|Disable|Set|Select|Choose|Enter|Press|Click|Run|List|Add|Remove|Delete|Search|Filter|Switch|Reset|Clear|Save|Load|Copy|Move|Create|Start|Stop|Resume|Reload|Install|Update|Configure|Manage|No|Cannot|Failed|Unable|This|That|The|A|An)\s+[a-zA-Z])|\b(?:is required|not found|not available|must be|to (?:close|cancel|select|confirm|toggle|switch|exit))\b/;

/** 仅识别明确的源码残片，不把正常英文标签或品牌当作噪声。 */
export function getDictionaryNoiseReason(text: string): string | undefined {
	const value = text.trim();
	if (/(?:^|\n)\s*\*\s|^\/\*|^\/\/\s/.test(value)) return "源码注释残片";
	const tokens = value.split(/\s+/);
	if (tokens.length > 1 && tokens.every(token => Object.hasOwn(styleTokens, token))) return "样式 token 组合";
	if (/^(?:(?:max|spans|className|style)=\{|(?:\([^)]*\)|[A-Za-z_]\w*)\s*=>|(?:const|let|function)\s|import\s+(?:["'{*]|type\b|[\w$]+\s*(?:,|from\b)))/.test(value)) return "源码或 JSX 残片";
	if (/^(?:\\x1b|\x1b)\[/.test(value)) return "ANSI 控制序列";
	if (/^<(?:assistant|user|tool|system)>[\s\S]*<\/(?:assistant|user|tool|system)>/.test(value)) return "消息结构模板";
	return undefined;
}

/** 先按 JSON 语法读取对象成员，避免 JSON.parse 覆盖重复键；不以正则猜测键。 */
export function parseDictionaryText(raw: string, file = "词典"): ParsedDictionary {
	const errors: DictionaryIssue[] = [];
	const entries = new Map<string, string>();
	let offset = 0;
	const fail = (message: string): never => { throw new Error(`${message}（位置 ${offset}）`); };
	const whitespace = () => { while (offset < raw.length && /[\x20\t\r\n]/.test(raw[offset]!)) offset++; };
	const string = (): string => {
		if (raw[offset] !== '"') fail("应为 JSON 字符串");
		const start = offset++;
		while (offset < raw.length) {
			const character = raw[offset++]!;
			if (character === "\\") {
				if (offset >= raw.length) fail("字符串未结束");
				offset++;
				continue;
			}
			if (character === '"') return JSON.parse(raw.slice(start, offset)) as string;
		}
		return fail("字符串未结束");
	};
	const value = (): void => {
		whitespace();
		const character = raw[offset];
		if (character === '"') { string(); return; }
		if (character === "{") { object(false); return; }
		if (character === "[") {
			offset++; whitespace();
			if (raw[offset] === "]") { offset++; return; }
			while (true) {
				value(); whitespace();
				if (raw[offset] === "]") { offset++; return; }
				if (raw[offset++] !== ",") fail("数组缺少逗号");
			}
		}
		const match = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(raw.slice(offset));
		if (!match) fail("非法 JSON 值");
		offset += match![0].length;
	};
	const object = (root: boolean): void => {
		offset++; whitespace();
		const keys = new Set<string>();
		if (raw[offset] === "}") { offset++; return; }
		while (true) {
			whitespace();
			const key = string();
			if (keys.has(key)) errors.push({ file, key, message: "原始 JSON 存在重复键" });
			keys.add(key);
			whitespace();
			if (raw[offset++] !== ":") fail("对象缺少冒号");
			whitespace();
			const start = offset;
			value();
			if (root) {
				const parsed: unknown = JSON.parse(raw.slice(start, offset));
				if (!key.trim()) errors.push({ file, key, message: "键必须是非空字符串" });
				if (typeof parsed !== "string" || !parsed.trim()) errors.push({ file, key, message: "值必须是非空字符串" });
				else entries.set(key, parsed);
			}
			whitespace();
			if (raw[offset] === "}") { offset++; return; }
			if (raw[offset++] !== ",") fail("对象缺少逗号");
		}
	};
	try {
		whitespace();
		if (raw[offset] !== "{") fail("词典根节点必须是 JSON 对象");
		object(true); whitespace();
		if (offset !== raw.length) fail("JSON 末尾存在多余内容");
		if (entries.size === 0 && errors.length === 0) errors.push({ file, message: "词典不应为空对象" });
	} catch (error) {
		errors.push({ file, message: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}` });
		entries.clear();
	}
	return { entries, errors };
}

function protectedTokens(text: string): Map<string, number> {
	const tokens = new Map<string, number>();
	const add = (token: string) => tokens.set(token, (tokens.get(token) ?? 0) + 1);
	for (const match of text.matchAll(/\{(?:[a-zA-Z_]\w*|(?:key|keys|tap|action):[^{}\r\n]+)\}|\$\d+|\$[A-Z_][A-Z0-9_]*/g)) add(match[0]);
	for (const match of text.matchAll(/(?<!`)`([^`\r\n]+)`(?!`)/g)) add(`代码：${match[1]}`);
	for (const match of text.matchAll(/[a-z][a-z0-9+.-]*:\/\/[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%+-]*/gi)) {
		let url = match[0].replace(/[.,;!?]+$/, "");
		while (url.endsWith(")") && (url.match(/\)/g)?.length ?? 0) > (url.match(/\(/g)?.length ?? 0)) url = url.slice(0, -1);
		add(`链接：${url}`);
	}
	for (const match of text.matchAll(/(?<![\w/:.~-])\/[a-z][a-z0-9-]*|(?<![\w-])--[a-z][a-z0-9-]*/g)) add(`命令：${match[0]}`);
	const command = text.trim();
	if (/^omp(?:-dev)?\s+(?:(?:update|stats|--version|--help)|plugin\s+(?:install|uninstall|link|unlink|list|doctor)(?:\s+(?:<[^<>\r\n]+>|[^\s<>，。；！？]+))*)$/.test(command) || /^(?:bash|sh)\s+[^\s]+\.sh(?:\s+[^\s]+)*$/.test(command)) add(`命令行：${command}`);
	return tokens;
}

export function validateDictionaryEntry(key: string, value: string): string[] {
	const errors: string[] = [];
	const noise = getDictionaryNoiseReason(key) ?? getDictionaryNoiseReason(value);
	if (noise) errors.push(`包含${noise}`);
	if (!key.trim()) errors.push("键必须是非空字符串");
	if (!value.trim()) errors.push("值必须是非空字符串");
	if (key === value && untranslatedDescription.test(key)) errors.push("完整英文界面描述仍为恒等映射，疑似漏译");
	const sourceTokens = protectedTokens(key);
	const translatedTokens = protectedTokens(value);
	for (const token of new Set([...sourceTokens.keys(), ...translatedTokens.keys()])) {
		if (sourceTokens.get(token) !== translatedTokens.get(token)) errors.push(`保真标记数量不一致：${JSON.stringify(token)}`);
	}
	return errors;
}

export function readDictionaries(directory: string): DictionaryReport {
	const report: DictionaryReport = { files: 0, entries: new Map(), errors: [], warnings: [], identities: 0 };
	const origins = new Map<string, string>();
	const foldedKeys = new Map<string, string>();
	try {
		const files = fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isFile() && entry.name.endsWith(".json")).map(entry => entry.name).sort();
		if (!files.length) report.errors.push({ file: directory, message: "未找到任何 JSON 词典" });
		for (const file of files) {
			report.files++;
			let parsed: ParsedDictionary;
			try { parsed = parseDictionaryText(fs.readFileSync(path.join(directory, file), "utf8"), file); }
			catch (error) { report.errors.push({ file, message: `读取失败：${error instanceof Error ? error.message : String(error)}` }); continue; }
			report.errors.push(...parsed.errors);
			for (const [key, value] of parsed.entries) {
				for (const message of validateDictionaryEntry(key, value)) report.errors.push({ file, key, message });
				if (key === value) report.identities++;
				if (report.entries.has(key)) report.errors.push({ file, key, message: `${report.entries.get(key) === value ? "跨文件精确重复" : "跨文件翻译冲突"}，首次出现于 ${origins.get(key)}` });
				else { report.entries.set(key, value); origins.set(key, file); }
				const folded = key.toLowerCase();
				const previous = foldedKeys.get(folded);
				if (previous !== undefined && previous !== key) report.warnings.push({ file, key, message: `大小写近似键：${JSON.stringify(previous)}；按精确键分别保留` });
				else foldedKeys.set(folded, key);
			}
		}
	} catch (error) {
		report.errors.push({ file: directory, message: `词典目录不可读：${error instanceof Error ? error.message : String(error)}` });
	}
	return report;
}

export function formatDictionaryIssue(issue: DictionaryIssue): string {
	return `${issue.file}${issue.key === undefined ? "" : ` ${JSON.stringify(issue.key)}`}：${issue.message}`;
}

/** 恒等映射本身合法；仅完整英文描述的恒等值属于明确漏译。 */
export function hasTranslation(entries: ReadonlyMap<string, string>, text: string): boolean {
	const value = entries.get(text);
	if (!value?.trim()) return false;
	return validateDictionaryEntry(text, value).length === 0;
}
