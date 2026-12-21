import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { hasTranslation, parseDictionaryText, readDictionaries, validateDictionaryEntry } from "../scripts/dictionary-validation";
import { requireFiles, saveDynamicTemplates, sourceLiterals } from "../scripts/scan-support";

const temporaryDirectories: string[] = [];
function temporaryDirectory(): string {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "omp-i18n-词典-"));
	temporaryDirectories.push(directory);
	return directory;
}
afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("严格 JSON 词典解析", () => {
	test("字符串中的冒号与伪键不被当作重复成员", () => {
		const parsed = parseDictionaryText(JSON.stringify({ 'A: "label": value': '甲："label": 值', "Another key": "另一个键" }));
		expect(parsed.errors).toEqual([]);
		expect(parsed.entries.get('A: "label": value')).toBe('甲："label": 值');
	});

	test("原始重复键与转义后相同键都失败", () => {
		for (const text of ['{"Save":"保存","Save":"另存"}', '{"Save":"保存","\\u0053ave":"另存"}']) {
			expect(parseDictionaryText(text).errors.some(issue => issue.message.includes("重复键"))).toBe(true);
		}
	});

	test("空键空值及非字符串值不能通过", () => {
		for (const text of ['{" ":"内容"}', '{"Empty":"  "}', '{"Count":1}', '{"Label":null}', '{"Label":[]}', '{"Label":{}}', '{}']) {
			expect(parseDictionaryText(text).errors.length).toBeGreaterThan(0);
		}
	});

	test("数组根节点非法 JSON 和尾随内容都失败", () => {
		for (const text of ['[]', 'null', '{"Save":"保存",}', '{"Save":"保存"} false', '{"Save":"保存" // 注释\n}']) {
			const parsed = parseDictionaryText(text);
			expect(parsed.errors.length).toBeGreaterThan(0);
			expect(parsed.entries.size).toBe(0);
		}
	});
});

describe("保真与噪声门禁", () => {
	test("实际提示标记允许改变顺序和中文标点", () => {
		const source = "Press {key:ctrl+d} or {tap:left}; open {file} with $1. Read `omp stats` at https://example.com/help and use /hotkeys --help.";
		const translated = "在 https://example.com/help 阅读 `omp stats`；用 /hotkeys --help。通过 $1 打开 {file}；按 {tap:left} 或 {key:ctrl+d}。";
		expect(validateDictionaryEntry(source, translated)).toEqual([]);
	});

	test("占位符片段链接命令丢失或篡改都失败", () => {
		const cases = [
			["Press {key:ctrl+d}", "按下"], ["Press {tap:left}", "按 {tap:right}"],
			["Press {keys:ctrl+x,ctrl+c}", "按 {keys:ctrl+x,ctrl+v}"], ["Use {action:open}", "使用 {action:close}"],
			["Open {file}", "打开 {path}"], ["Found $1 items", "找到项目"],
			["Read `omp stats`", "阅读 `omp status`"],
			["Visit https://example.com/help", "访问 https://example.com/other"],
			["Run /hotkeys --help", "运行 /hotkey --help"],
			["omp plugin install <package>", "omp plugin add <package>"],
			["Open local://report", "打开 local://different"],
			["Use {file} and {file}", "使用 {file}"],
		];
		for (const [source, translated] of cases) expect(validateDictionaryEntry(source!, translated!).length).toBeGreaterThan(0);
	});

	test("以omp开头的真实说明不被误判为命令", () => {
		const root = path.resolve(import.meta.dir, "..", "dicts", "zh-CN");
		const sources: Array<[string, string[]]> = [
			["tips.json", ["omp can reconfigure and extend itself — ask any questions you have!"]],
			["v2-pickers-panels.json", [
				"omp connects once to see whether the server needs credentials.",
				"omp connects to the server as soon as it is saved.",
				"omp saves the server anyway; fix it later with /mcp.",
				"omp tries the new credentials before saving.",
			]],
		];
		for (const [file, keys] of sources) {
			const entries = new Map<string, string>(Object.entries(JSON.parse(fs.readFileSync(path.join(root, file), "utf8"))));
			for (const key of keys) {
				expect(validateDictionaryEntry(key, entries.get(key)!)).toEqual([]);
				expect(hasTranslation(entries, key)).toBe(true);
			}
		}
	});

	test("正文中的合法代码示意和import命令诊断不是源码噪声", () => {
		expect(validateDictionaryEntry("Use `x => x` as the callback", "使用 `x => x` 作为回调")).toEqual([]);
		expect(validateDictionaryEntry("import requires a SARIF file or Codex Security bundle directory", "import 需要提供 SARIF 文件或 Codex Security bundle 目录")).toEqual([]);
	});

	test("源码注释样式 token 与结构碎片不能进入词典", () => {
		for (const value of ["paints\n * with", "mono dim", "toolDiffAdded mono", "mono syntaxFunction", "accent num", "max={PREVIEW_TEXT_MAX} text={text} lang=", "spans={[{ s:", "\\x1b[38;2;0;0;0m", "<assistant>\\n</assistant>", 'import fs from "node:fs";', 'import "module";', 'import { value } from "module";']) {
			expect(validateDictionaryEntry(value, value).some(message => message.includes("包含"))).toBe(true);
		}
	});

	test("品牌命令单位恒等映射保留且大小写语义不冲突", () => {
		const directory = temporaryDirectory();
		fs.writeFileSync(path.join(directory, "a.json"), JSON.stringify({ OpenAI: "OpenAI", "Claude Code": "Claude Code", "1 GB": "1 GB", "100K tokens": "100K tokens", "/help": "/help", "omp stats": "omp stats", max: "最高", Max: "最大值" }));
		const report = readDictionaries(directory);
		expect(report.errors).toEqual([]);
		expect(report.identities).toBe(6);
		expect(report.entries.get("max")).toBe("最高");
		expect(report.entries.get("Max")).toBe("最大值");
		expect(report.warnings.length).toBe(1);
	});

	test("跨文件相同键的重复与冲突均失败", () => {
		const directory = temporaryDirectory();
		fs.writeFileSync(path.join(directory, "a.json"), '{"Save":"保存","Close":"关闭"}');
		fs.writeFileSync(path.join(directory, "b.json"), '{"Save":"保存","Close":"结束"}');
		const report = readDictionaries(directory);
		expect(report.errors.some(issue => issue.message.includes("精确重复"))).toBe(true);
		expect(report.errors.some(issue => issue.message.includes("翻译冲突"))).toBe(true);
	});

	test("覆盖率检查不能把空值非法占位符和完整英文漏译当作已翻译", () => {
		const entries = new Map([["Open a session", "Open a session"], ["Press {key:ctrl+d}", "按下"], ["Close", " "], ["OpenAI", "OpenAI"], ["1 MB", "1 MB"], ["Save", "保存"]]);
		expect(hasTranslation(entries, "Open a session")).toBe(false);
		expect(hasTranslation(entries, "Press {key:ctrl+d}")).toBe(false);
		expect(hasTranslation(entries, "Close")).toBe(false);
		expect(hasTranslation(entries, "OpenAI")).toBe(true);
		expect(hasTranslation(entries, "1 MB")).toBe(true);
		expect(hasTranslation(entries, "Save")).toBe(true);
	});
});

describe("扫描输入与产物", () => {
	test("源码扫描跳过注释且完整保留嵌套动态模板和 URL", () => {
		const source = '// label: "伪标签"\nconst a = { label: "Open models", url: "https://example.com/help" };\n/* title: "另一伪标签" */\nconst b = `Found ${items.map(x => `${x.name}`).join(", ")} models`;';
		const literals = [...sourceLiterals(source)];
		expect(literals.map(literal => literal.value).filter(value => value !== null)).toEqual(["Open models", "https://example.com/help"]);
		expect(literals.find(literal => literal.value === null)?.raw).toBe('Found ${items.map(x => `${x.name}`).join(", ")} models');
	});

	test("正则内引号不制造伪字面量也不遮蔽后续标签", () => {
		const source = 'const pattern = /["\']/g; const a = { label: "Open models" };';
		expect([...sourceLiterals(source)].map(literal => literal.value)).toEqual(["Open models"]);
	});

	test("超过六百条动态模板全部写入且内容不丢失", () => {
		const file = path.join(temporaryDirectory(), "templates.txt");
		const templates = Array.from({ length: 735 }, (_, index) => `文件${index}.ts: Found \${count${index}} models`);
		expect(saveDynamicTemplates(file, templates)).toBe(735);
		const saved = fs.readFileSync(file, "utf8").trimEnd().split("\n");
		expect(new Set(saved)).toEqual(new Set(templates));
	});

	test("扫描文件集合为空或必需文件缺失直接失败", () => {
		expect(() => requireFiles([], "测试输入")).toThrow("扫描输入为 0");
		expect(() => requireFiles([path.join(temporaryDirectory(), "不存在.ts")], "测试输入")).toThrow("必需扫描文件不存在");
	});

	test("快照兼容UTF-8 BOM但真正损坏时仍失败", () => {
		const directory = temporaryDirectory();
		const ca = path.join(directory, "packages", "coding-agent", "src");
		const out = path.join(directory, "output");
		for (const sub of ["slash-commands", "config", path.join("ui", "welcome")]) fs.mkdirSync(path.join(ca, sub), { recursive: true });
		fs.mkdirSync(path.join(directory, "packages", "tui", "src"), { recursive: true });
		fs.mkdirSync(out);
		fs.writeFileSync(path.join(ca, "slash-commands", "builtin-test.ts"), 'export const command = { description: "Open the local test panel" };');
		fs.writeFileSync(path.join(ca, "config", "settings-defs.ts"), 'export const TAB_GROUPS = { core: "Core settings"\n};');
		fs.writeFileSync(path.join(ca, "config", "all-settings.ts"), "export {};\n");
		fs.writeFileSync(path.join(ca, "ui", "welcome", "tips.txt"), "Press escape to leave the panel\n");
		const snapshot = path.join(out, "live-builtin-commands.json");
		fs.writeFileSync(snapshot, '\uFEFF' + JSON.stringify([{ description: "Open the snapshot test panel" }]));
		const script = path.resolve(import.meta.dir, "..", "scripts", "extract-strings.ts");
		const valid = Bun.spawnSync([process.execPath, script, directory, out]);
		expect(valid.exitCode, new TextDecoder().decode(valid.stderr)).toBe(0);
		expect(JSON.parse(fs.readFileSync(path.join(out, "slash-commands.json"), "utf8"))).toContain("Open the snapshot test panel");
		fs.writeFileSync(snapshot, '\uFEFF{损坏快照');
		const invalid = Bun.spawnSync([process.execPath, script, directory, out]);
		expect(invalid.exitCode).not.toBe(0);
		expect(new TextDecoder().decode(invalid.stderr)).toContain("无法读取命令快照");
	});

	test("上游目录存在但没有源码时扫描命令不能假绿", () => {
		const directory = temporaryDirectory();
		fs.mkdirSync(path.join(directory, "packages", "coding-agent", "src"), { recursive: true });
		fs.mkdirSync(path.join(directory, "packages", "tui", "src"), { recursive: true });
		const result = Bun.spawnSync([process.execPath, path.resolve(import.meta.dir, "..", "scripts", "deep-scan.ts"), directory], { env: { ...process.env, OMP_SRC_DIR: "" } });
		expect(result.exitCode).not.toBe(0);
		expect(new TextDecoder().decode(result.stderr)).toContain("扫描输入为 0");
	});

	test("词典门禁实际进程按合法与非法输入返回正确状态", () => {
		const directory = temporaryDirectory();
		const file = path.join(directory, "a.json");
		const script = path.resolve(import.meta.dir, "..", "scripts", "check-dictionaries.ts");
		fs.writeFileSync(file, '{"OpenAI":"OpenAI","1 GB":"1 GB"}');
		const valid = Bun.spawnSync([process.execPath, script, directory]);
		expect(valid.exitCode).toBe(0);
		fs.writeFileSync(file, '{"Save":""}');
		const invalid = Bun.spawnSync([process.execPath, script, directory]);
		expect(invalid.exitCode).not.toBe(0);
		expect(new TextDecoder().decode(invalid.stderr)).toContain("值必须是非空字符串");
	});

	test("五个扫描命令对缺失上游路径均非零退出", () => {
		const missing = path.join(temporaryDirectory(), "不存在的上游");
		for (const script of ["extract-strings.ts", "deep-scan.ts", "deep-scan-clean.ts", "audit-slash.ts", "audit-guides-and-models.ts"]) {
			const result = Bun.spawnSync([process.execPath, path.resolve(import.meta.dir, "..", "scripts", script), missing], { env: { ...process.env, OMP_SRC_DIR: "" } });
			expect(result.exitCode).not.toBe(0);
			expect(new TextDecoder().decode(result.stderr).length).toBeGreaterThan(0);
		}
	});
});
