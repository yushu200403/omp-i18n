/** 绘制器拦截：保留既有汉化入口，并在同步渲染中传播明确的原始内容保护。 */
import {
	isEnabled,
	postProcessAssistantMetaRow,
	postProcessChromeRow,
	postProcessMcpCanvasRow,
	postProcessRecapRow,
	postProcessToolRow,
	translateContextText,
	translateErrorText,
	translateGlobal,
	translateTipValue,
	translateTspText,
	translateWorkingMessage,
} from "./translator";

export interface UiNodeLike {
	kind: string;
	props(): unknown;
	children(): readonly UiNodeLike[];
	key?(): string | undefined;
}

export interface PaintContextLike {
	width: number;
	[k: string]: unknown;
}

export interface BlockLike {
	rows: readonly string[];
	[k: string]: unknown;
}

export type PainterFn = (node: UiNodeLike, cx: PaintContextLike) => BlockLike;

export interface PaintApi {
	definePainter(kind: string, painter: PainterFn): void;
	defineRolePainter(kind: string, role: string, painter: PainterFn, options?: { prefix?: boolean }): void;
	painterFor(node: UiNodeLike): PainterFn | undefined;
	roleOf(node: UiNodeLike): string | undefined;
	rolePainterRegistrations(): ReadonlyMap<string, number>;
}

let hostPaint: PaintApi | null = null;
let wrappedFns = new WeakSet<PainterFn>();
const wrappedRoleKeys = new Set<string>();
const hookErrors = new Set<string>();
let wrappedKindCount = 0;
let lastRoleTotal = -1;
let nextRoleScanAt = 0;
const ROLE_SCAN_INTERVAL_MS = 32;

function reportError(message: string): void {
	hookErrors.add(message);
}

/** 缺少基本能力时停用拦截，错误留给入口统一报告。 */
export function setPaintApi(api: PaintApi): void {
	if (api === hostPaint) return;
	hookErrors.clear();
	wrappedFns = new WeakSet<PainterFn>();
	wrappedRoleKeys.clear();
	wrappedKindCount = 0;
	lastRoleTotal = -1;
	nextRoleScanAt = 0;
	const required = ["definePainter", "defineRolePainter", "painterFor", "roleOf", "rolePainterRegistrations"] as const;
	const missing = required.filter(key => !api || typeof api[key] !== "function");
	if (missing.length > 0) {
		hostPaint = null;
		reportError(`宿主绘制接口缺少能力：${missing.join("、")}`);
		return;
	}
	hostPaint = api;
}

const ALL_KINDS: readonly string[] = [
	"agent", "ansi", "badge", "button", "buttons", "canvas", "card", "chart",
	"checklist", "code", "col", "diff", "doc", "editor", "elapsed", "icon",
	"image", "input", "item", "json", "kbd", "kv", "list", "md", "menu", "meter",
	"overlay", "picker", "prefs", "progress", "rate", "row", "rows", "rule",
	"section", "seg", "shell", "shimmer", "spacer", "spinner", "status", "table", "tabs",
	"text", "toast", "tool", "tree", "web",
];

/** 原始内容的保护延伸到当前同步绘制调用的全部后代。 */
const SKIP_KINDS: Readonly<Record<string, true>> = {
	code: true, diff: true, json: true, md: true, image: true, chart: true, web: true,
	icon: true, kbd: true, spacer: true, elapsed: true,
};
const SKIP_ROLE_PREFIXES = [
	"omp.assistant", "omp.user", "omp.figure.code", "omp.app.git.diff", "omp.app.git.subject",
	"omp.app.git.body", "omp.app.git.message", "omp.app.git.summary", "omp.app.git.path",
	"omp.secret-paste.value", "omp.ps.logs", "omp.debug.stream", "omp.approval.code",
	"omp.approval.shell", "omp.approval.cmd", "omp.approval.ps1", "omp.tool.spotlight", "omp.tool.code",
];
const CHROME_POSTPASS_KINDS: Readonly<Record<string, true>> = {
	prefs: true, picker: true, menu: true, toast: true, tabs: true, buttons: true, rule: true,
};
const CHROME_POSTPASS_ROLES = [
	"omp.welcome", "omp.overlay", "omp.prefs", "omp.picker", "omp.model-hub", "omp.model-picker",
	"omp.model-browser", "omp.hub", "omp.agents", "omp.agent-hub", "omp.sessions", "omp.tree",
	"omp.history", "omp.rewind", "omp.copy", "omp.jobs", "omp.oauth", "omp.link-browser", "omp.panel",
	"omp.dialog", "omp.form", "omp.app", "omp.setup", "omp.status", "omp.footer", "omp.dock",
	"omp.approval", "omp.ask", "omp.btw", "omp.cleanse", "omp.context", "omp.extensions", "omp.mcp",
	"omp.move", "omp.pause", "omp.plan", "omp.pty", "omp.report", "omp.session-info", "omp.usage",
	"omp.errorBanner", "omp.error-banner", "omp.hint.retry", "omp.hud", "omp.queue", "omp.activity",
	"omp.statsNotice", "omp.track", "omp.advisor", "omp.advisor-config", "omp.hook.loader",
	"omp.hook-input", "omp.hook-editor", "omp.hook-select", "omp.composer.chip", "omp.composer.chips",
	"omp.composer.context", "omp.composer.usage", "omp.composer.send", "omp.composer.mode",
	"omp.composer.focus", "omp.composer.crumb", "omp.composer.exit", "omp.composer.to", "omp.planSave",
	"omp.planReview", "omp.review", "omp.mcpAdd", "omp.mcpAddWizard", "omp.annotationReview", "omp.login",
	"omp.info", "omp.custom.delegation", "omp.fireworks", "omp.notice", "omp.divider", "omp.marker",
	"omp.changelog", "omp.diagnostics", "omp.skill", "omp.status-block", "omp.toast", "omp.widget",
	"omp.spotlight", "omp.preview", "omp.figure.pending", "omp.transcript.browser", "omp.autoresearch",
	"omp.collab.qrcode", "omp.tray", "omp.tan", "omp.agent", "omp.job", "omp.fleet", "omp.tape",
	"omp.debug.bar", "omp.viewer.frame", "omp.ps.processes", "omp.ps.info", "omp.select", "omp.hotkeys",
	"omp.secret-paste", "omp.provider-icon", "omp.actions", "omp.btn", "omp.field", "omp.loader",
	"omp.settings", "omp.sheet.bare", "omp.sheet.head", "omp.stats", "omp.btw.aside", "omp.compaction",
	"omp.handoff", "omp.branch", "omp.task.context", "omp.embed",
];

function isToolPostProcess(kind: string, role: string | undefined): boolean {
	if (kind === "tool") return true;
	if (!role) return false;
	return role === "omp.tool" || role === "omp.bash" || role === "omp.eval" || role === "omp.tool.elided" ||
		role === "omp.task.nested" || (role.startsWith("omp.tool.") && !role.startsWith("omp.tool.spotlight") && !role.startsWith("omp.tool.code"));
}

function shouldPostProcess(kind: string, role: string | undefined): boolean {
	if (kind === "item" || kind === "shimmer") return false;
	if (role === "omp.working" || role?.startsWith("omp.working.") || role === "omp.hud.activity" || role === "omp.hud.status") return false;
	if (role === "omp.autocomplete" || role?.startsWith("omp.autocomplete.") || role === "omp.mention-picker" || role?.startsWith("omp.mention-picker.")) return false;
	if (isProtectedRole(role) || role === "omp.app.screen" || role === "omp.debug.block") return false;
	if (Object.hasOwn(CHROME_POSTPASS_KINDS, kind)) return true;
	if (!role) return false;
	return CHROME_POSTPASS_ROLES.some(prefix => role === prefix || role.startsWith(`${prefix}.`));
}

function isProtectedRole(role: string | undefined): boolean {
	if (!role) return false;
	for (const prefix of SKIP_ROLE_PREFIXES) {
		if (role === prefix || role.startsWith(`${prefix}.`)) return true;
	}
	return false;
}

type RenderScope = "none" | "content" | "strict";
const CONTENT_ROLE_PREFIXES = ["omp.assistant", "omp.user", "omp.recap"];
const CONTENT_CONTROL_KINDS: Readonly<Record<string, true>> = {
	button: true, buttons: true, tabs: true, badge: true, toast: true, editor: true, input: true,
};

function isContentRole(role: string | undefined): boolean {
	if (!role) return false;
	for (const prefix of CONTENT_ROLE_PREFIXES) {
		if (role === prefix || role.startsWith(`${prefix}.`)) return true;
	}
	return false;
}

const renderScopes: RenderScope[] = [];
const proxyToReal = new WeakMap<UiNodeLike, UiNodeLike>();
const nodeProxyCache = new WeakMap<UiNodeLike, { kind: string; role: string | undefined; proxy: UiNodeLike }>();
const placeholderProxyCache = new WeakMap<UiNodeLike, UiNodeLike>();
const autocompleteProxyCache = new WeakMap<UiNodeLike, UiNodeLike>();
const displayModelCache = new WeakMap<object, { role: string; proxy: object }>();
const assistantMetadataProxyCache = new WeakMap<UiNodeLike, { role: string; proxy: UiNodeLike }>();
const assistantRootProxyCache = new WeakMap<UiNodeLike, UiNodeLike>();

/** request-line.tsx 的状态槽：只改生成的状态标签，不翻提供商、请求 ID 或重试原因。 */
function translateRequestHead(text: string): string {
	const retry = text.match(/^(.* · )?retry (\d+(?:\/\d+)?) in (\S+)$/);
	if (retry) return `${retry[1] ?? ""}重试 ${retry[2]}，剩余 ${retry[3]}`;
	const ended = text.match(/^ended (\S+) ago$/);
	if (ended) return `已于 ${ended[1]} 前结束`;
	if (text === "aborting to retry…") return "正在中止以重试…";
	const sent = text.match(/^(?:attempt (\d+) · )?waiting for a response (\S+)$/);
	if (sent) return `${sent[1] ? `第 ${sent[1]} 次尝试 · ` : ""}等待响应 ${sent[2]}`;
	const waiting = text.match(/^(\d+) · waiting for the first event (\S+)$/);
	if (waiting) return `${waiting[1]} · 等待首个事件 ${waiting[2]}`;
	const receiving = text.match(/^receiving · ([\d.,kKmMbB]+) events?$/);
	if (receiving) return `接收中 · ${receiving[1]} 个事件`;
	const silent = text.match(/^no data (\S+)(?: · ping (\S+) ago)?$/);
	if (silent) return `无数据 ${silent[1]}${silent[2] ? ` · 距上次心跳 ${silent[2]} 前` : ""}`;
	const providerRetry = text.match(/^(\d+) provider retr(?:y|ies)$/);
	if (providerRetry) return `${providerRetry[1]} 次提供商重试`;
	if (text.startsWith("sent at ")) return `发送于 ${text.slice(8)}`;
	if (text.startsWith("first token after ")) return `首 Token 耗时 ${text.slice(18)}`;
	if (text.startsWith("stream silent ")) return `流静默 ${text.slice(14)}`;
	if (text === "restarting") return "重启中";
	if (text === "response headers") return "响应头";
	return text;
}

function translateRequestDetail(text: string, row: number, span: number): string {
	if (text === "events/s " || text === "events/s") return text === "events/s " ? "事件/秒 " : "事件/秒";
	if (span !== 0) return text;
	if (row === 0) return text.replace(/ · attempt (\d+)$/, " · 第 $1 次尝试");
	if (text.startsWith("request ")) return `请求 ${text.slice(8)}`;
	if (/^(?:sent \S+ ago|took \S+)(?: · (?:headers \+\S+ \(\d+\)|first event \+\S+|last event \S+ ago))*$/.test(text)) {
		return text.replace(/^sent (\S+) ago/, "发送于 $1 前").replace(/^took (\S+)/, "耗时 $1")
			.replace(/ · headers \+([^ ]+)/g, " · 响应头 +$1")
			.replace(/ · first event \+([^ ]+)/g, " · 首个事件 +$1")
			.replace(/ · last event (\S+) ago/g, " · 上次事件 $1 前");
	}
	if (/^retry \d+(?:\/\d+)? · /.test(text)) {
		return text.replace(/^retry (\d+(?:\/\d+)?)/, "重试 $1").replace(/ · waited (\S+)$/, " · 已等待 $1");
	}
	if (/^sent at \d{4}-/.test(text)) return `发送于 ${text.slice(8)}`;
	if (/^\d+ provider retr(?:y|ies)$/.test(text)) return text.replace(/^(\d+) provider retr(?:y|ies)$/, "$1 次提供商重试");
	if (text.startsWith("first token after ")) return `首 Token 耗时 ${text.slice(18)}`;
	if (text.startsWith("stream silent ")) return `流静默 ${text.slice(14)}`;
	return text;
}

function translateRequestRow(value: unknown, row: number, head: boolean): unknown {
	if (!Array.isArray(value)) return value;
	let next: unknown[] | undefined;
	for (let index = 0; index < value.length; index++) {
		const span = value[index];
		if (!span || typeof span !== "object" || typeof span.t !== "string") continue;
		const text = head ? translateRequestHead(span.t) : translateRequestDetail(span.t, row, index);
		if (text !== span.t) (next ??= value.slice())[index] = { ...span, t: text };
	}
	return next ?? value;
}

function translateRequestRows(value: unknown, head: boolean): unknown {
	if (!Array.isArray(value)) return value;
	let next: unknown[] | undefined;
	if (head) {
		const first = value[0];
		if (first && typeof first === "object" && !Array.isArray(first)) return translateRequestRow(value, 0, true);
	}
	for (let index = 0; index < value.length; index++) {
		const row = translateRequestRow(value[index], index, head);
		if (row !== value[index]) (next ??= value.slice())[index] = row;
	}
	return next ?? value;
}

const TURN_USAGE_RULES: ReadonlyArray<readonly [RegExp, string]> = [
	[/\bCopy answer\b/g, "复制回答"],
	[/\bthis turn\b/g, "本轮"],
	[/\btoks\/s\b/g, "Token/s"],
	[/\btok\/s\b/g, "Token/s"],
	[/\btokens\b/g, "Token"],
	[/\btok\b/g, "Token"],
	[/\breads\b/g, "读取"],
	[/\bwrites\b/g, "写入"],
];

function translateTurnUsageText(input: string): string {
	let text = input;
	for (const [re, rep] of TURN_USAGE_RULES) {
		text = text.replace(re, rep);
		re.lastIndex = 0;
	}
	return text;
}

/** paintAssistant 直接读取这些精确角色的 props，不经过子 painter。 */
function wrapAssistantMetadata(node: UiNodeLike, usageText = false): UiNodeLike {
	const real = unwrapNode(node);
	if (Object.hasOwn(SKIP_KINDS, real.kind)) return real;
	const props = real.props();
	if (!props || typeof props !== "object") return real;
	const rec = props as Record<string, unknown>;
	const role = usageText ? "omp.turn.usage.text" : rec.role;
	if (role !== "omp.assistant.request" && role !== "omp.turn.usage" && role !== "omp.turn.usage.text") return real;
	const cached = assistantMetadataProxyCache.get(real);
	if (cached?.role === role) return cached.proxy;
	const proxy = createNodeProxy(real, {
		props: () => {
			const original = real.props();
			if (!isEnabled() || !original || typeof original !== "object") return original;
			const current = original as Record<string, unknown>;
			if (role === "omp.turn.usage.text" && typeof current.text === "string") {
				const text = translateTurnUsageText(current.text);
				return text === current.text ? original : { ...current, text };
			}
			if (role !== "omp.assistant.request") return original;
			if (!current.term || typeof current.term !== "object") return original;
			const term = current.term as Record<string, unknown>;
			const head = translateRequestRows(term.head, true);
			const details = translateRequestRows(term.details, false);
			return head === term.head && details === term.details ? original : { ...current, term: { ...term, head, details } };
		},
		children: role === "omp.turn.usage" ? () => {
			const children = real.children();
			if (!isEnabled()) return children;
			let next: UiNodeLike[] | undefined;
			for (let index = 0; index < children.length; index++) {
				const child = children[index]!;
				if (child.kind !== "text" || child.key?.() !== "text") continue;
				const translated = wrapAssistantMetadata(child, true);
				if (translated !== child) (next ??= children.slice())[index] = translated;
			}
			return next ?? children;
		} : undefined,
	});
	assistantMetadataProxyCache.set(real, { role, proxy });
	return proxy;
}

function wrapAssistantRoot(node: UiNodeLike): UiNodeLike {
	const cached = assistantRootProxyCache.get(node);
	if (cached) return cached;
	const proxy = createNodeProxy(node, { children: () => {
		const children = node.children();
		if (!isEnabled()) return children;
		let next: UiNodeLike[] | undefined;
		for (let index = 0; index < children.length; index++) {
			const child = children[index]!;
			const translated = wrapAssistantMetadata(child);
			if (translated !== child) (next ??= children.slice())[index] = translated;
		}
		return next ?? children;
	} });
	assistantRootProxyCache.set(node, proxy);
	return proxy;
}

function unwrapNode(node: UiNodeLike): UiNodeLike {
	return proxyToReal.get(node) ?? node;
}

function createNodeProxy(
	node: UiNodeLike,
	overrides: { props?: () => unknown; children?: () => readonly UiNodeLike[] },
): UiNodeLike {
	const real = unwrapNode(node);
	const proxy = new Proxy(real, {
		get(target, prop) {
			if (prop === "props" && overrides.props) return overrides.props;
			if (prop === "children" && overrides.children) return overrides.children;
			const value = Reflect.get(target, prop, target);
			return typeof value === "function" && !("peek" in value) ? value.bind(target) : value;
		},
		set: (target, prop, value) => Reflect.set(target, prop, value, target),
	});
	proxyToReal.set(proxy, real);
	return proxy;
}

function wrapContext(cx: PaintContextLike): PaintContextLike {
	if (!cx || typeof cx !== "object") return cx;
	return new Proxy(cx, {
		get(target, prop) {
			const value = Reflect.get(target, prop, target);
			if (typeof value !== "function") return value;
			if (prop === "focused" || prop === "hovered") {
				return (node: UiNodeLike, ...args: unknown[]) => value.call(target, unwrapNode(node), ...args);
			}
			if (prop === "paint") {
				return (node: UiNodeLike, ...args: unknown[]) => value.call(target, unwrapNode(node), ...args);
			}
			return value.bind(target);
		},
		set: (target, prop, value) => Reflect.set(target, prop, value, target),
	});
}

function unwrapBlockHits(block: BlockLike): BlockLike {
	const hits = block?.hits;
	if (!Array.isArray(hits) || hits.length === 0) return block;
	let changed = false;
	const next = hits.map(hit => {
		if (!hit || typeof hit !== "object" || !("node" in hit)) return hit;
		const node = proxyToReal.get(hit.node as UiNodeLike);
		if (!node) return hit;
		changed = true;
		return { ...hit, node };
	});
	return changed ? { ...block, hits: next } : block;
}

function translateDisplay(value: unknown, short = false): unknown {
	return typeof value === "string" ? translateGlobal(value, short) : Array.isArray(value) ? translateTspText(value) : value;
}

const TEXT_KEYS: Readonly<Record<string, true>> = {
	label: true, title: true, head: true, header: true, desc: true, description: true, detail: true, hint: true,
	placeholder: true, empty: true, summary: true, footer: true, note: true, warning: true, message: true,
	caption: true, subtitle: true, sub: true, badge: true, tooltip: true, confirmLabel: true, cancelLabel: true,
	okLabel: true, defaultLabel: true, disabled: true, lead: true, body: true, prompt: true, status: true,
	emptyText: true, loadingText: true, errorText: true, searchPlaceholder: true, headerTitle: true,
	tabLabel: true, sectionTitle: true, tip: true, aria: true, noun: true, heading: true, copy: true, sideLabel: true, step: true,
};
const SHORT_VALUE_KEYS: Readonly<Record<string, true>> = { label: true, badge: true, status: true, defaultLabel: true };
const NESTED_KEYS: Readonly<Record<string, true>> = {
	items: true, rows: true, sections: true, pages: true, tabs: true, buttons: true, options: true, controls: true,
	groups: true, actions: true, choices: true, fields: true, entries: true, columns: true, cols: true, cells: true,
	blocks: true, control: true, term: true, line: true, lines: true, meta: true, spans: true, pieces: true, text: true,
	parts: true, marks: true, menu: true, hovercard: true, level: true, hints: true, facts: true, details: true,
	slider: true, confirm: true, rename: true, field: true, badges: true, flags: true, sidebar: true,
};

function translateField(
	key: string, value: unknown, role: string | undefined, kind: string, depth: number,
	seen: WeakMap<object, unknown>,
): unknown {
	if (value === null || value === undefined) return value;
	if (key === "tip" && (role === "omp.welcome" || role?.startsWith("omp.welcome."))) return translateTipValue(value);
	if (typeof value === "string") return translateGlobal(value, Object.hasOwn(SHORT_VALUE_KEYS, key) || kind === "prefs" || kind === "tabs" || kind === "badge");
	if (Array.isArray(value)) {
		if (value.length > 0 && value.every(item => typeof item === "string" || (item && typeof item === "object" && "t" in item))) {
			return key === "tip" ? translateTipValue(value) : translateTspText(value);
		}
		let changed = false;
		const next = value.map(item => {
			const translated = translateObject(item, role, kind, depth + 1, seen);
			if (translated !== item) changed = true;
			return translated;
		});
		return changed ? next : value;
	}
	return typeof value === "object" ? translateObject(value, role, kind, depth + 1, seen) : value;
}

function translateObject(
	value: unknown, role: string | undefined, kind: string, depth: number,
	seen: WeakMap<object, unknown> = new WeakMap(),
): unknown {
	if (!value || typeof value !== "object" || depth > 5) return value;
	if (seen.has(value)) return seen.get(value);
	if (Array.isArray(value)) {
		seen.set(value, value);
		let changed = false;
		const next = value.map(item => {
			const translated = translateObject(item, role, kind, depth + 1, seen);
			if (translated !== item) changed = true;
			return translated;
		});
		const result = changed ? next : value;
		seen.set(value, result);
		return result;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return value;
	seen.set(value, value);
	const rec = value as Record<string, unknown>;
	let clone: Record<string, unknown> | undefined;
	for (const key of Object.keys(rec)) {
		if (
			key === "id" || key === "key" || key === "href" || key === "url" || key === "path" || key === "file" ||
			key === "cmd" || key === "command" || key === "query" || key === "cursor" || key === "selected" ||
			key === "active" || key === "icon" || key === "role" || key === "color" || key === "tone" ||
			key === "style" || key === "s" || key === "type" || key === "kind" || key === "act" || key === "name" ||
			key === "code" || key === "raw" || key === "source" || key === "glyph" || key === "anchor" ||
			key === "node" || key === "onMouse" || key === "paint" || key === "value"
		) continue;
		if ((key === "k" || key === "v") && kind !== "kv") continue;
		const original = rec[key];
		let next = original;
		if (key === "label" && (role === "omp.autocomplete" || role?.startsWith("omp.autocomplete."))) {
			next = translateActionLabel(original);
		} else if (key === "spans" && Array.isArray(original)) {
			next = role === "omp.welcome.tip-text" ? translateTipValue(original) : translateTspText(original);
		} else if (key === "pieces" && Array.isArray(original) && (role === "omp.status" || role?.startsWith("omp.status."))) {
			next = translatePiecesArray(original);
		} else if ((key === "k" || key === "v") && kind === "kv") {
			next = translateDisplay(original);
		} else if (key === "action" && role === "omp.copy") {
			next = translateDisplay(original);
		} else if (key === "line" && typeof original === "string" && (role === "omp.widget.line" || role?.startsWith("omp.notice"))) {
			next = translateGlobal(original, false);
		} else if (key === "meta" && typeof original === "string") {
			next = translateGlobal(original, false);
		} else if (key === "text" && (kind === "text" || kind === "button" || kind === "badge" || kind === "tabs" || kind === "toast" || kind === "status" || kind === "menu" || kind === "section" || kind === "card" || kind === "rule" || role === "omp.welcome" || role === "omp.welcome.tip-text")) {
			next = role === "omp.welcome.tip-text" ? translateTipValue(original) : translateDisplay(original, kind === "tabs" || kind === "badge");
		} else if (Object.hasOwn(TEXT_KEYS, key)) {
			next = translateField(key, original, role, kind, depth, seen);
		} else if (key === "options" && original && typeof original === "object" && !Array.isArray(original)) {
			const options = original as Record<string, unknown>;
			let translated: Record<string, unknown> | undefined;
			for (const id of Object.keys(options)) {
				const option = translateObject(options[id], role, kind, depth + 2, seen);
				if (option !== options[id]) (translated ??= { ...options })[id] = option;
			}
			next = translated ?? original;
		} else if (Object.hasOwn(NESTED_KEYS, key) && original && typeof original === "object") {
			next = translateObject(original, role, kind, depth + 1, seen);
		}
		if (next !== original) (clone ??= { ...rec })[key] = next;
	}
	const result = clone ?? value;
	seen.set(value, result);
	return result;
}

function translatePiecesArray(items: readonly unknown[]): unknown {
	let changed = false;
	const next = items.map(item => {
		if (!item || typeof item !== "object") return item;
		const rec = item as Record<string, unknown>;
		let clone: Record<string, unknown> | undefined;
		for (const key of ["t", "else"]) {
			const original = rec[key];
			if (typeof original !== "string" || /^[a-z0-9_]+$/.test(original)) continue;
			const translated = translateGlobal(original, false);
			if (translated !== original) (clone ??= { ...rec })[key] = translated;
		}
		if (clone) changed = true;
		return clone ?? item;
	});
	return changed ? next : items;
}

/** term.values 只覆盖显示字符串，不改变 control.value、control.on 或选项身份。 */
function decoratePrefsValues(props: Record<string, unknown>): Record<string, unknown> {
	if (!Array.isArray(props.sections)) return props;
	const term = props.term && typeof props.term === "object" ? props.term as Record<string, unknown> : {};
	const values = term.values && typeof term.values === "object" ? term.values as Record<string, unknown> : {};
	let nextValues: Record<string, unknown> | undefined;
	for (const section of props.sections) {
		if (!section || typeof section !== "object" || !Array.isArray(section.rows)) continue;
		for (const row of section.rows) {
			if (!row || typeof row !== "object" || typeof row.id !== "string" || !row.control) continue;
			const original = values[row.id];
			let next = original;
			if (Object.hasOwn(values, row.id)) {
				if (typeof original === "string") next = translateGlobal(original, true);
			} else if (row.control.k === "switch" && typeof row.control.on === "boolean") {
				next = row.control.on ? "开" : "关";
			} else if (row.control.k === "choice" && typeof row.control.value === "string") {
				const translated = translateGlobal(row.control.value, true);
				if (translated !== row.control.value) next = translated;
			}
			if (next !== original) (nextValues ??= { ...values })[row.id] = next;
		}
	}
	return nextValues ? { ...props, term: { ...term, values: nextValues } } : props;
}

const AUTOCOMPLETE_ACTION_LABELS: Readonly<Record<string, true>> = {
	"Copy current line": true, "Copy whole prompt": true, Undo: true,
	"Move cursor to message end": true, "Move cursor to message start": true,
	"Move cursor to line start": true, "Move cursor to line end": true,
};

function translateActionLabel(value: unknown): unknown {
	if (typeof value === "string") return Object.hasOwn(AUTOCOMPLETE_ACTION_LABELS, value) ? translateGlobal(value) : value;
	if (!Array.isArray(value) || value.length === 0) return value;
	let plain = "";
	for (const span of value) {
		if (typeof span === "string") plain += span;
		else if (span && typeof span === "object" && typeof span.t === "string") plain += span.t;
		else return value;
	}
	if (!Object.hasOwn(AUTOCOMPLETE_ACTION_LABELS, plain)) return value;
	const translated = translateGlobal(plain);
	return translated === plain ? value : [{ t: translated }];
}

/** 展示模型的方法绑定真实实例，显示字段在宿主测量宽度前读取译文。 */
function wrapDisplayModel(real: object, role: "omp.context" | "omp.model-hub"): object {
	const cached = displayModelCache.get(real);
	if (cached?.role === role) return cached.proxy;
	const proxy = new Proxy(real, {
		get(target, prop) {
			const value = Reflect.get(target, prop, target);
			if (role === "omp.model-hub" && prop === "entries" && Array.isArray(value)) {
				let next: unknown[] | undefined;
				for (let index = 0; index < value.length; index++) {
					const entry = value[index];
					if (!entry || typeof entry.label !== "string" || (entry.kind !== "all" && entry.kind !== "recent" && entry.kind !== "roles")) continue;
					const label = translateGlobal(entry.label, true);
					if (label !== entry.label) {
						next ??= value.slice();
						next[index] = { ...entry, label };
					}
				}
				return next ?? value;
			}
			if (role === "omp.context") {
				if (prop === "rows" && Array.isArray(value)) {
					return value.map(row => {
						if (!row || typeof row.label !== "string") return row;
						const next = translateContextText(row.label);
						return next === row.label ? row : { ...row, label: next };
					});
				}
				if (prop === "notes" && Array.isArray(value)) return value.map(note => typeof note === "string" ? translateContextText(note) : note);
				if (prop === "modelLabel" && typeof value === "string") return translateContextText(value);
				if (prop === "category" && value && typeof value.label === "string") {
					const next = translateContextText(value.label);
					return next === value.label ? value : { ...value, label: next };
				}
				if (prop === "summary" && typeof value === "function") return (...args: unknown[]) => {
					const lines = value.apply(target, args);
					return Array.isArray(lines) ? lines.map(line => typeof line === "string" ? translateContextText(line) : line) : lines;
				};
			}
			return typeof value === "function" && !("peek" in value) ? value.bind(target) : value;
		},
		set: (target, prop, value) => Reflect.set(target, prop, value, target),
	});
	displayModelCache.set(real, { role, proxy });
	return proxy;
}

const EDITOR_MODE_MAP: Readonly<Record<string, string>> = {
	NORMAL: "普通", INSERT: "插入", VISUAL: "可视", "V-LINE": "行可视", REPLACE: "替换",
};

function wrapPlaceholderOnly(node: UiNodeLike): UiNodeLike {
	const real = unwrapNode(node);
	const cached = placeholderProxyCache.get(real);
	if (cached) return cached;
	const proxy = createNodeProxy(real, { props: () => {
		const original = real.props();
		if (!isEnabled() || !original || typeof original !== "object") return original;
		const rec = original as Record<string, unknown>;
		let clone: Record<string, unknown> | undefined;
		const placeholder = translateDisplay(rec.placeholder);
		if (placeholder !== rec.placeholder) (clone ??= { ...rec }).placeholder = placeholder;
		if (typeof rec.ghost === "string" && rec.ghost) {
			const match = rec.ghost.match(/^(\s*)(.+?)(\s+)(\d+)\s+more(\s*)$/);
			if (match) (clone ??= { ...rec }).ghost = `${match[1]}${match[2]}${match[3]}还有 ${match[4]} 项${match[5]}`;
		}
		if (typeof rec.mode === "string" && Object.hasOwn(EDITOR_MODE_MAP, rec.mode)) (clone ??= { ...rec }).mode = EDITOR_MODE_MAP[rec.mode];
		if (rec.term && typeof rec.term === "object") {
			const term = rec.term as Record<string, unknown>;
			const translated = translateDisplay(term.placeholder);
			let nextTerm: Record<string, unknown> | undefined;
			if (translated !== term.placeholder) nextTerm = { ...term, placeholder: translated };
			if (Array.isArray(term.decor) && term.decor.length > 0) {
				let changed = false;
				const decor = term.decor.map(item => {
					if (!item || typeof item !== "object" || typeof item.label !== "string" || !/^Queueing\s+/.test(item.label)) return item;
					changed = true;
					return { ...item, label: item.label.replace(/^Queueing\s+/, "排队中 ") };
				});
				if (changed) (nextTerm ??= { ...term }).decor = decor;
			}
			if (nextTerm) (clone ??= { ...rec }).term = nextTerm;
		}
		return clone ?? original;
	} });
	placeholderProxyCache.set(real, proxy);
	return proxy;
}

function wrapAutocompleteSubtree(node: UiNodeLike): UiNodeLike {
	const real = unwrapNode(node);
	let role: string | undefined;
	try { role = hostPaint?.roleOf(real); } catch { return real; }
	if (Object.hasOwn(SKIP_KINDS, real.kind) || isProtectedRole(role)) return real;
	if (real.kind === "item") return wrapNode(real, "item", "omp.autocomplete.item");
	const cached = autocompleteProxyCache.get(real);
	if (cached) return cached;
	const proxy = createNodeProxy(real, {
		children: () => isEnabled() ? real.children().map(child => wrapAutocompleteSubtree(child)) : real.children(),
	});
	autocompleteProxyCache.set(real, proxy);
	return proxy;
}

function wrapNode(node: UiNodeLike, kind: string, role: string | undefined): UiNodeLike {
	const real = unwrapNode(node);
	const cached = nodeProxyCache.get(real);
	if (cached?.kind === kind && cached.role === role) return cached.proxy;
	const proxy = createNodeProxy(real, {
		props: () => {
			const original = real.props();
			if (!isEnabled() || !original || typeof original !== "object") return original;
			const rec = original as Record<string, unknown>;
			const term = rec.term && typeof rec.term === "object" ? rec.term as Record<string, unknown> : undefined;
			if (role === "omp.working") {
				if (typeof term?.message !== "function") return original;
				const message = term.message;
				return { ...rec, term: { ...term, message: (...args: unknown[]) => translateWorkingMessage(message.apply(term, args)) } };
			}
			if (kind === "shimmer" || role === "omp.working.label") {
				if (role === "omp.welcome.new" && rec.text === "New") return { ...rec, text: "新!" };
				if (typeof rec.text === "string") {
					const text = translateWorkingMessage(rec.text);
					if (text !== rec.text) return { ...rec, text };
				}
				if (Array.isArray(rec.spans) && rec.spans.length === 1) {
					const first = rec.spans[0];
					if (first && typeof first === "object" && typeof first.t === "string") {
						const text = translateWorkingMessage(first.t);
						if (text !== first.t) return { ...rec, spans: [{ ...first, t: text }] };
					}
				}
				return original;
			}
			if (role === "omp.context" && term?.model && typeof term.model === "object") {
				const model = wrapDisplayModel(term.model, role);
				const restInput = { ...rec, term: { ...term, model: undefined } };
				const rest = translateObject(restInput, role, kind, 0) as Record<string, unknown>;
				if (model === term.model && rest === restInput) return original;
				return { ...rest, term: { ...(rest.term as Record<string, unknown> | undefined), model } };
			}
			if (role === "omp.model-hub" && term?.hub && typeof term.hub === "object") {
				const hub = wrapDisplayModel(term.hub, role);
				const restInput = { ...rec, term: { ...term, hub: undefined } };
				const rest = translateObject(restInput, role, kind, 0) as Record<string, unknown>;
				if (hub === term.hub && rest === restInput) return original;
				return { ...rest, term: { ...(rest.term as Record<string, unknown> | undefined), hub } };
			}
			if (role === "omp.errorBanner" && typeof term?.message === "string") {
				const message = translateErrorText(term.message);
				const restInput = { ...rec, term: { ...term, message: undefined } };
				const rest = translateObject(restInput, role, kind, 0) as Record<string, unknown>;
				if (message === term.message && rest === restInput) return original;
				const nextTerm = { ...(rest.term as Record<string, unknown> | undefined), message };
				return { ...rest, term: nextTerm };
			}
			if (isToolPostProcess(kind, role)) return original;
			const translated = translateObject(rec, role, kind, 0);
			return kind === "prefs" && translated && typeof translated === "object"
				? decoratePrefsValues(translated as Record<string, unknown>) : translated;
		},
		children: role === "omp.autocomplete"
			? () => isEnabled() ? real.children().map(child => wrapAutocompleteSubtree(child)) : real.children()
			: undefined,
	});
	nodeProxyCache.set(real, { kind, role, proxy });
	return proxy;
}

function mapRows(block: BlockLike, translate: (row: string) => string): BlockLike {
	if (!block || !Array.isArray(block.rows) || block.rows.length === 0) return block;
	let next: string[] | undefined;
	for (let i = 0; i < block.rows.length; i++) {
		const row = block.rows[i]!;
		const translated = typeof row === "string" ? translate(row) : row;
		if (translated !== row) {
			if (!next) next = block.rows.slice();
			next[i] = translated;
		}
	}
	return next ? { ...block, rows: next } : block;
}

function makeWrapper(original: PainterFn, kind: string, fixedRole?: string): PainterFn {
	if (wrappedFns.has(original)) return original;
	const wrapped: PainterFn = (node, cx) => {
		if (!isEnabled() || !hostPaint) return original(node, cx);
		maybeWrapLazyRoles();
		const real = unwrapNode(node);
		const inherited: RenderScope = renderScopes[renderScopes.length - 1] ?? "none";
		let role: string | undefined;
		let roleUnavailable = false;
		try {
			role = hostPaint.roleOf(real) ?? fixedRole;
		} catch (error) {
			roleUnavailable = true;
			reportError(`无法读取节点角色：${String(error)}`);
		}
		const assistant = role === "omp.assistant" || role?.startsWith("omp.assistant.");
		const assistantRoot = kind === "col" && (role === "omp.assistant" || role === "omp.assistant.rewound");
		const recap = role === "omp.recap" || role?.startsWith("omp.recap.");
		const isContentContainer = isContentRole(role);
		const isStrictNode = roleUnavailable || Object.hasOwn(SKIP_KINDS, kind) || (isProtectedRole(role) && !isContentContainer);
		const nextScope: RenderScope = inherited === "strict" || isStrictNode
			? "strict"
			: inherited === "content" || isContentContainer
				? "content"
				: "none";
		renderScopes.push(nextScope);
		try {
			// strict 保护作用域（代码/差异/JSON/密钥/日志等）始终冻结全部后代。
			if (inherited === "strict" || isStrictNode) return unwrapBlockHits(original(real, cx));
			// content 作用域（助手/用户/回顾）保护正文与文本节点，但放行明确的界面控件。
			if (inherited === "content" && !Object.hasOwn(CONTENT_CONTROL_KINDS, kind)) {
				return unwrapBlockHits(original(real, cx));
			}
			if (assistant) {
				let hasRequestChild = false;
				let hasRequestMarker = false;
				let hasUsageTextSlot = false;
				if (assistantRoot) {
					try {
						for (const child of real.children()) {
							let cprops: unknown;
							try { cprops = child.props(); } catch { continue; }
							if (!cprops || typeof cprops !== "object") continue;
							const crole = "role" in cprops ? (cprops as { role?: unknown }).role : undefined;
							if (crole === "omp.marker.request") hasRequestMarker = true;
							else if (crole === "omp.assistant.request") hasRequestChild = true;
							else if (crole === "omp.turn.usage") {
								try {
									if (child.children().some(slot => slot.kind === "text" && slot.key?.() === "text")) {
										hasUsageTextSlot = true;
									}
								} catch { /* ignore */ }
							}
						}
					} catch { /* ignore */ }
				}
				const options = assistantRoot
					? { structuredRequest: hasRequestChild && !hasRequestMarker, structuredUsage: hasUsageTextSlot }
					: undefined;
				const block = unwrapBlockHits(assistantRoot
					? original(wrapAssistantRoot(real), wrapContext(cx))
					: original(real, cx));
				return mapRows(block, row => postProcessAssistantMetaRow(row, options, cx.width));
			}
			if (recap) return mapRows(unwrapBlockHits(original(real, cx)), row => postProcessRecapRow(row));
			if (isContentContainer && !Object.hasOwn(CONTENT_CONTROL_KINDS, kind)) {
				return unwrapBlockHits(original(real, cx));
			}
			const displayNode = kind === "editor" || kind === "input" ? wrapPlaceholderOnly(real) : wrapNode(real, kind, role);
			const block = unwrapBlockHits(original(displayNode, wrapContext(cx)));
			if (kind === "editor" || kind === "input") return block;
			if (isToolPostProcess(kind, role)) return mapRows(block, row => postProcessToolRow(row, cx.width));
			let translated = shouldPostProcess(kind, role) ? mapRows(block, row => postProcessChromeRow(row, cx.width, role)) : block;
			if (kind === "canvas" && !role) translated = mapRows(translated, row => postProcessMcpCanvasRow(row, cx.width));
			return translated;
		} finally {
			renderScopes.pop();
		}
	};
	wrappedFns.add(wrapped);
	return wrapped;
}

function readRoleRegistrations(): ReadonlyMap<string, number> | null {
	if (!hostPaint) return null;
	try {
		const registrations = hostPaint.rolePainterRegistrations();
		if (!registrations || typeof registrations.values !== "function" || typeof registrations[Symbol.iterator] !== "function") {
			reportError("宿主角色注册表格式无效");
			return null;
		}
		return registrations;
	} catch (error) {
		reportError(`无法读取宿主角色注册表：${String(error)}`);
		return null;
	}
}

function sumRoleCounts(registrations: ReadonlyMap<string, number>): number {
	let total = 0;
	for (const count of registrations.values()) total += count;
	return total;
}

function maybeWrapLazyRoles(): void {
	const now = Date.now();
	if (now < nextRoleScanAt) return;
	nextRoleScanAt = now + ROLE_SCAN_INTERVAL_MS;
	const registrations = readRoleRegistrations();
	if (registrations && sumRoleCounts(registrations) !== lastRoleTotal) installRoleWrappers(registrations);
}

function installKindWrappers(): number {
	if (!hostPaint) return 0;
	let count = 0;
	for (const kind of ALL_KINDS) {
		try {
			const probe: UiNodeLike = { kind, props: () => ({}), children: () => [] };
			const original = hostPaint.painterFor(probe);
			if (typeof original !== "function" || wrappedFns.has(original)) continue;
			hostPaint.definePainter(kind, makeWrapper(original, kind));
			count++;
		} catch (error) {
			reportError(`无法包装 ${kind} 绘制器：${String(error)}`);
		}
	}
	wrappedKindCount += count;
	return count;
}

function installRoleWrappers(registrations = readRoleRegistrations()): number {
	if (!hostPaint || !registrations) return 0;
	let count = 0;
	let failed = false;
	for (const [key] of registrations) {
		const pipe = key.indexOf("|");
		if (pipe < 0) continue;
		const kind = key.slice(0, pipe);
		const rawRole = key.slice(pipe + 1);
		const prefix = rawRole.endsWith(".*");
		const role = prefix ? rawRole.slice(0, -2) : rawRole;
		try {
			const probe: UiNodeLike = { kind, props: () => ({ role: prefix ? `${role}.__omp_i18n__` : role }), children: () => [] };
			const original = hostPaint.painterFor(probe);
			if (typeof original !== "function" || wrappedFns.has(original)) continue;
			hostPaint.defineRolePainter(kind, role, makeWrapper(original, kind, prefix ? undefined : role), prefix ? { prefix: true } : undefined);
			wrappedRoleKeys.add(key);
			count++;
		} catch (error) {
			failed = true;
			reportError(`无法包装角色 ${key}：${String(error)}`);
		}
	}
	const after = readRoleRegistrations();
	if (after && !failed) lastRoleTotal = sumRoleCounts(after);
	return count;
}

/** 显式安装始终立即扫描；渲染期间的懒扫描仅按短时间窗口执行。 */
export function installPainterHooks(): { kinds: number; roles: number; totalKinds: number; totalRoles: number } {
	const kinds = installKindWrappers();
	const roles = installRoleWrappers();
	nextRoleScanAt = Date.now() + ROLE_SCAN_INTERVAL_MS;
	return { kinds, roles, totalKinds: wrappedKindCount, totalRoles: wrappedRoleKeys.size };
}

export function getHookStats() {
	const registrations = readRoleRegistrations();
	return {
		wrappedKinds: wrappedKindCount,
		wrappedRoles: wrappedRoleKeys.size,
		registeredRoles: registrations?.size ?? 0,
		errors: [...hookErrors],
	};
}
