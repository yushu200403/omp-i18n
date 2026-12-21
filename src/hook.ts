/**
 * Runtime painter interceptor for @oh-my-pi/pi-tui/term/paint.
 *
 * Wraps every registered kind painter and role painter in the host singleton module:
 * - Translates structured `UiNode` props BEFORE the original painter computes widths,
 *   wrapping, truncation, padding, and borders — preventing CJK double-width misalignment.
 * - Preserves `UiNode` identity (via lightweight `Object.create(node)` proxy) so focus,
 *   hover, hit-testing, and reactive subscriptions remain untouched.
 * - Strictly skips code, diff, json, markdown, editor, input, and user/assistant content
 *   nodes so actual code, prompts, and LLM outputs are never modified.
 * - Lazily wraps newly registered role painters whenever `rolePainterRegistrations().size` grows.
 */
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

export function setPaintApi(api: PaintApi): void {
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

/** Kinds holding user data, code, diffs, or LLM output — never mutate their text/value. */
const SKIP_KINDS = new Set<string>([
	"code", "diff", "json", "md", "image", "chart", "web", "icon", "kbd", "spacer", "elapsed",
]);

/** Input field kinds: NEVER mutate `text`/`value`, ONLY translate `placeholder` / `term.placeholder`. */
const PLACEHOLDER_ONLY_KINDS = new Set<string>(["editor", "input"]);

/** Role prefixes holding user prompts, assistant replies, or raw tool outputs. */
const SKIP_ROLE_PREFIXES = [
	"omp.assistant",
	"omp.user",
	"omp.figure.code",
	"omp.app.git.diff",
	"omp.app.git.subject",
	"omp.app.git.body",
	"omp.app.git.message",
	"omp.app.git.summary",
	"omp.app.git.path",
	"omp.secret-paste.value",
	"omp.ps.logs",
	"omp.debug.stream",
	"omp.approval.code",
	"omp.approval.shell",
	"omp.approval.cmd",
	"omp.approval.ps1",
	"omp.tool.spotlight",
	"omp.tool.code",
];

/** Role prefixes where hardcoded chrome strings inside painters benefit from ANSI-safe post-pass. */
const CHROME_POSTPASS_KINDS = new Set<string>(["prefs", "picker", "menu", "toast", "tabs", "buttons"]);
const CHROME_POSTPASS_ROLES = [
	"omp.welcome",
	"omp.overlay",
	"omp.prefs",
	"omp.picker",
	"omp.model-hub",
	"omp.model-picker",
	"omp.model-browser",
	"omp.hub",
	"omp.agents",
	"omp.agent-hub",
	"omp.sessions",
	"omp.tree",
	"omp.history",
	"omp.rewind",
	"omp.copy",
	"omp.jobs",
	"omp.oauth",
	"omp.link-browser",
	"omp.panel",
	"omp.dialog",
	"omp.form",
	"omp.app",
	"omp.setup",
	"omp.status",
	"omp.footer",
	"omp.dock",
	"omp.approval",
	"omp.ask",
	"omp.btw",
	"omp.cleanse",
	"omp.context",
	"omp.extensions",
	"omp.mcp",
	"omp.move",
	"omp.pause",
	"omp.plan",
	"omp.pty",
	"omp.report",
	"omp.session-info",
	"omp.usage",
	"omp.errorBanner",
	"omp.error-banner",
	"omp.hint.retry",
	"omp.hud",
	"omp.queue",
	"omp.activity",
	"omp.statsNotice",
	"omp.track",
	"omp.advisor",
	"omp.advisor-config",
	"omp.hook.loader",
	"omp.hook-input",
	"omp.hook-editor",
	"omp.hook-select",
	"omp.composer.chip",
	"omp.composer.chips",
	"omp.composer.context",
	"omp.composer.usage",
	"omp.composer.send",
	"omp.composer.mode",
	"omp.composer.focus",
	"omp.composer.crumb",
	"omp.composer.exit",
	"omp.composer.to",
	"omp.planSave",
	"omp.planReview",
	"omp.review",
	"omp.mcpAdd",
	"omp.mcpAddWizard",
	"omp.annotationReview",
	"omp.login",
	"omp.info",
	"omp.custom.delegation",
	"omp.fireworks",
	"omp.notice",
	"omp.divider",
	"omp.marker",
	"omp.changelog",
	"omp.diagnostics",
	"omp.skill",
	"omp.status-block",
	"omp.toast",
	"omp.widget",
	"omp.spotlight",
	"omp.preview",
	"omp.figure.pending",
	"omp.transcript.browser",
	"omp.autoresearch",
	"omp.collab.qrcode",
	"omp.tray",
	"omp.tan",
	"omp.agent",
	"omp.job",
	"omp.fleet",
	"omp.tape",
	"omp.debug.bar",
	"omp.viewer.frame",
	"omp.ps.processes",
	"omp.ps.info",
	"omp.select",
	"omp.hotkeys",
	"omp.secret-paste",
	"omp.provider-icon",
	"omp.actions",
	"omp.btn",
	"omp.field",
	"omp.loader",
	"omp.settings",
	"omp.sheet.bare",
	"omp.sheet.head",
	"omp.stats",
	"omp.btw.aside",
	"omp.compaction",
	"omp.handoff",
	"omp.branch",
	"omp.task.context",
	"omp.embed",
];

/** Tool kinds/roles processed via the surgical `postProcessToolRow` (never mutates code/diff/stdout bodies). */
function isToolPostProcess(kind: string, role: string | undefined): boolean {
	if (kind === "tool") return true;
	if (!role) return false;
	return (
		role === "omp.tool" ||
		role === "omp.bash" ||
		role === "omp.eval" ||
		role === "omp.tool.elided" ||
		role === "omp.task.nested" ||
		(role.startsWith("omp.tool.") && !role.startsWith("omp.tool.spotlight") && !role.startsWith("omp.tool.code"))
	);
}

/** Keys inside UI node props that carry user-visible text (never ids, keys, hrefs, paths, commands). */
const TEXT_KEYS = new Set<string>([
	"label", "title", "head", "header", "desc", "description", "detail", "hint",
	"placeholder", "empty", "summary", "footer", "note", "warning", "message",
	"caption", "subtitle", "sub", "badge", "tooltip", "confirmLabel", "cancelLabel",
	"okLabel", "defaultLabel", "disabled", "lead", "body", "prompt", "status",
	"emptyText", "loadingText", "errorText", "searchPlaceholder", "headerTitle",
	"tabLabel", "sectionTitle", "tip", "aria", "noun", "heading", "copy",
	"sideLabel", "step",
]);

/** Keys whose value may be a short enum/word like "on", "off", "auto", "default". */
const SHORT_VALUE_KEYS = new Set<string>(["label", "badge", "status", "defaultLabel"]);

/** Structural container keys inside props to recurse into. */
const NESTED_KEYS = new Set<string>([
	"items", "rows", "sections", "pages", "tabs", "buttons", "options", "controls",
	"groups", "actions", "choices", "fields", "entries", "columns", "cols", "cells",
	"blocks", "control", "term", "line", "lines", "meta", "spans", "pieces", "text",
	"parts", "marks", "menu", "hovercard", "level", "hints", "facts", "details",
	"slider", "confirm", "rename", "field", "badges", "flags", "sidebar",
]);

/** Skip translating raw props of plain `text` / `row` / `col` only when clearly user/assistant content. */
function isSkippedRole(role: string | undefined): boolean {
	if (!role) return false;
	for (const prefix of SKIP_ROLE_PREFIXES) {
		if (role === prefix || role.startsWith(prefix + ".")) return true;
	}
	return false;
}

function shouldPostProcess(kind: string, role: string | undefined): boolean {
	// NEVER run post-pass on autocomplete popups, mention pickers, or command `item` nodes!
	// Those rows contain command/subcommand/path/tool names; only their `detail`/`description`
	// props are translated in the pre-pass.
	if (kind === "item" || kind === "shimmer") return false;
	// NEVER run post-pass on the live shimmering working row or its activity/status wrappers!
	// `paintWorking` inserts sliding ANSI shimmer runs (20 cells/sec); post-processing those
	// ANSI-split slices causes words to flicker between Chinese and English frame by frame.
	if (
		role === "omp.working" ||
		role?.startsWith("omp.working.") ||
		role === "omp.hud.activity" ||
		role === "omp.hud.status"
	) {
		return false;
	}
	if (
		role === "omp.autocomplete" ||
		role?.startsWith("omp.autocomplete.") ||
		role === "omp.mention-picker" ||
		role?.startsWith("omp.mention-picker.")
	) {
		return false;
	}
	if (isSkippedRole(role) || role === "omp.app.screen" || role === "omp.debug.block") {
		return false;
	}
	if (CHROME_POSTPASS_KINDS.has(kind)) return true;
	if (!role) return false;
	for (const prefix of CHROME_POSTPASS_ROLES) {
		if (role === prefix || role.startsWith(prefix + ".")) return true;
	}
	return false;
}

/**
 * Exact case-sensitive allowlist of `#` prompt-action labels (`autocomplete/prompt-actions.ts`).
 * Unlike slash commands, `@` mentions, or file paths, these are pure UI action labels;
 * their `value` / `key` stays untouched so selection and execution remain 100% native.
 */
const AUTOCOMPLETE_ACTION_LABELS = new Set<string>([
	"Copy current line",
	"Copy whole prompt",
	"Undo",
	"Move cursor to message end",
	"Move cursor to message start",
	"Move cursor to line start",
	"Move cursor to line end",
]);

function translateAutocompleteActionLabel(val: unknown): unknown {
	if (typeof val === "string") {
		return AUTOCOMPLETE_ACTION_LABELS.has(val) ? translateGlobal(val, false) : val;
	}
	if (Array.isArray(val) && val.length > 0) {
		let plain = "";
		for (const el of val) {
			if (typeof el === "string") plain += el;
			else if (el && typeof el === "object" && typeof (el as { t?: unknown }).t === "string") {
				plain += (el as { t: string }).t;
			} else {
				return val;
			}
		}
		if (AUTOCOMPLETE_ACTION_LABELS.has(plain)) {
			const zh = translateGlobal(plain, false);
			if (zh !== plain) return [{ t: zh }];
		}
	}
	return val;
}

function translateField(
	key: string,
	val: unknown,
	role: string | undefined,
	kind: string,
	depth: number,
	seen: WeakMap<object, unknown>,
): unknown {
	if (val === null || val === undefined) return val;

	// Welcome tip special case (supports plain string, `[NO-TERN]`, `[NEW]`, expanded key glyphs, and `[label](url)` links)
	if (key === "tip" && (role === "omp.welcome" || role?.startsWith("omp.welcome."))) {
		return translateTipValue(val);
	}

	// NEVER translate command names / mention names / file paths in autocomplete or `item` nodes!
	// Only the explicit `#` prompt-action UI labels are translated; right-hand `detail`/`description` still translate.
	if (key === "label" && (kind === "item" || role === "omp.autocomplete" || role?.startsWith("omp.autocomplete."))) {
		return translateAutocompleteActionLabel(val);
	}

	// Only translate `value` inside settings rows when it's a known short boolean/enum string
	if (key === "value") {
		if (typeof val === "string" && val.length <= 24) {
			return translateGlobal(val, false);
		}
		return val;
	}

	// TspText (string or TspSpan[])
	if (typeof val === "string") {
		const allowLower = SHORT_VALUE_KEYS.has(key) || kind === "prefs" || kind === "tabs" || kind === "badge";
		return translateGlobal(val, allowLower);
	}

	if (Array.isArray(val)) {
		// Check if array is TspSpan[] (elements are strings or { t, s?, href? })
		if (val.length > 0 && val.every(el => typeof el === "string" || (el && typeof el === "object" && "t" in el))) {
			if (key === "tip") return translateTipValue(val);
			return translateTspText(val);
		}
		let changed = false;
		const next = val.map(el => {
			const t = translateObject(el, role, kind, depth + 1, seen);
			if (t !== el) changed = true;
			return t;
		});
		return changed ? next : val;
	}

	if (typeof val === "object") {
		return translateObject(val, role, kind, depth + 1, seen);
	}

	return val;
}

function translateObject(
	obj: unknown,
	role: string | undefined,
	kind: string,
	depth: number,
	seen: WeakMap<object, unknown> = new WeakMap(),
): unknown {
	if (!obj || typeof obj !== "object" || depth > 5) return obj;
	if (seen.has(obj)) return seen.get(obj);
	if (Array.isArray(obj)) {
		seen.set(obj, obj);
		let changed = false;
		const next = obj.map(item => {
			const t = translateObject(item, role, kind, depth + 1, seen);
			if (t !== item) changed = true;
			return t;
		});
		const out = changed ? next : obj;
		seen.set(obj, out);
		return out;
	}

	// Do not clone class instances, UiNodes, Signals, Maps, Sets, RegExps, Errors
	const proto = Object.getPrototypeOf(obj);
	if (proto !== Object.prototype && proto !== null) return obj;
	seen.set(obj, obj);

	const rec = obj as Record<string, unknown>;
	let clone: Record<string, unknown> | null = null;

	for (const key of Object.keys(rec)) {
		// Never touch functional/identity/styling keys
		if (
			key === "id" || key === "key" || key === "href" || key === "url" ||
			key === "path" || key === "file" || key === "cmd" || key === "command" ||
			key === "query" || key === "cursor" || key === "selected" || key === "active" ||
			key === "icon" || key === "role" || key === "color" || key === "tone" ||
			key === "style" || key === "s" || key === "type" ||
			key === "kind" || key === "act" || key === "name" || key === "code" ||
			key === "raw" || key === "source" || key === "glyph" || key === "anchor" ||
			key === "node" || key === "onMouse" || key === "paint"
		) {
			continue;
		}
		// Only translate `k`/`v` inside `<kv>` display rows (never prefs control discriminators `k: "switch"`).
		if (key === "k" && kind !== "kv") continue;
		if (key === "v" && kind !== "kv") continue;

		// Skip `value` unless inside a settings/prefs/panel-settings object
		if (key === "value" && kind !== "prefs" && !(role?.includes("settings") || role?.includes("prefs"))) {
			continue;
		}

		// NEVER translate command/item labels inside autocomplete popups (except exact `#` prompt-action labels)
		if (key === "label" && (kind === "item" || role === "omp.autocomplete" || role?.startsWith("omp.autocomplete."))) {
			const origLabel = rec[key];
			const nextLabel = translateAutocompleteActionLabel(origLabel);
			if (nextLabel !== origLabel) {
				if (!clone) clone = { ...rec };
				clone[key] = nextLabel;
			}
			continue;
		}

		const orig = rec[key];
		let next = orig;

		if (key === "spans" && Array.isArray(orig)) {
			next = role === "omp.welcome.tip-text" ? translateTipValue(orig) : translateTspText(orig);
		} else if (key === "pieces" && Array.isArray(orig) && (role === "omp.status" || role?.startsWith("omp.status."))) {
			next = translatePiecesArray(orig);
		} else if ((key === "k" || key === "v") && kind === "kv") {
			next = typeof orig === "string" ? translateGlobal(orig, false) : translateTspText(orig);
		} else if (key === "action" && role === "omp.copy") {
			next = typeof orig === "string" ? translateGlobal(orig, false) : translateTspText(orig);
		} else if (key === "line" && typeof orig === "string" && (role === "omp.widget.line" || role?.startsWith("omp.notice"))) {
			next = translateGlobal(orig, false);
		} else if (key === "meta" && typeof orig === "string") {
			next = translateGlobal(orig, false);
		} else if (key === "text" && (TEXT_KEYS.has(key) || kind === "text" || kind === "button" || kind === "badge" || kind === "toast" || kind === "status" || kind === "menu" || kind === "section" || kind === "card" || role === "omp.welcome" || role === "omp.welcome.tip-text")) {
			next =
				role === "omp.welcome.tip-text"
					? translateTipValue(orig)
					: typeof orig === "string"
						? translateGlobal(orig, kind === "tabs" || kind === "badge")
						: translateTspText(orig);
		} else if (TEXT_KEYS.has(key)) {
			next = translateField(key, orig, role, kind, depth, seen);
		} else if (key === "options" && orig && typeof orig === "object" && !Array.isArray(orig)) {
			// Map of itemId -> { label, detail } (e.g. picker `rows` / `options` map)
			next = translateRecordValues(orig as Record<string, unknown>, role, kind, depth + 1, seen);
		} else if (key === "term" && orig && typeof orig === "object") {
			next = translateObject(orig, role, kind, depth + 1, seen);
		} else if (key === "control" && orig && typeof orig === "object") {
			next = translateObject(orig, role, kind, depth + 1, seen);
		} else if (NESTED_KEYS.has(key) && orig && typeof orig === "object") {
			next = translateObject(orig, role, kind, depth + 1, seen);
		}

		if (next !== orig) {
			if (!clone) clone = { ...rec };
			clone[key] = next;
		}
	}

	const result = clone ?? obj;
	seen.set(obj, result);
	return result;
}

function translateRecordValues(
	rec: Record<string, unknown>,
	role: string | undefined,
	kind: string,
	depth: number,
	seen: WeakMap<object, unknown> = new WeakMap(),
): Record<string, unknown> {
	let clone: Record<string, unknown> | null = null;
	for (const k of Object.keys(rec)) {
		const orig = rec[k];
		const next = translateObject(orig, role, kind, depth + 1, seen);
		if (next !== orig) {
			if (!clone) clone = { ...rec };
			clone[k] = next;
		}
	}
	return clone ?? rec;
}

/**
 * Inject localized display strings into `prefs` `term.values` for switch/enum controls
 * (e.g. `true` -> `开`, `false` -> `关`, `dark` -> `深色`) without mutating `control.on` / `control.value`.
 */
function decoratePrefsValues(props: Record<string, unknown>): Record<string, unknown> {
	const sections = props.sections;
	if (!Array.isArray(sections)) return props;

	const origTerm = (props.term && typeof props.term === "object" ? props.term : {}) as Record<string, unknown>;
	const origValues = (origTerm.values && typeof origTerm.values === "object" ? origTerm.values : {}) as Record<
		string,
		string
	>;
	const nextValues: Record<string, string> = { ...origValues };
	let added = false;

	for (const sec of sections) {
		if (!sec || typeof sec !== "object") continue;
		const rows = (sec as { rows?: unknown }).rows;
		if (!Array.isArray(rows)) continue;
		for (const row of rows) {
			if (!row || typeof row !== "object") continue;
			const r = row as { id?: string; control?: { k?: string; on?: boolean; value?: unknown; ordered?: boolean } };
			if (!r.id || !r.control) continue;
			if (r.id in origValues) {
				const ov = origValues[r.id];
				if (typeof ov === "string") {
					const tv = translateGlobal(ov, true);
					if (tv !== ov) {
						nextValues[r.id] = tv;
						added = true;
					}
				}
				continue;
			}
			if (r.control.k === "switch" && typeof r.control.on === "boolean") {
				nextValues[r.id] = r.control.on ? "开" : "关";
				added = true;
			} else if (r.control.k === "choice" && typeof r.control.value === "string") {
				const tv = translateGlobal(r.control.value, true);
				if (tv !== r.control.value) {
					nextValues[r.id] = tv;
					added = true;
				}
			}
		}
	}

	if (!added) return props;
	return { ...props, term: { ...origTerm, values: nextValues } };
}

/**
 * Display-only `Proxy` for `/context`'s `ContextViewerModel`.
 * Translates `rows[].label`, `notes[]`, `summary()`, `modelLabel`, and `category.label`
 * BEFORE `paintContext()` wraps notes, measures CJK legend columns, or truncates titles.
 * Uses `Proxy` (not `Object.create`) so `#private` class fields (like `#nativeScroll`)
 * keep working without `TypeError`. Never mutates the real model or `data.categories` identities.
 */
/** Translate `LookPiece[]` (`term.pieces`) inside `omp.status.*`, skipping bare identifiers (branch/repo/model names). */
function translatePiecesArray(arr: readonly unknown[]): unknown {
	let changed = false;
	const isBareIdent = (s: string) => /^[a-z0-9_]+$/.test(s);
	const next = arr.map(el => {
		if (!el || typeof el !== "object") return el;
		const rec = el as Record<string, unknown>;
		let clone: Record<string, unknown> | null = null;
		if (typeof rec.t === "string" && !isBareIdent(rec.t)) {
			const nt = translateGlobal(rec.t, false);
			if (nt !== rec.t) {
				clone = { ...rec, t: nt };
			}
		}
		if (typeof rec.else === "string" && !isBareIdent(rec.else)) {
			const ne = translateGlobal(rec.else, false);
			if (ne !== rec.else) {
				if (!clone) clone = { ...rec };
				clone.else = ne;
			}
		}
		if (clone) changed = true;
		return clone ?? el;
	});
	return changed ? next : arr;
}

const contextModelCache = new WeakMap<object, object>();
const nodeProxyCache = new WeakMap<UiNodeLike, { kind: string; role: string | undefined; proxy: UiNodeLike }>();
const placeholderProxyCache = new WeakMap<UiNodeLike, UiNodeLike>();
const acSubtreeCache = new WeakMap<UiNodeLike, UiNodeLike>();
const proxyToReal = new WeakMap<UiNodeLike, UiNodeLike>();
const skippedSubtreeNodes = new WeakSet<UiNodeLike>();

function unwrapNode(node: UiNodeLike): UiNodeLike {
	return proxyToReal.get(node) ?? node;
}

function isDeepSkipRole(role: string | undefined): boolean {
	if (!role) return false;
	return (
		role === "omp.secret-paste.value" ||
		role.startsWith("omp.secret-paste.value.") ||
		role === "omp.approval.code" ||
		role.startsWith("omp.approval.code.") ||
		role === "omp.approval.shell" ||
		role === "omp.approval.cmd"
	);
}

function createNodeProxy(
	node: UiNodeLike,
	overrides: { props?: () => unknown; children?: () => UiNodeLike[] },
): UiNodeLike {
	const real = unwrapNode(node);
	const proxy = new Proxy(real, {
		get(target, prop, _receiver) {
			if (prop === "props" && overrides.props) return overrides.props;
			if (prop === "children" && overrides.children) return overrides.children;
			const val = Reflect.get(target, prop, target);
			return typeof val === "function" && !("peek" in val) ? val.bind(target) : val;
		},
		set(target, prop, value, _receiver) {
			return Reflect.set(target, prop, value, target);
		},
		has(target, prop) {
			return Reflect.has(target, prop);
		},
	});
	proxyToReal.set(proxy, real);
	return proxy;
}

function wrapContext(cx: PaintContextLike, skipSubtree = false): PaintContextLike {
	if (!cx || typeof cx !== "object") return cx;
	return new Proxy(cx, {
		get(target, prop, _receiver) {
			const val = Reflect.get(target, prop, target);
			if (typeof val !== "function") return val;
			if (prop === "focused" || prop === "hovered") {
				return (n: UiNodeLike) => val.call(target, unwrapNode(n));
			}
			if (prop === "paint") {
				return (child: UiNodeLike, ...rest: unknown[]) => {
					const realChild = unwrapNode(child);
					if (skipSubtree) skippedSubtreeNodes.add(realChild);
					return val.call(target, realChild, ...rest);
				};
			}
			return val;
		},
	});
}

function unwrapBlockHits(block: BlockLike): BlockLike {
	const hits = (block as { hits?: unknown } | null | undefined)?.hits;
	if (!Array.isArray(hits) || hits.length === 0) return block;
	let changed = false;
	const nextHits = hits.map(h => {
		if (h && typeof h === "object" && "node" in h) {
			const rawNode = (h as { node: UiNodeLike }).node;
			const real = proxyToReal.get(rawNode);
			if (real) {
				changed = true;
				return { ...(h as Record<string, unknown>), node: real };
			}
		}
		return h;
	});
	return changed ? ({ ...block, hits: nextHits } as BlockLike) : block;
}

function wrapContextModel(real: object): object {
	const cached = contextModelCache.get(real);
	if (cached) return cached;
	const proxy = new Proxy(real, {
		get(target, prop, _receiver) {
			if (prop === "rows") {
				const rows = Reflect.get(target, prop, target);
				if (Array.isArray(rows)) {
					return rows.map((row: Record<string, unknown>) => {
						if (!row || typeof row.label !== "string") return row;
						const next = translateContextText(row.label);
						return next === row.label ? row : { ...row, label: next };
					});
				}
				return rows;
			}
			if (prop === "notes") {
				const notes = Reflect.get(target, prop, target);
				if (Array.isArray(notes)) {
					return notes.map(n => (typeof n === "string" ? translateContextText(n) : n));
				}
				return notes;
			}
			if (prop === "modelLabel") {
				const lbl = Reflect.get(target, prop, target);
				return typeof lbl === "string" ? translateContextText(lbl) : lbl;
			}
			if (prop === "category") {
				const cat = Reflect.get(target, prop, target) as Record<string, unknown> | undefined;
				if (cat && typeof cat.label === "string") {
					const next = translateContextText(cat.label);
					return next === cat.label ? cat : { ...cat, label: next };
				}
				return cat;
			}
			if (prop === "summary") {
				const origSummary = Reflect.get(target, prop, target);
				if (typeof origSummary === "function") {
					return () => {
						const lines = origSummary.call(target);
						return Array.isArray(lines)
							? lines.map(l => (typeof l === "string" ? translateContextText(l) : l))
							: lines;
					};
				}
				return origSummary;
			}
			const val = Reflect.get(target, prop, target);
			return typeof val === "function" && !("peek" in val) ? val.bind(target) : val;
		},
		set(target, prop, value, _receiver) {
			return Reflect.set(target, prop, value, target);
		},
	});
	contextModelCache.set(real, proxy);
	return proxy;
}

const EDITOR_MODE_MAP: Readonly<Record<string, string>> = {
	NORMAL: "普通",
	INSERT: "插入",
	VISUAL: "可视",
	"V-LINE": "行可视",
	REPLACE: "替换",
};

/**
 * Lightweight UiNode proxy preserving original prototype and identity for `key()`, handlers, etc.
 * Translates `props()` on demand. For `omp.autocomplete`, also wraps `list` -> `item` children
 * so `paintPopup` reads translated `term.detail` / `detail` / `label`.
 */
function wrapNode(node: UiNodeLike, kind: string, role: string | undefined): UiNodeLike {
	const realNode = unwrapNode(node);
	const cached = nodeProxyCache.get(realNode);
	if (cached && cached.kind === kind && cached.role === role) return cached.proxy;
	const propsOverride = () => {
		const orig = realNode.props();
		if (!isEnabled() || !orig || typeof orig !== "object") return orig;
		// `omp.working`: wrap `term.message` function so ONLY built-in status strings
		// (e.g. `Working…`, compaction, retry) are translated BEFORE shimmer ANSI slicing.
		// Always return without running `translateObject()` on free-form LLM tool intents.
		if (role === "omp.working") {
			const rec = orig as Record<string, unknown>;
			const term = rec.term as Record<string, unknown> | undefined;
			if (term && typeof term.message === "function") {
				const origMsgFn = term.message as (now: number, keyLabel: (k: string) => string) => string;
				return {
					...rec,
					term: {
						...term,
						message: (now: number, keyLabel: (k: string) => string) => translateWorkingMessage(origMsgFn(now, keyLabel)),
					},
				};
			}
			return orig;
		}
		// Native `<shimmer>` / `omp.working.label`: strict allowlist only, never global dict.
		if (kind === "shimmer" || role === "omp.working.label") {
			const rec = orig as Record<string, unknown>;
			if (role === "omp.welcome.new" && rec.text === "New") {
				return { ...rec, text: "新!" };
			}
			if (typeof rec.text === "string") {
				const nt = translateWorkingMessage(rec.text);
				if (nt !== rec.text) return { ...rec, text: nt };
			}
			if (Array.isArray(rec.spans) && rec.spans.length === 1) {
				const first = rec.spans[0];
				if (first && typeof first === "object" && typeof (first as { t?: unknown }).t === "string") {
					const t = (first as { t: string }).t;
					const next = translateWorkingMessage(t);
					if (next !== t) {
						return { ...rec, spans: [{ ...(first as Record<string, unknown>), t: next }] };
					}
				}
			}
			return orig;
		}
		// `omp.context`: proxy `term.model` so notes/legend/summary/category title translate BEFORE wrapping!
		if (role === "omp.context") {
			const rec = orig as Record<string, unknown>;
			const term = rec.term as Record<string, unknown> | undefined;
			if (term && term.model && typeof term.model === "object") {
				return {
					...rec,
					term: { ...term, model: wrapContextModel(term.model as object) },
				};
			}
		}
		// `omp.errorBanner`: translate `term.message` BEFORE `paintErrorBanner` wraps lines!
		if (role === "omp.errorBanner") {
			const rec = orig as Record<string, unknown>;
			const term = rec.term as Record<string, unknown> | undefined;
			if (term && typeof term.message === "string") {
				const nextMsg = translateErrorText(term.message);
				if (nextMsg !== term.message) {
					return { ...rec, term: { ...term, message: nextMsg } };
				}
			}
		}
		// For `tool` nodes & tool sub-roles, do NOT touch `term` code/output/args/diff payloads — only chrome post-pass runs!
		if (isToolPostProcess(kind, role)) {
			return orig;
		}
		const translated = translateObject(orig, role, kind, 0);
		if (kind === "prefs" && translated && typeof translated === "object") {
			return decoratePrefsValues(translated as Record<string, unknown>);
		}
		return translated;
	};
	const childrenOverride =
		role === "omp.autocomplete"
			? () => {
					const kids = realNode.children();
					if (!isEnabled()) return kids;
					return kids.map(kid => wrapAutocompleteSubtree(kid));
				}
			: undefined;
	const proxy = createNodeProxy(realNode, { props: propsOverride, children: childrenOverride });
	nodeProxyCache.set(realNode, { kind, role, proxy });
	return proxy;
}

function wrapAutocompleteSubtree(node: UiNodeLike): UiNodeLike {
	const realNode = unwrapNode(node);
	if (SKIP_KINDS.has(realNode.kind)) return realNode;
	if (realNode.kind === "item") return wrapNode(realNode, "item", "omp.autocomplete.item");
	const cached = acSubtreeCache.get(realNode);
	if (cached) return cached;
	const proxy = createNodeProxy(realNode, {
		children: () => realNode.children().map(kid => wrapAutocompleteSubtree(kid)),
	});
	acSubtreeCache.set(realNode, proxy);
	return proxy;
}

// ---------------------------------------------------------------------------
// Painter registry wrapping (idempotent, catches lazily registered role painters)
// ---------------------------------------------------------------------------
const wrappedFns = new WeakSet<PainterFn>();
const wrappedRoleKeys = new Set<string>();
let lastRoleTotal = -1;
let wrappedKindCount = 0;

function readRoleRegistrations(): ReadonlyMap<string, number> | null {
	if (!hostPaint || typeof hostPaint.rolePainterRegistrations !== "function") return null;
	try {
		return hostPaint.rolePainterRegistrations();
	} catch {
		return null;
	}
}

function sumRoleCounts(regs: ReadonlyMap<string, number>): number {
	let total = 0;
	for (const count of regs.values()) total += count;
	return total;
}

function wrapPlaceholderOnly(node: UiNodeLike): UiNodeLike {
	const realNode = unwrapNode(node);
	const cached = placeholderProxyCache.get(realNode);
	if (cached) return cached;
	const proxy = createNodeProxy(realNode, {
		props: () => {
			const orig = realNode.props();
			if (!isEnabled() || !orig || typeof orig !== "object") return orig;
			const rec = orig as Record<string, unknown>;
			let clone: Record<string, unknown> | null = null;
			if (rec.placeholder !== undefined && rec.placeholder !== null && rec.placeholder !== "") {
				const nextP =
					typeof rec.placeholder === "string" ? translateGlobal(rec.placeholder) : translateTspText(rec.placeholder);
				if (nextP !== rec.placeholder) {
					clone = { ...rec, placeholder: nextP };
				}
			}
			if (typeof rec.ghost === "string" && rec.ghost) {
				const gm = rec.ghost.match(/^(\s*)(.+?)(\s+)(\d+)\s+more(\s*)$/);
				if (gm) {
					if (!clone) clone = { ...rec };
					clone.ghost = `${gm[1]}${gm[2]}${gm[3]}还有 ${gm[4]} 项${gm[5]}`;
				}
			}
			if (typeof rec.mode === "string" && Object.hasOwn(EDITOR_MODE_MAP, rec.mode)) {
				if (!clone) clone = { ...rec };
				clone.mode = EDITOR_MODE_MAP[rec.mode]!;
			}
			if (rec.term && typeof rec.term === "object") {
				const tRec = rec.term as Record<string, unknown>;
				let tClone: Record<string, unknown> | null = null;
				if (tRec.placeholder !== undefined && tRec.placeholder !== null && tRec.placeholder !== "") {
					const nextTP =
						typeof tRec.placeholder === "string" ? translateGlobal(tRec.placeholder) : translateTspText(tRec.placeholder);
					if (nextTP !== tRec.placeholder) {
						tClone = { ...tRec, placeholder: nextTP };
					}
				}
				if (Array.isArray(tRec.decor) && tRec.decor.length > 0) {
					let decorChanged = false;
					const nextDecor = tRec.decor.map(d => {
						if (!d || typeof d !== "object") return d;
						const dRec = d as Record<string, unknown>;
						if (typeof dRec.label === "string" && /^Queueing\s+/.test(dRec.label)) {
							decorChanged = true;
							return { ...dRec, label: dRec.label.replace(/^Queueing\s+/, "排队中 ") };
						}
						return d;
					});
					if (decorChanged) {
						if (!tClone) tClone = { ...tRec };
						tClone.decor = nextDecor;
					}
				}
				if (tClone) {
					if (!clone) clone = { ...rec };
					clone.term = tClone;
				}
			}
			return clone ?? orig;
		},
	});
	placeholderProxyCache.set(realNode, proxy);
	return proxy;
}

function makeWrapper(orig: PainterFn, kind: string, fixedRole?: string): PainterFn {
	if (wrappedFns.has(orig)) return orig;

	const wrapped: PainterFn = (node: UiNodeLike, cx: PaintContextLike): BlockLike => {
		if (!isEnabled() || !hostPaint) return orig(node, cx);

		// Opportunistically catch any lazily registered role painters (only while enabled)
		maybeWrapLazyRoles();

		const realNode = unwrapNode(node);

		// For editor/input fields, ONLY translate right-aligned/empty `placeholder` — NEVER user text/value!
		if (PLACEHOLDER_ONLY_KINDS.has(kind)) {
			return unwrapBlockHits(orig(wrapPlaceholderOnly(realNode), wrapContext(cx)));
		}

		const role = hostPaint.roleOf(realNode) ?? fixedRole;
		// For `omp.assistant` / `omp.assistant.rewound`, NEVER mutate reply props/prose;
		// only post-process the exact metadata rows above/below replies (`tok this turn`, `Thinking`, `request`, `recovered`, `Error:`, markers).
		if (role === "omp.assistant" || role?.startsWith("omp.assistant.")) {
			const block = orig(realNode, cx);
			if (block && Array.isArray(block.rows) && block.rows.length > 0) {
				let changed = false;
				const nextRows = block.rows.map(r => {
					if (typeof r !== "string") return r;
					const t = postProcessAssistantMetaRow(r);
					if (t !== r) changed = true;
					return t;
				});
				if (changed) return { ...block, rows: nextRows };
			}
			return block;
		}
		// For `omp.recap`: NEVER run global chrome rules on AI recap prose — ONLY rewrite the leading `※ recap:` marker!
		if (role === "omp.recap" || role?.startsWith("omp.recap.")) {
			const block = orig(realNode, cx);
			if (block && Array.isArray(block.rows) && block.rows.length > 0) {
				let changed = false;
				const nextRows = block.rows.map(r => {
					if (typeof r !== "string") return r;
					const t = postProcessRecapRow(r);
					if (t !== r) changed = true;
					return t;
				});
				if (changed) return { ...block, rows: nextRows };
			}
			return block;
		}
		const deepSkip = skippedSubtreeNodes.has(realNode) || isDeepSkipRole(role);
		if (deepSkip || SKIP_KINDS.has(kind) || isSkippedRole(role)) {
			return deepSkip ? orig(realNode, wrapContext(cx, true)) : orig(realNode, cx);
		}

		// Wrap node props via Proxy preserving `UiNode` identity, `kState`, `#private` fields, `cx.focused/hovered`, and `hits[].node`
		const proxied = wrapNode(realNode, kind, role);
		const block = unwrapBlockHits(orig(proxied, wrapContext(cx)));

		// Surgical tool-chrome post-pass for tool cards (NEVER touches code, diff, JSON, or stdout bodies!)
		if (block && Array.isArray(block.rows) && block.rows.length > 0 && isToolPostProcess(kind, role)) {
			let changed = false;
			const nextRows = block.rows.map(r => {
				if (typeof r !== "string") return r;
				const t = postProcessToolRow(r, cx.width);
				if (t !== r) changed = true;
				return t;
			});
			if (changed) {
				return { ...block, rows: nextRows };
			}
			return block;
		}

		// Post-process hardcoded chrome text emitted directly inside painter functions
		if (block && Array.isArray(block.rows) && block.rows.length > 0 && shouldPostProcess(kind, role)) {
			let changed = false;
			const nextRows = block.rows.map(r => {
				if (typeof r !== "string") return r;
				const t = postProcessChromeRow(r, cx.width, role);
				if (t !== r) changed = true;
				return t;
			});
			if (changed) {
				return { ...block, rows: nextRows };
			}
		}

		// Bare `AnsiText` `<canvas>` nodes emitted by `/mcp` action commands (strictly fast-gated)
		if (kind === "canvas" && !role && block && Array.isArray(block.rows) && block.rows.length > 0) {
			let changed = false;
			const nextRows = block.rows.map(r => {
				if (typeof r !== "string") return r;
				const t = postProcessMcpCanvasRow(r);
				if (t !== r) changed = true;
				return t;
			});
			if (changed) {
				return { ...block, rows: nextRows };
			}
		}

		return block;
	};

	wrappedFns.add(wrapped);
	return wrapped;
}

function maybeWrapLazyRoles(): void {
	const regs = readRoleRegistrations();
	if (!regs) return;
	if (sumRoleCounts(regs) === lastRoleTotal) return;
	installRoleWrappers();
}

function installKindWrappers(): number {
	if (!hostPaint) return 0;
	let count = 0;
	for (const kind of ALL_KINDS) {
		try {
			const fake: UiNodeLike = { kind, props: () => ({}), children: () => [] };
			const orig = hostPaint.painterFor(fake);
			if (typeof orig !== "function" || wrappedFns.has(orig)) continue;
			hostPaint.definePainter(kind, makeWrapper(orig, kind));
			count++;
		} catch {
			// Skip any unknown kind
		}
	}
	wrappedKindCount += count;
	return count;
}

function installRoleWrappers(): number {
	if (!hostPaint) return 0;
	const regs = readRoleRegistrations();
	if (!regs) return 0;
	let count = 0;
	let hadFailure = false;
	for (const [key] of regs) {
		const pipe = key.indexOf("|");
		if (pipe < 0) continue;
		const kind = key.slice(0, pipe);
		const rawRole = key.slice(pipe + 1);
		const isPrefix = rawRole.endsWith(".*");
		const role = isPrefix ? rawRole.slice(0, -2) : rawRole;
		const probeRole = isPrefix ? `${role}.__omp_i18n__` : role;

		try {
			const fake: UiNodeLike = { kind, props: () => ({ role: probeRole }), children: () => [] };
			const orig = hostPaint.painterFor(fake);
			if (typeof orig !== "function" || wrappedFns.has(orig)) continue;
			hostPaint.defineRolePainter(kind, role, makeWrapper(orig, kind, isPrefix ? undefined : role), isPrefix ? { prefix: true } : undefined);
			wrappedRoleKeys.add(key);
			count++;
		} catch {
			hadFailure = true;
		}
	}
	const afterRegs = readRoleRegistrations();
	if (afterRegs && !hadFailure) {
		lastRoleTotal = sumRoleCounts(afterRegs);
	}
	return count;
}

/** Install wrappers on all currently registered kind and role painters. Safe to call repeatedly. */
export function installPainterHooks(): { kinds: number; roles: number; totalKinds: number; totalRoles: number } {
	const kinds = installKindWrappers();
	const roles = installRoleWrappers();
	return { kinds, roles, totalKinds: wrappedKindCount, totalRoles: wrappedRoleKeys.size };
}

export function getHookStats() {
	const regs = readRoleRegistrations();
	return {
		wrappedKinds: wrappedKindCount,
		wrappedRoles: wrappedRoleKeys.size,
		registeredRoles: regs ? regs.size : 0,
	};
}
