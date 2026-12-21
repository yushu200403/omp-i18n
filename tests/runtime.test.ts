import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setPaintApi } from "../src/hook";
import { initializeRuntime, type PluginAPI, type RuntimePaths } from "../src/runtime";
import { clearUntranslated, getStats, isEnabled, setEnabled, setRecordUntranslated, translateGlobal } from "../src/translator";

let temporaryDir: string;
let paths: RuntimePaths;

beforeEach(() => {
	temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-i18n-runtime-"));
	paths = {
		configPath: path.join(temporaryDir, "i18n.json"),
		overridePath: path.join(temporaryDir, "override.json"),
		dictDir: path.join(temporaryDir, "dicts"),
		dumpPath: path.join(temporaryDir, "output", "untranslated.json"),
	};
	fs.mkdirSync(paths.dictDir);
	fs.writeFileSync(path.join(paths.dictDir, "ui.json"), JSON.stringify({ "Open settings menu": "打开设置面板" }));
	clearUntranslated();
	setEnabled(true);
	setRecordUntranslated(false);
	setPaintApi({
		definePainter() {},
		defineRolePainter() {},
		painterFor: () => undefined,
		roleOf: () => undefined,
		rolePainterRegistrations: () => new Map(),
	});
});

afterEach(() => {
	setRecordUntranslated(false);
	clearUntranslated();
	fs.rmSync(temporaryDir, { recursive: true, force: true });
});

function startRuntime() {
	const notices: Array<{ message: string; level: string }> = [];
	let handler!: Parameters<PluginAPI["registerCommand"]>[1]["handler"];
	let sessionStart!: Parameters<PluginAPI["on"]>[1];
	initializeRuntime({
		on(_event, callback) { sessionStart = callback; },
		registerCommand(_name, options) { handler = options.handler; },
	}, paths);
	const context = { ui: { notify(message: string, level = "info") { notices.push({ message, level }); } } };
	return {
		notices,
		command: (args: string) => handler(args, context),
		sessionStart: () => sessionStart({}, context),
	};
}

describe("运行期汉化控制", () => {
	test("开关持久化并保留配置中的其他字段", async () => {
		fs.writeFileSync(paths.configPath, JSON.stringify({ enabled: false, custom: { value: "保留" } }));
		const runtime = startRuntime();
		expect(isEnabled()).toBe(false);
		await runtime.command("on");
		expect(isEnabled()).toBe(true);
		expect(translateGlobal("Open settings menu")).toBe("打开设置面板");
		expect(JSON.parse(fs.readFileSync(paths.configPath, "utf8"))).toEqual({ enabled: true, custom: { value: "保留" } });
		await runtime.command("off");
		expect(translateGlobal("Open settings menu")).toBe("Open settings menu");
		expect(JSON.parse(fs.readFileSync(paths.configPath, "utf8")).enabled).toBe(false);
		expect(fs.readdirSync(temporaryDir).filter(name => name.startsWith(".omp-i18n-"))).toEqual([]);
	});

	test("配置无法写入时只改变当前会话并明确警告", async () => {
		fs.mkdirSync(paths.configPath);
		const runtime = startRuntime();
		await runtime.command("off");
		expect(isEnabled()).toBe(false);
		expect(fs.statSync(paths.configPath).isDirectory()).toBe(true);
		expect(runtime.notices.at(-1)).toEqual({ message: expect.stringContaining("仅当前会话生效"), level: "warning" });
	});

	test("损坏配置不会被开关操作覆盖", async () => {
		fs.writeFileSync(paths.configPath, "{损坏配置");
		const runtime = startRuntime();
		await runtime.command("off");
		expect(fs.readFileSync(paths.configPath, "utf8")).toBe("{损坏配置");
		expect(runtime.notices.at(-1)?.level).toBe("warning");
		runtime.sessionStart();
		expect(runtime.notices.at(-1)?.message).toContain("读取配置失败");
	});

	test("完整导出超过三百条及长文案，写入成功后清理缓存", async () => {
		const runtime = startRuntime();
		await runtime.command("record");
		for (let i = 0; i < 301; i++) translateGlobal(`qzx_runtime_missing_${i}`);
		const longDescription = "qzx_runtime_description " + "long ".repeat(80);
		translateGlobal(longDescription);
		await runtime.command("dump");
		const exported = JSON.parse(fs.readFileSync(paths.dumpPath, "utf8"));
		for (let i = 0; i < 301; i++) expect(exported[`qzx_runtime_missing_${i}`]).toBe(1);
		expect(exported[longDescription.trim()]).toBe(1);
		expect(getStats().untranslatedCount).toBe(0);
		expect(runtime.notices.at(-1)?.message).toContain("全部 302 条");
	});

	test("导出失败保留采集记录，修复目标后可以再次导出", async () => {
		const runtime = startRuntime();
		await runtime.command("record on");
		translateGlobal("qzx_export_retry_content");
		fs.mkdirSync(paths.dumpPath, { recursive: true });
		await runtime.command("dump");
		expect(getStats().untranslatedCount).toBe(1);
		expect(runtime.notices.at(-1)?.message).toContain("采集记录已保留");
		expect(runtime.notices.at(-1)?.level).toBe("warning");
		fs.rmdirSync(paths.dumpPath);
		await runtime.command("dump");
		expect(JSON.parse(fs.readFileSync(paths.dumpPath, "utf8"))).toEqual({ qzx_export_retry_content: 1 });
		expect(getStats().untranslatedCount).toBe(0);
	});

	test("没有新记录时不会覆盖已有导出文件", async () => {
		const runtime = startRuntime();
		fs.mkdirSync(path.dirname(paths.dumpPath));
		fs.writeFileSync(paths.dumpPath, JSON.stringify({ qzx_previous: 3 }));
		await runtime.command("dump");
		expect(JSON.parse(fs.readFileSync(paths.dumpPath, "utf8"))).toEqual({ qzx_previous: 3 });
	});

	test("达到采集上限后导出仍报告未收录数量", async () => {
		const runtime = startRuntime();
		await runtime.command("record");
		for (let i = 0; i < 5001; i++) translateGlobal(`qzx_capacity_${i}`);
		await runtime.command("dump");
		expect(runtime.notices.at(-1)?.level).toBe("warning");
		expect(runtime.notices.at(-1)?.message).toContain("另有 1 次新文案未收录");
		expect(getStats().untranslatedDropped).toBe(0);
	});

	test("重载失败保留旧翻译并报告失败而非成功", async () => {
		const runtime = startRuntime();
		fs.writeFileSync(path.join(paths.dictDir, "ui.json"), "{无效");
		await runtime.command("reload");
		expect(translateGlobal("Open settings menu")).toBe("打开设置面板");
		expect(runtime.notices.at(-1)?.message).toContain("已保留原词典");
		expect(runtime.notices.at(-1)?.level).toBe("warning");
		await runtime.command("status");
		expect(runtime.notices.at(-1)?.level).toBe("warning");
	});

	test("错误的采集参数不会改变采集状态", async () => {
		const runtime = startRuntime();
		await runtime.command("record unknown");
		translateGlobal("qzx_must_not_record");
		expect(getStats().untranslatedCount).toBe(0);
		expect(runtime.notices.at(-1)?.level).toBe("warning");
	});
});
