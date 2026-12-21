import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	clearUntranslated, getStats, getTopUntranslated, isEnabled, loadDictionaries,
	postProcessAssistantMetaRow, postProcessChromeRow, postProcessMcpCanvasRow,
	postProcessToolRow, setEnabled, setRecordUntranslated, setWidthApi,
	translateContextText, translateErrorText, translateGlobal, translateTipValue,
	translateTspText, translateWorkingMessage,
} from "../src/translator";

const ansi = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const plain = (value: string) => value.replace(ansi, "");
const width = (value: string) => Bun.stringWidth(value);
let directory: string;
const save = (name: string, value: unknown) => fs.writeFileSync(path.join(directory, name), JSON.stringify(value));

beforeEach(() => {
	directory = fs.mkdtempSync(path.join(os.tmpdir(), "omp-i18n-翻译-"));
	save("base.json", { Settings: "设置", Models: "模型", Ready: "就绪", "Open settings": "打开设置" });
	setEnabled(true);
	setRecordUntranslated(false);
	clearUntranslated();
	setWidthApi({ spaces: count => " ".repeat(count), visibleWidth: width });
	loadDictionaries(directory, null);
});
afterEach(() => {
	setEnabled(true);
	setRecordUntranslated(false);
	clearUntranslated();
	fs.rmSync(directory, { recursive: true, force: true });
});

describe("翻译来源与结构保护", () => {
	test("混排后处理保留明确UI和元数据的原有覆盖", () => {
		expect(postProcessChromeRow("Settings", 80, "omp.model-hub")).toBe("设置");
		expect(postProcessAssistantMetaRow("Cancelled")).toBe("已取消");
		expect(postProcessAssistantMetaRow("Copy error")).toBe("复制错误");
		expect(postProcessAssistantMetaRow("Error: HTTP 500")).toContain("错误：");
		expect(postProcessToolRow("Error: HTTP 500", 100)).toContain("错误：");
		expect(postProcessMcpCanvasRow("Host: example.test", 100)).toBe("主机：example.test");
		expect(postProcessMcpCanvasRow("Status: Connected", 100)).toBe("状态：已连接");
	});

	test("无壳层标记的代码路径与命令保持原样", () => {
		const examples = [
			'const Status = "Ready"; // Error: 500',
			'{"constructor":"Settings","files":3,"lines":12}',
			"diff --git a/Settings b/Settings",
			"/tmp/Settings/line500", "C:\\Status\\Ready.txt", "echo '3 files'",
		];
		for (const text of examples) {
			expect(postProcessToolRow(text)).toBe(text);
			expect(postProcessAssistantMetaRow(text)).toBe(text);
		}
	});

	test("明确壳层标签和完整快捷键引导仍可翻译", () => {
		expect(postProcessChromeRow("Settings", 80, "omp.welcome")).toBe("设置");
		expect(postProcessChromeRow("↑↓ models · Esc close", 80, "omp.welcome")).toBe("↑↓ 模型 · Esc 关闭");
		expect(postProcessAssistantMetaRow("Cancelled")).toBe("已取消");
		expect(postProcessAssistantMetaRow("Error: HTTP 500")).toContain("错误：");
		expect(postProcessAssistantMetaRow("↻ Recovered after 2 retries")).toBe("↻ 重试 2 次后已恢复");
	});

	test("前置翻译的类别退出混排替换而未迁移类别继续汉化", () => {
		const request = "request silent waiting";
		const usage = "12 tok this turn · reads writes";
		expect(postProcessAssistantMetaRow(request)).toBe("请求 静默 等待中");
		expect(postProcessAssistantMetaRow(usage)).toBe("12 Token 本轮 · 读取 写入");
		const structured = { structuredRequest: true, structuredUsage: true };
		expect(postProcessAssistantMetaRow(request, structured)).toBe(request);
		expect(postProcessAssistantMetaRow(usage, structured)).toBe(usage);
		expect(postProcessAssistantMetaRow("Cancelled", structured)).toBe("已取消");
		expect(postProcessAssistantMetaRow("✻ Thinking", structured)).toBe("✻ 思考中");
	});

	test("工具边框只翻译标题槽并保留动态参数", () => {
		const row = "╭─ Read: /tmp/constructor ──────╮";
		const result = postProcessToolRow(row, 100);
		expect(result).toContain("/tmp/constructor");
		expect(result).not.toContain("Read:");
		expect(width(result)).toBe(width(row));
		const concise = "21:59:20 ✓ bash Checking 3 files and 12 lines";
		const translated = postProcessToolRow(concise, 100);
		expect(translated).toContain("Checking 3 files and 12 lines");
		expect(translated).not.toContain("✓ bash ");
	});

	test("完整MCP句式翻译且不替换动态服务器名称", () => {
		expect(postProcessMcpCanvasRow('Connected to "Settings"', 100)).toBe('已连接至 "Settings"');
		expect(postProcessMcpCanvasRow('Connecting to "constructor"...', 100)).toBe('正在连接 "constructor"…');
		expect(postProcessMcpCanvasRow('Testing connection to "Settings"...', 100)).toBe('正在测试 "Settings" 连接…');
	});

	test("ANSI和OSC超链接保持有效且中文边框宽度不漂移", () => {
		const row = "│ \x1b[1mSettings\x1b[0m                │";
		const result = postProcessChromeRow(row, 80, "omp.welcome");
		expect(plain(result)).toContain("设置");
		expect(result).toContain("\x1b[1m");
		expect(result).toContain("\x1b[0m");
		expect(width(result)).toBe(width(row));
		const link = "\x1b]8;;https://example.test/Settings\x1b\\Settings\x1b]8;;\x1b\\";
		const linked = postProcessChromeRow(link, 80, "omp.welcome");
		expect(plain(linked)).toBe("设置");
		expect(linked).toContain("\x1b]8;;https://example.test/Settings\x1b\\");
		expect(linked).toContain("\x1b]8;;\x1b\\");
	});

	test("无宿主截断器时保留中文并限制边框及无边框行宽", () => {
		save("base.json", { Tag: "非常长的标签" });
		loadDictionaries(directory, null);
		const result = postProcessChromeRow("│ Tag│", 6, "omp.welcome");
		expect(result).toBe("│ 非…│");
		expect(width(result)).toBe(6);
		expect(postProcessChromeRow("Tag", 4, "omp.welcome")).toBe("非…");
		expect(postProcessChromeRow("Tag", 1, "omp.welcome")).toBe("…");
		expect(postProcessChromeRow("Tag", 0, "omp.welcome")).toBe("");
	});

	test("右栏页签溢出不撤销左栏全部模型的中文且各栏边界不移动", () => {
		const left = " All models    ";
		const right = " \x1b[2mKind:\x1b[0m \x1b[1mall\x1b[0m \x1b[2mtts\x1b[0m \x1b[2mstt\x1b[0m ";
		const row = `│${left}│${right}│`;
		const result = postProcessChromeRow(row, width(row), "omp.model-hub");
		expect(plain(result)).toContain("全部模型");
		expect(plain(result)).toContain("类型：");
		expect(plain(result)).not.toContain("All models");
		expect(plain(result)).toContain("…");
		expect(plain(result).split("│").map(width)).toEqual(plain(row).split("│").map(width));
	});

	test("局部截断保留ANSI样式和OSC链接关闭序列", () => {
		save("base.json", { Settings: "非常长的设置标签" });
		loadDictionaries(directory, null);
		const open = "\x1b]8;;https://example.test/Settings\x1b\\";
		const close = "\x1b]8;;\x1b\\";
		const row = `│ ${open}\x1b[1mSettings\x1b[22m${close} │`;
		const result = postProcessChromeRow(row, width(row), "omp.welcome");
		expect(plain(result)).toContain("非常");
		expect(plain(result)).not.toContain("Settings");
		expect(result).toContain(open);
		expect(result).toContain(close);
		expect(result).toContain("\x1b[22m");
		expect(width(result)).toBe(width(row));
	});

	test("超宽标题与含组合表情的单元格保留中文且不拆分字素", () => {
		save("base.json", { Icon: "👩‍💻界面选择" });
		loadDictionaries(directory, null);
		const title = "╭─ \x1b[2mKind:\x1b[0m \x1b[1mtts\x1b[0m ─╮";
		const titleResult = postProcessChromeRow(title, width(title), "omp.model-hub");
		expect(titleResult).toContain("类型：");
		expect(titleResult).toContain("语");
		expect(titleResult).not.toContain("Kind:");
		expect(titleResult).toEndWith("╮");
		expect(width(titleResult)).toBe(width(title));
		const cell = "│ Icon  │";
		const cellResult = postProcessChromeRow(cell, width(cell), "omp.welcome");
		expect(cellResult).toContain("👩‍💻界");
		expect(cellResult).not.toContain("面");
		expect(width(cellResult)).toBe(width(cell));
	});
});

describe("错误解释与自有属性查表", () => {
	test("HTTP诊断必须有协议状态上下文或已知错误短语", () => {
		for (const text of ["500 tokens", "line500", "line 500", "port 503", "localhost:429", "/tmp/401/file", "processed 403 records", "529 tokens"]) expect(translateErrorText(text)).toBe(text);
		for (const text of ["HTTP 500", "HTTP/1.1 503", "HTTP error 502", "API error: 429", "Request failed 500", "Upstream error 503", "code=401", "status code: 429", "status=502", "Internal Server Error", "Unauthorized"]) expect(translateErrorText(text)).not.toBe(text);
	});

	test("原型成员名称不作为词典或状态映射命中", () => {
		for (const text of ["constructor", "toString", "__proto__"]) {
			expect(translateGlobal(text, true)).toBe(text);
			expect(translateContextText(text)).toBe(text);
			expect(postProcessChromeRow(text, 80, "omp.context")).toBe(text);
			expect(translateWorkingMessage(text)).toBe(text);
			expect(translateGlobal("Current: " + text)).toBe("当前：" + text);
		}
		fs.writeFileSync(path.join(directory, "base.json"), '{"__proto__":"原型标签","constructor":"构造标签","toString":"字符串标签"}');
		loadDictionaries(directory, null);
		expect(translateGlobal("__proto__")).toBe("原型标签");
		expect(translateGlobal("constructor")).toBe("构造标签");
		expect(translateGlobal("toString")).toBe("字符串标签");
	});

	test("大小写回退冲突保留原文但精确键优先", () => {
		save("base.json", { Name: "名称", NAME: "姓名", Other: "其他", OTHER: "其他", On: "在线", ON: "开关开启" });
		loadDictionaries(directory, null);
		expect(translateGlobal("Name", true)).toBe("名称");
		expect(translateGlobal("NAME", true)).toBe("姓名");
		expect(translateGlobal("name", true)).toBe("name");
		expect(translateGlobal("other", true)).toBe("其他");
		expect(translateGlobal("on", true)).toBe("on");
	});
});

describe("词典事务与提示结构", () => {
	test("真实词典保留协作身份语义及工具状态提示覆盖", () => {
		const loaded = loadDictionaries(path.resolve(import.meta.dir, "../dicts/zh-CN"), null);
		expect(loaded.errors).toEqual([]);
		expect(translateGlobal("Leave collab: guest")).toBe("退出当前协作。当前身份：访客");
		expect(translateGlobal("Leave collab: hosting")).toBe("退出当前协作。当前身份：主持人");
		expect(postProcessToolRow("╭─ Read: /tmp/example ──────╮", 100)).not.toContain("Read:");
		expect(translateWorkingMessage("Compacting context in the background")).toBe("正在后台压缩上下文");
		expect(translateTipValue("You can /btw to ask a side question")).toBe("可以用 /btw 发起旁路提问");
		expect(translateGlobal("After yield")).toBe("本轮完成后发送");
		expect(translateGlobal("Steering")).toBe("立刻引导");
		expect(postProcessChromeRow("After yield · 2", 80, "omp.queue")).toBe("本轮完成后发送 · 2");
		expect(postProcessChromeRow("Steering · 1", 80, "omp.queue")).toBe("立刻引导 · 1");
		const compactedRow = "─── ⟳ remote-compacted · 188K→163K · ctrl+o to expand ───";
		const compactedOut = postProcessChromeRow(compactedRow, 80, "omp.compaction");
		expect(compactedOut).toContain("远程压缩");
		expect(compactedOut).toContain("展开");
		expect(width(compactedOut)).toBe(width(compactedRow));
		const plainCompacted = "─── compacted · ctrl+o ───";
		const plainCompactedOut = postProcessChromeRow(plainCompacted, 80);
		expect(plainCompactedOut).toContain("已压缩");
		expect(width(plainCompactedOut)).toBe(width(plainCompacted));
		expect(postProcessChromeRow("─── Compacted from 120,000 to 45,000 tokens ───", 80, "omp.divider")).toContain("已压缩：120,000 → 45,000 Token");
		expect(translateGlobal("Snapcompacted")).toBe("快照压缩");
		const snapRow = "─── Snapcompacted · ctrl+o ───";
		const snapOut = postProcessChromeRow(snapRow, 80);
		expect(snapOut).toContain("快照压缩");
		expect(snapOut).not.toContain("Snapcompacted");
		expect(width(snapOut)).toBe(width(snapRow));
		expect(postProcessChromeRow("─ snapcompacted · 120K→45K ─", 80, "omp.compaction")).toContain("快照压缩");
		const singleDash = "─ snapcompacted · 120K→45K ─";
		expect(width(postProcessChromeRow(singleDash, 80, "omp.compaction"))).toBe(width(singleDash));
		// 右侧滚动条字符固定在原列位（覆盖提问工具/弹窗/工具行/无边框补齐行/左边框行/溢出截断）
		for (const bar of ["┃", "║", "█", "▓", "▒", "░", "▐", "▌", "▏", "▕", "╿"]) {
			const askFooter = `  ↑↓ select · Enter confirm · Esc cancel        ${bar}`;
			const askOut = postProcessChromeRow(askFooter, width(askFooter), "omp.ask");
			expect(askOut).toContain("选择");
			expect(askOut.endsWith(bar)).toBe(true);
			expect(width(askOut)).toBe(width(askFooter));
			const leftBorder = `│ Press Enter to select                  ${bar}`;
			const leftOut = postProcessChromeRow(leftBorder, width(leftBorder), "omp.ask");
			expect(leftOut.endsWith(bar)).toBe(true);
			expect(width(leftOut)).toBe(width(leftBorder));
		}
		const borderlessPadded = "  ↑↓ select · Enter confirm · Esc cancel          ";
		expect(width(postProcessChromeRow(borderlessPadded, width(borderlessPadded), "omp.ask"))).toBe(width(borderlessPadded));
		const askOverflow = "  Ask: Which option?     ┃";
		const askOverflowOut = postProcessToolRow(askOverflow, width(askOverflow));
		expect(askOverflowOut).toContain("询问用户");
		expect(askOverflowOut.endsWith("┃")).toBe(true);
		expect(width(askOverflowOut)).toBe(width(askOverflow));
		const grepOverflow = "  Grep: foo bar         ┃";
		const grepOverflowOut = postProcessToolRow(grepOverflow, width(grepOverflow));
		expect(grepOverflowOut.endsWith("┃")).toBe(true);
		expect(width(grepOverflowOut)).toBe(width(grepOverflow));
		const dividerBar = "─── compacted · ctrl+o ───┃";
		const dividerBarOut = postProcessChromeRow(dividerBar, width(dividerBar), "omp.compaction");
		expect(dividerBarOut).toContain("已压缩");
		expect(dividerBarOut.endsWith("┃")).toBe(true);
		expect(width(dividerBarOut)).toBe(width(dividerBar));
		const metaBar = "◷ 12 tok this turn · 3 reads · 2 writes   ┃";
		const metaBarOut = postProcessAssistantMetaRow(metaBar, undefined, width(metaBar));
		expect(metaBarOut.endsWith("┃")).toBe(true);
		expect(width(metaBarOut)).toBe(width(metaBar));
		const colonSgr = "│ \x1b[4:3mSettings\x1b[0m          │";
		const colonOut = postProcessChromeRow(colonSgr, width(colonSgr), "omp.welcome");
		expect(plain(colonOut)).toContain("设置");
		expect(width(colonOut)).toBe(width(colonSgr));
		const clipLeak = "│ Long\x1b[41m\x1b]8;;https://secret.test\x1b\\Y\x1b]8;;\x1b\\ │";
		save("base.json", { Long: "非常长的中文标签", Settings: "设置" });
		loadDictionaries(directory, null);
		const clipOut = postProcessChromeRow(clipLeak, width(clipLeak), "omp.welcome");
		expect(clipOut).not.toContain("\x1b[41m");
		expect(clipOut).not.toContain("https://secret.test");
		expect(width(clipOut)).toBe(width(clipLeak));
	});

	test("覆盖词典缺失动态键位占位符时保留旧状态", () => {
		const override = path.join(directory, "override.data");
		fs.writeFileSync(override, JSON.stringify({ "Press {key:open}": "点这里" }));
		const loaded = loadDictionaries(directory, override);
		expect(loaded.retained).toBe(true);
		expect(loaded.errors.some(error => error.includes("占位符"))).toBe(true);
		expect(translateGlobal("Settings")).toBe("设置");
	});

	test("提示链接中的括号查询参数和原始样式不丢失", () => {
		const href = "https://example.test/docs(a)?q=(b)";
		save("tips.json", { ["Read [help](" + href + ")."]: "阅读[帮助](" + href + ")。" });
		loadDictionaries(directory, null);
		const input = [{ t: "Read ", s: "dim" }, { t: "help", href, s: "link bold" }, { t: ".", s: "dim" }];
		const result = translateTipValue(input) as typeof input;
		expect(result.map(span => span.t).join("")).toBe("阅读帮助。");
		expect(result.find(span => span.href)).toEqual({ ...input[1], t: "帮助" });
	});
	test("目录读取失败和畸形JSON保留旧词典并报告错误", () => {
		const result = loadDictionaries(path.join(directory, "不存在"), null);
		expect(result.retained).toBe(true);
		expect(result.errors.length).toBeGreaterThan(0);
		expect(translateGlobal("Settings")).toBe("设置");
		fs.writeFileSync(path.join(directory, "broken.json"), "{");
		const broken = loadDictionaries(directory, null);
		expect(broken.retained).toBe(true);
		expect(getStats().loadErrors).toEqual(broken.errors);
		expect(translateGlobal("Settings")).toBe("设置");
	});

	test("不合法覆盖不提交部分词典并可在修复后重载", () => {
		const override = path.join(directory, "override.data");
		fs.writeFileSync(override, '{"Settings":"新设置","Ready":false}');
		const failed = loadDictionaries(directory, override);
		expect(failed.retained).toBe(true);
		expect(failed.errors.length).toBeGreaterThan(0);
		expect(translateGlobal("Settings")).toBe("设置");
		fs.writeFileSync(override, '{"Settings":"新设置"}');
		const loaded = loadDictionaries(directory, override);
		expect(loaded.errors).toEqual([]);
		expect(loaded.retained).toBe(false);
		expect(translateGlobal("Settings")).toBe("新设置");
	});

	test("冷启动时用户覆盖损坏不丢弃内置词典", () => {
		const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-i18n-cold-"));
		try {
			const base = path.join(emptyDir, "base.json");
			const override = path.join(emptyDir, "override.data");
			fs.writeFileSync(base, '{"Settings":"设置"}');
			fs.writeFileSync(override, "{损坏");
			const script = `
				import { loadDictionaries, translateGlobal } from ${JSON.stringify(path.resolve(import.meta.dir, "../src/translator.ts"))};
				const res = loadDictionaries(${JSON.stringify(emptyDir)}, ${JSON.stringify(override)});
				console.log(JSON.stringify({ retained: res.retained, errors: res.errors.length, settings: translateGlobal("Settings") }));
			`;
			const result = Bun.spawnSync([process.execPath, "-e", script]);
			expect(result.exitCode).toBe(0);
			const parsed = JSON.parse(new TextDecoder().decode(result.stdout).trim());
			expect(parsed.errors).toBeGreaterThan(0);
			expect(parsed.settings).toBe("设置");
		} finally {
			fs.rmSync(emptyDir, { recursive: true, force: true });
		}
	});

	test("最终Tip覆盖同时重建去标记键及动态占位符模板", () => {
		save("tips.json", { "[NO-TERN] Press {key:open} for [help](https://example.test). [NEW]": "按 {key:open} 查看[帮助](https://example.test)。" });
		const override = path.join(directory, "override.data");
		fs.writeFileSync(override, JSON.stringify({ "[NO-TERN] Press {key:open} for [help](https://example.test). [NEW]": "使用 {key:open} 打开[指南](https://example.test)。" }));
		loadDictionaries(directory, override);
		expect(translateTipValue("Press Ctrl+X for [help](https://example.test).")).toBe("使用 Ctrl+X 打开[指南](https://example.test)。");
		expect(translateTipValue("Press {key:open} for [help](https://example.test).")).toBe("使用 {key:open} 打开[指南](https://example.test)。");
	});

	test("Tip重建保留键位样式链接href以及自定义跨度属性", () => {
		save("tips.json", { "Press {key:open} for [help](https://example.test).": "按 {key:open} 查看[帮助](https://example.test)。" });
		loadDictionaries(directory, null);
		const input = [{ t: "Press ", s: "muted" }, { t: "Ctrl+X", s: "mono bold", custom: 7 }, { t: " for ", s: "muted" }, { t: "help", s: "link underline", href: "https://example.test", custom: 8 }, { t: ".", s: "muted" }];
		const result = translateTipValue(input) as typeof input;
		expect(result.map(span => span.t).join("")).toBe("按 Ctrl+X 查看帮助。");
		expect(result.find(span => span.t === "Ctrl+X")).toEqual(input[1]);
		expect(result.find(span => span.href)).toEqual({ ...input[3], t: "帮助" });
		expect(result[0]?.s).toBe("muted");
	});

	test("普通跨度同时保护code与mono样式", () => {
		const input = [{ t: "Settings", s: "code bold" }, { t: "Models", s: "mono" }, { t: "Ready", s: "bold", href: "https://example.test/Ready" }];
		expect(translateTspText(input)).toEqual([input[0], input[1], { ...input[2], t: "就绪" }]);
	});

	test("开关控制全部入口且重载不改变开关状态", () => {
		setEnabled(false);
		loadDictionaries(directory, null);
		expect(isEnabled()).toBe(false);
		expect(translateGlobal("Settings")).toBe("Settings");
		expect(translateTipValue("Settings")).toBe("Settings");
		expect(postProcessChromeRow("Settings", 80, "omp.welcome")).toBe("Settings");
		setEnabled(true);
		expect(translateGlobal("Settings")).toBe("设置");
	});
});

describe("漏译采集有界且完整", () => {
	test("默认导出全部301条并支持显式TopN", () => {
		setRecordUntranslated(true);
		for (let i = 0; i < 301; i++) translateGlobal("Missing unique entry " + i);
		expect(getTopUntranslated().length).toBe(301);
		expect(getTopUntranslated(10).length).toBe(10);
	});

	test("长文本和混合中文的真实漏译不被静默过滤", () => {
		setRecordUntranslated(true);
		const long = "Untranslated explanation ".repeat(20);
		translateGlobal(long);
		translateGlobal("中文标题 with untranslated explanation");
		translateGlobal("中文 UI");
		expect(getTopUntranslated()).toContainEqual([long.trim(), 1]);
		expect(getTopUntranslated()).toContainEqual(["中文标题 with untranslated explanation", 1]);
		expect(getTopUntranslated()).toContainEqual(["中文 UI", 1]);
	});

	test("5000条上限仍更新已有频次并报告丢弃数量", () => {
		setRecordUntranslated(true);
		for (let i = 0; i < 5002; i++) translateGlobal("Missing unique entry " + i);
		translateGlobal("Missing unique entry 0");
		expect(getStats().untranslatedCount).toBe(5000);
		expect(getStats().untranslatedDropped).toBe(2);
		expect(getTopUntranslated(1)).toEqual([["Missing unique entry 0", 2]]);
		clearUntranslated();
		expect(getTopUntranslated()).toEqual([]);
		expect(getStats().untranslatedDropped).toBe(0);
	});
});
