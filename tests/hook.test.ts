import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	getHookStats, installPainterHooks, setPaintApi,
	type BlockLike, type PaintApi, type PaintContextLike, type PainterFn, type UiNodeLike,
} from "../src/hook";
import { loadDictionaries, setEnabled } from "../src/translator";

let dictionaryDir: string;
beforeAll(() => {
	dictionaryDir = mkdtempSync(join(tmpdir(), "omp-hook-"));
	writeFileSync(join(dictionaryDir, "界面.json"), JSON.stringify({
		Save: "保存", Cancel: "取消", Settings: "设置", Appearance: "外观", Theme: "主题",
		"Type a message": "输入消息", "Copy current line": "复制当前行", dark: "深色",
		Thinking: "思考中", "Working…": "处理中…", "No items": "没有项目",
		"All models": "全部模型", Roles: "角色", Recent: "最近使用",
	}));
});
beforeEach(() => {
	loadDictionaries(dictionaryDir, null);
	setEnabled(true);
});
afterAll(() => {
	setEnabled(true);
	rmSync(dictionaryDir, { recursive: true, force: true });
});

function ui(kind: string, props: Record<string, unknown> = {}, children: readonly UiNodeLike[] = []): UiNodeLike {
	return { kind, props: () => props, children: () => children };
}

/** 保留宿主的 kind、精确角色与前缀角色选择顺序，不运行真实终端。 */
class PaintRegistry implements PaintApi {
	readonly kinds = new Map<string, PainterFn>();
	readonly roles = new Map<string, PainterFn>();
	readonly registrations = new Map<string, number>();
	scans = 0;
	roleWrites = 0;
	failRoleWrites = false;
	definePainter(kind: string, painter: PainterFn): void {
		this.kinds.set(kind, painter);
	}
	defineRolePainter(kind: string, role: string, painter: PainterFn, options?: { prefix?: boolean }): void {
		this.roleWrites++;
		if (this.failRoleWrites) throw new Error("角色注册失败");
		const key = `${kind}|${role}${options?.prefix ? ".*" : ""}`;
		this.roles.set(key, painter);
		this.registrations.set(key, (this.registrations.get(key) ?? 0) + 1);
	}
	painterFor(node: UiNodeLike): PainterFn | undefined {
		const role = this.roleOf(node);
		if (role) {
			const exact = this.roles.get(`${node.kind}|${role}`);
			if (exact) return exact;
			for (const [key, painter] of this.roles) {
				const prefix = `${node.kind}|`;
				if (key.startsWith(prefix) && key.endsWith(".*") && role.startsWith(`${key.slice(prefix.length, -2)}.`)) return painter;
			}
		}
		return this.kinds.get(node.kind);
	}
	roleOf(node: UiNodeLike): string | undefined {
		const props = node.props();
		if (!props || typeof props !== "object" || !("role" in props)) return undefined;
		return typeof props.role === "string" ? props.role : undefined;
	}
	rolePainterRegistrations(): ReadonlyMap<string, number> {
		this.scans++;
		return this.registrations;
	}
	paint(node: UiNodeLike, cx: PaintContextLike): BlockLike {
		const painter = this.painterFor(node);
		if (!painter) throw new Error(`没有绘制器：${node.kind}`);
		return painter(node, cx);
	}
}

const displayPainter: PainterFn = node => {
	const props = node.props() as Record<string, unknown>;
	return { rows: [String(props.text ?? props.title ?? props.label ?? props.placeholder ?? "")] };
};
const containerPainter: PainterFn = (node, cx) => {
	const rows: string[] = [];
	for (const child of node.children()) rows.push(...(cx.paint as (node: UiNodeLike) => BlockLike)(child).rows);
	return { rows };
};

class NativeContext implements PaintContextLike {
	[key: string]: unknown;
	#value = "原生私有状态";
	width = 80;
	focusedNode: UiNodeLike | undefined;
	hoveredNode: UiNodeLike | undefined;
	constructor(readonly registry: PaintRegistry) {}
	paint(node: UiNodeLike): BlockLike {
		return this.registry.paint(node, this);
	}
	focused(node: UiNodeLike): boolean {
		return node === this.focusedNode;
	}
	hovered(node: UiNodeLike): boolean {
		return node === this.hoveredNode;
	}
	privateValue(): string {
		return this.#value;
	}
}

function harness(): { registry: PaintRegistry; cx: NativeContext } {
	const registry = new PaintRegistry();
	for (const kind of ["text", "button", "editor", "input", "item", "card", "canvas", "shimmer"]) registry.definePainter(kind, displayPainter);
	for (const kind of ["col", "row", "code", "diff", "json", "md", "tool", "agent"]) registry.definePainter(kind, containerPainter);
	setPaintApi(registry);
	return { registry, cx: new NativeContext(registry) };
}

interface SettingsProps {
	title: string;
	sections: { label: string; rows: { id: string; label: string; control: unknown }[] }[];
	term: { values: Record<string, string> };
}

interface AutocompleteProps {
	label: string;
	value: string;
	description: string;
}

describe("原有汉化覆盖与结构值", () => {
	test("原生动作标签在排版前翻译而不修改原节点", () => {
		const { cx } = harness();
		const props = { text: "Save", value: "Save", path: "Save" };
		const node = ui("button", props);
		installPainterHooks();
		expect(cx.paint(node).rows).toEqual(["保存"]);
		expect(node.props()).toBe(props);
		expect(props).toEqual({ text: "Save", value: "Save", path: "Save" });
	});

	test("普通选项标签可译而选项身份原值及受保护正文不变", () => {
		const { registry, cx } = harness();
		registry.definePainter("item", node => {
			const props = node.props() as { label: string; value: string; id: string };
			return { rows: [`${props.label}|${props.value}|${props.id}`] };
		});
		const props = { label: "Save", value: "Save", id: "Save" };
		const item = ui("item", props);
		installPainterHooks();
		expect(cx.paint(item).rows).toEqual(["保存|Save|Save"]);
		expect(cx.paint(ui("code", {}, [item])).rows).toEqual(["Save|Save|Save"]);
		expect(item.props()).toBe(props);
		expect(props.label).toBe("Save");
	});

	test("模型侧栏在截断前汉化并随选中状态和语言开关实时读取", () => {
		const { registry, cx } = harness();
		const entries = [
			{ id: "all", kind: "all", label: "All models" },
			{ id: "roles", kind: "roles", label: "Roles" },
			{ id: "recent", kind: "recent", label: "Recent" },
			{ id: "Save", kind: "provider", label: "Save", providerId: "Save" },
		];
		class ModelHub {
			#selected = 0;
			get entries() { return entries; }
			activeEntry() { return entries[this.#selected]!; }
			select(index: number) { this.#selected = index; }
		}
		const hub = new ModelHub();
		registry.defineRolePainter("picker", "omp.model-hub", node => {
			// 节点由本测试夹具构造，term.hub 始终是其模型实例。
			const props = node.props() as { term: { hub: ModelHub } };
			const shown = props.term.hub;
			const selected = shown.activeEntry().id;
			return { rows: shown.entries.map(entry => `${entry.id === selected ? ">" : " "}${entry.label.slice(0, 4)}|${entry.id}`) };
		});
		const props = { role: "omp.model-hub", term: { hub } };
		const node = ui("picker", props);
		installPainterHooks();
		expect(cx.paint(node).rows).toEqual([">全部模型|all", " 角色|roles", " 最近使用|recent", " Save|Save"]);
		hub.select(1);
		expect(cx.paint(node).rows).toEqual([" 全部模型|all", ">角色|roles", " 最近使用|recent", " Save|Save"]);
		hub.select(0);
		expect(cx.paint(node).rows[0]).toBe(">全部模型|all");
		setEnabled(false);
		expect(cx.paint(node).rows[0]).toBe(">All |all");
		setEnabled(true);
		expect(cx.paint(node).rows[0]).toBe(">全部模型|all");
		expect(node.props()).toBe(props);
		expect(hub.entries).toBe(entries);
		expect(hub.activeEntry()).toBe(entries[0]!);
		expect(entries.map(entry => entry.label)).toEqual(["All models", "Roles", "Recent", "Save"]);
	});

	test("设置标签与显示枚举可译而控件原值不变", () => {
		const { registry, cx } = harness();
		const control = { k: "choice", value: "dark" };
		const sections = [{ label: "Appearance", rows: [{ id: "theme", label: "Theme", control }] }];
		let observedControl: unknown;
		registry.definePainter("prefs", node => {
			const props = node.props() as SettingsProps;
			observedControl = props.sections[0]!.rows[0]!.control;
			return { rows: [props.title, props.sections[0]!.label, props.sections[0]!.rows[0]!.label, props.term.values.theme!] };
		});
		installPainterHooks();
		expect(cx.paint(ui("prefs", { title: "Settings", sections })).rows).toEqual(["设置", "外观", "主题", "深色"]);
		expect(observedControl).toBe(control);
		expect(control.value).toBe("dark");
	});

	test("设置已有显示值只覆盖显示映射并保留原对象", () => {
		const { registry, cx } = harness();
		registry.definePainter("prefs", node => {
			const props = node.props() as Pick<SettingsProps, "term">;
			return { rows: [props.term.values.enabled!, props.term.values.custom!] };
		});
		const values = { enabled: "Save", custom: "用户显示值" };
		const props = { sections: [{ rows: [{ id: "enabled", control: { k: "switch", on: false } }] }], term: { values } };
		installPainterHooks();
		expect(cx.paint(ui("prefs", props)).rows).toEqual(["保存", "用户显示值"]);
		expect(values.enabled).toBe("Save");
		expect(props.sections[0]!.rows[0]!.control.on).toBe(false);
	});

	test("助手根的思考元数据和工具原生参数提示仍可译", () => {
		const { registry, cx } = harness();
		registry.defineRolePainter("col", "omp.assistant", () => ({ rows: ["✻ Thinking"] }));
		registry.definePainter("tool", () => ({ rows: ["Args"] }));
		installPainterHooks();
		expect(cx.paint(ui("col", { role: "omp.assistant" })).rows).toEqual(["✻ 思考中"]);
		expect(cx.paint(ui("tool", { role: "omp.tool.bash" })).rows).toEqual(["参数"]);
	});

	test("助手统计在真实拼接前翻译而同文正文保持原字段", () => {
		const { registry, cx } = harness();
		const english = "20 tok this turn";
		const bodyProps = { text: english };
		const usageProps = { text: `2s · ${english}` };
		const usageText = { ...ui("text", usageProps), key: () => "text" };
		const body = ui("md", bodyProps);
		const usage = ui("row", { role: "omp.turn.usage" }, [usageText]);
		registry.defineRolePainter("col", "omp.assistant", node => {
			const children = node.children();
			expect(children[0]).toBe(body);
			const prose = children[0]!.props() as { text: string };
			const label = children[1]!.children().find(child => child.key?.() === "text")!;
			const shown = label.props() as { text: string };
			expect(shown.text).toBe("2s · 20 Token 本轮");
			return { rows: [prose.text, `◷ ${shown.text}`] };
		});
		installPainterHooks();
		expect(cx.paint(ui("col", { role: "omp.assistant" }, [body, usage])).rows).toEqual([english, "◷ 2s · 20 Token 本轮"]);
		expect(body.props()).toBe(bodyProps);
		expect(usageText.props()).toBe(usageProps);
		expect(usageProps.text).toBe(`2s · ${english}`);
	});

	test("请求状态拼接前翻译且提供商名称重试原因和原始引用保持", () => {
		const { registry, cx } = harness();
		const head = [{ t: "Save · retry 2/4 in 5s", s: "warning" }];
		const details = [
			[{ t: "Save · Thinking · example.test · HTTP · attempt 2", s: "muted" }],
			[{ t: "request Save", s: "muted" }],
			[{ t: "sent 20s ago · headers +2s (200) · first event +3s", s: "muted" }],
			[{ t: "retry 1/4 · Save waiting · waited 3s", s: "warning" }],
		];
		const term = { head, details, raw: { text: "Save" } };
		const props = { role: "omp.assistant.request", term };
		const request = ui("section", props);
		const recoveredTerm = { note: "Save — recovered on Thinking/Save" };
		registry.defineRolePainter("col", "omp.assistant", node => {
			const children = node.children();
			const shown = children[0]!.props() as { term: typeof term };
			expect(shown.term.head[0]!.t).toBe("Save · 重试 2/4，剩余 5s");
			expect(shown.term.details[0]![0]!.t).toBe("Save · Thinking · example.test · HTTP · 第 2 次尝试");
			expect(shown.term.details[1]![0]!.t).toBe("请求 Save");
			expect(shown.term.details[2]![0]!.t).toBe("发送于 20s 前 · 响应头 +2s (200) · 首个事件 +3s");
			expect(shown.term.details[3]![0]!.t).toBe("重试 1/4 · Save waiting · 已等待 3s");
			expect(shown.term.raw).toBe(term.raw);
			const recovered = children[1]!.props() as { term: typeof recoveredTerm };
			expect(recovered.term).toBe(recoveredTerm);
			return { rows: [shown.term.head[0]!.t, ...shown.term.details.map(row => row.map(span => span.t).join("")), recovered.term.note] };
		});
		installPainterHooks();
		expect(cx.paint(ui("col", { role: "omp.assistant" }, [request, ui("section", { role: "omp.assistant.recovered", term: recoveredTerm })])).rows).toEqual([
			"Save · 重试 2/4，剩余 5s",
			"Save · Thinking · example.test · HTTP · 第 2 次尝试",
			"请求 Save",
			"发送于 20s 前 · 响应头 +2s (200) · 首个事件 +3s",
			"重试 1/4 · Save waiting · 已等待 3s",
			"Save — recovered on Thinking/Save",
		]);
		expect(request.props()).toBe(props);
		expect(term.head).toBe(head);
		expect(head[0]!.t).toBe("Save · retry 2/4 in 5s");
		expect(details[3]![0]!.t).toBe("retry 1/4 · Save waiting · waited 3s");
	});

	for (const role of ["omp.assistant", "omp.assistant.rewound"]) {
		test(`${role}的七种请求状态在拼接前翻译且同文正文原样`, () => {
			const { registry, cx } = harness();
			registry.defineRolePainter("col", role, node => {
				const children = node.children();
				const request = children[0]!.props() as { term: { head: { t: string }[] } };
				const body = children[1]!.props() as { text: string };
				return { rows: [`⠋ ${request.term.head[0]!.t}`, body.text] };
			});
			installPainterHooks();
			for (const [source, expected] of [
				["ended 1d2h ago", "已于 1d2h 前结束"],
				["aborting to retry…", "正在中止以重试…"],
				["waiting silent · retry 2/4 in 50ms", "waiting silent · 重试 2/4，剩余 50ms"],
				["attempt 2 · waiting for a response 1m2s", "第 2 次尝试 · 等待响应 1m2s"],
				["200 · waiting for the first event 2h3m", "200 · 等待首个事件 2h3m"],
				["receiving · 1.2B events", "接收中 · 1.2B 个事件"],
				["no data 4m5s · ping 2s ago", "无数据 4m5s · 距上次心跳 2s 前"],
			] as const) {
				const head = [{ t: source, s: "muted" }];
				const request = ui("section", { role: "omp.assistant.request", term: { head } });
				const root = ui("col", { role }, [request, ui("md", { text: source })]);
				expect(cx.paint(root).rows).toEqual([`⠋ ${expected}`, source]);
				expect(head[0]!.t).toBe(source);
			}
		});
	}

	test("请求详情省略请求ID时仍翻时间线并保留事件数据", () => {
		const { registry, cx } = harness();
		const details = [
			[{ t: "waiting · silent · example.test · attempt 1" }],
			[{ t: "took 2m3s · headers +10ms (200) · first event +20ms" }],
			[{ t: "events/s " }, { t: "▁▂▃", s: "accent" }],
			[{ t: "12 events · 1 KB · 2 pings · last waiting" }],
		];
		registry.defineRolePainter("col", "omp.assistant", node => {
			const props = node.children()[0]!.props() as { term: { details: typeof details } };
			return { rows: props.term.details.map(row => row.map(span => span.t).join("")) };
		});
		installPainterHooks();
		const root = ui("col", { role: "omp.assistant" }, [ui("section", { role: "omp.assistant.request", term: { details } })]);
		expect(cx.paint(root).rows).toEqual([
			"waiting · silent · example.test · 第 1 次尝试",
			"耗时 2m3s · 响应头 +10ms (200) · 首个事件 +20ms",
			"事件/秒 ▁▂▃", "12 events · 1 KB · 2 pings · last waiting",
		]);
		setEnabled(false);
		expect(cx.paint(root).rows).toEqual(details.map(row => row.map(span => span.t).join("")));
		setEnabled(true);
		expect(cx.paint(root).rows[2]).toBe("事件/秒 ▁▂▃");
	});

	test("存在请求标记时保留原请求后处理覆盖", () => {
		const { registry, cx } = harness();
		registry.defineRolePainter("col", "omp.assistant", () => ({ rows: ["◷ first token after 2m"] }));
		installPainterHooks();
		const marker = ui("row", { role: "omp.marker.request", term: { label: "first token after 2m" } });
		expect(cx.paint(ui("col", { role: "omp.assistant" }, [marker])).rows).toEqual(["◷ 首 Token 耗时 2m"]);
	});

	test("非助手根的同名前缀角色不启用结构化后处理选项", () => {
		const { registry, cx } = harness();
		registry.defineRolePainter("row", "omp.assistant.request", () => ({ rows: ["◷ first token after 2m"] }));
		installPainterHooks();
		expect(cx.paint(ui("row", { role: "omp.assistant.request" })).rows).toEqual(["◷ 首 Token 耗时 2m"]);
	});

	test("保留原有无角色 MCP 画布成功提示覆盖", () => {
		const { cx } = harness();
		installPainterHooks();
		const node = ui("canvas", { text: '+ Added server "demo" to project config' });
		expect(cx.paint(node).rows).toEqual(['+ 已将服务器 "demo" 添加至 project 配置']);
	});

	test("自动补全保留动作和说明翻译而不改命令值与路径标签", () => {
		const { registry, cx } = harness();
		registry.defineRolePainter("col", "omp.autocomplete", node => ({
			rows: node.children().map(child => {
				const props = child.props() as AutocompleteProps;
				return `${props.label}|${props.value}|${props.description}`;
			}),
		}));
		installPainterHooks();
		const children = [
			ui("item", { label: "Copy current line", value: "Save", description: "Save" }),
			ui("item", { label: "Save", value: "Save", description: "Save" }),
		];
		expect(cx.paint(ui("col", { role: "omp.autocomplete" }, children)).rows).toEqual([
			"复制当前行|Save|保存", "Save|Save|保存",
		]);
	});
});

describe("明确原始子树的同步保护", () => {
	test("代码差异数据严格保护，用户与助手容器保护正文但放行控件", () => {
		const { cx } = harness();
		installPainterHooks();
		const button = ui("button", { text: "Save" });
		const editor = ui("editor", { placeholder: "Type a message", value: "Save" });
		const prose = ui("text", { text: "Save" });
		const strictRoots = [
			ui("col", { role: "omp.secret-paste.value" }, [button, editor]),
			ui("col", { role: "omp.tool.code" }, [button, editor]),
			...(["code", "diff", "json", "md"] as const).map(kind => ui(kind, {}, [button, editor])),
		];
		for (const root of strictRoots) expect(cx.paint(root).rows).toEqual(["Save", "Type a message"]);
		expect(cx.paint(ui("col", { role: "omp.user" }, [prose, button, editor])).rows).toEqual(["Save", "保存", "输入消息"]);
		expect(cx.paint(button).rows).toEqual(["保存"]);
		expect(cx.paint(editor).rows).toEqual(["输入消息"]);
	});

	test("保护优先于助手元数据分支和输入框占位提示分支", () => {
		const { cx } = harness();
		installPainterHooks();
		const nested = ui("col", { role: "omp.assistant.recovered" }, [
			ui("text", { text: "Error: Save" }),
			ui("input", { placeholder: "Type a message" }),
		]);
		expect(cx.paint(ui("code", {}, [nested])).rows).toEqual(["Error: Save", "Type a message"]);
	});

	test("助手根保留正文保护同时允许内部控件和占位提示汉化", () => {
		const { cx } = harness();
		installPainterHooks();
		const children = [ui("text", { text: "Save" }), ui("button", { text: "Save" }), ui("editor", { placeholder: "Type a message" })];
		expect(cx.paint(ui("col", { role: "omp.assistant" }, children)).rows).toEqual(["Save", "保存", "输入消息"]);
	});

	test("助手统计完整支持读取写入速率和复制回答且同文正文保持原样", () => {
		const { registry, cx } = harness();
		const usageText = { ...ui("text", { text: "Copy answer · 20 tok this turn · 45 toks/s · 3 reads · 2 writes" }), key: () => "text" };
		const usage = ui("row", { role: "omp.turn.usage" }, [usageText]);
		const body = ui("md", { text: "20 tok this turn" });
		registry.defineRolePainter("col", "omp.assistant", node => {
			const children = node.children();
			const shown = children[1]!.children().find(child => child.key?.() === "text")!.props() as { text: string };
			return { rows: [(children[0]!.props() as { text: string }).text, shown.text] };
		});
		installPainterHooks();
		expect(cx.paint(ui("col", { role: "omp.assistant" }, [body, usage])).rows).toEqual([
			"20 tok this turn",
			"复制回答 · 20 Token 本轮 · 45 Token/s · 3 读取 · 2 写入",
		]);
	});

	test("错误横幅同时翻译标题与消息", () => {
		const { registry, cx } = harness();
		registry.definePainter("section", node => {
			const props = node.props() as { title?: string; term?: { message?: string } };
			return { rows: [props.title ?? "", props.term?.message ?? ""] };
		});
		installPainterHooks();
		const banner = ui("section", { role: "omp.errorBanner", title: "Save", term: { message: "API error: 429" } });
		expect(cx.paint(banner).rows[0]).toBe("保存");
		expect(cx.paint(banner).rows[1]).toContain("触发速率限制");
	});

	test("无前缀重试状态和请求多段头部仍可前移翻译", () => {
		const { registry, cx } = harness();
		const head = [{ t: "retry 2/4 in 5s" }, { t: "2 provider retries" }];
		const request = ui("section", { role: "omp.assistant.request", term: { head } });
		registry.defineRolePainter("col", "omp.assistant", node => {
			const shown = node.children()[0]!.props() as { term: { head: { t: string }[] } };
			return { rows: shown.term.head.map(span => span.t) };
		});
		installPainterHooks();
		expect(cx.paint(ui("col", { role: "omp.assistant" }, [request])).rows).toEqual([
			"重试 2/4，剩余 5s",
			"2 次提供商重试",
		]);
	});

	test("受保护工具代码树内酷似工具提示的命令输出仍原样", () => {
		const { cx } = harness();
		installPainterHooks();
		const output = ui("col", { role: "omp.tool.code" }, [ui("text", { text: "Args" }), ui("text", { text: "Save" })]);
		expect(cx.paint(output).rows).toEqual(["Args", "Save"]);
	});
});

describe("上下文身份与作用域清理", () => {
	test("上下文私有方法接收真实对象焦点悬停命中仍使用原节点", () => {
		const { registry, cx } = harness();
		const node = ui("button", { text: "Save" });
		cx.focusedNode = node;
		cx.hoveredNode = node;
		registry.definePainter("button", (painted, context) => {
			const props = painted.props() as { text: string };
			expect((context.focused as (node: UiNodeLike) => boolean)(painted)).toBe(true);
			expect((context.hovered as (node: UiNodeLike) => boolean)(painted)).toBe(true);
			return { rows: [props.text, (context.privateValue as () => string)()], hits: [{ node: painted, row: 0 }] };
		});
		installPainterHooks();
		const block = cx.paint(node);
		expect(block.rows).toEqual(["保存", "原生私有状态"]);
		const hits = block.hits as { node: UiNodeLike }[];
		expect(hits[0]!.node).toBe(node);
	});

	test("原生绘制异常仅执行一次且不污染后续作用域", () => {
		const { registry, cx } = harness();
		let calls = 0;
		registry.definePainter("code", () => {
			calls++;
			throw new Error("原生绘制异常");
		});
		installPainterHooks();
		expect(() => cx.paint(ui("code"))).toThrow("原生绘制异常");
		expect(calls).toBe(1);
		expect(cx.paint(ui("button", { text: "Save" })).rows).toEqual(["保存"]);
	});

	test("开关立即恢复原始字段且再次启用不依赖重建节点", () => {
		const { cx } = harness();
		installPainterHooks();
		const node = ui("button", { text: "Save" });
		expect(cx.paint(node).rows).toEqual(["保存"]);
		setEnabled(false);
		expect(cx.paint(node).rows).toEqual(["Save"]);
		setEnabled(true);
		expect(cx.paint(node).rows).toEqual(["保存"]);
	});
});

describe("宿主能力与懒注册", () => {
	test("宿主能力缺失时安装安全返回并提供诊断", () => {
		setPaintApi({} as PaintApi);
		expect(installPainterHooks()).toEqual({ kinds: 0, roles: 0, totalKinds: 0, totalRoles: 0 });
		expect(getHookStats().errors.join(" ")).toContain("宿主绘制接口缺少能力");
	});

	test("显式安装立即捕获新角色而不会受懒扫描窗口限制", () => {
		const { registry, cx } = harness();
		installPainterHooks();
		registry.defineRolePainter("button", "omp.test.action", displayPainter);
		installPainterHooks();
		expect(cx.paint(ui("button", { role: "omp.test.action", text: "Save" })).rows).toEqual(["保存"]);
	});

	test("懒注册在短时间窗口后生效且失败不会每个节点重扫", () => {
		const { registry, cx } = harness();
		const realNow = Date.now;
		let now = 1000;
		Date.now = () => now;
		try {
			installPainterHooks();
			registry.defineRolePainter("button", "omp.test.action", displayPainter);
			const action = ui("button", { role: "omp.test.action", text: "Save" });
			expect(cx.paint(action).rows).toEqual(["Save"]);
			now += 40;
			cx.paint(ui("text", { text: "原生文字" }));
			expect(cx.paint(action).rows).toEqual(["保存"]);
			registry.defineRolePainter("button", "omp.test.failed", displayPainter);
			registry.failRoleWrites = true;
			now += 40;
			cx.paint(ui("text", { text: "原生文字" }));
			const scans = registry.scans;
			const writes = registry.roleWrites;
			for (let index = 0; index < 50; index++) cx.paint(ui("text", { text: "原生文字" }));
			expect(registry.scans).toBe(scans);
			expect(registry.roleWrites).toBe(writes);
			expect(getHookStats().errors.join(" ")).toContain("角色注册失败");
		} finally {
			Date.now = realNow;
		}
	});
});
