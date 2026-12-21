/**
 * omp-i18n-zh-cn — Zero-patch Simplified Chinese (zh-CN) localization plugin for oh-my-pi.
 *
 * Works directly on official portable binaries (`omp.exe`, `omp`) without modifying
 * or re-signing the executable. Preserves all commands, flags, tool logic, code, and LLM output.
 *
 * Usage:
 *   omp -e /path/to/omp-i18n/src/index.ts
 *   omp plugin link /path/to/omp-i18n
 *
 * Runtime control:
 *   /zh [on|off|status|reload|record|dump]
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
// Keep host @oh-my-pi/pi-tui imports in the entry file so oh-my-pi's legacy-pi-compat
// shim rewrites them to the live compiled singleton modules (transitive files aren't rewritten).
import * as paint from "@oh-my-pi/pi-tui/term/paint";
import { spaces, truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { getHookStats, installPainterHooks, setPaintApi, type PaintApi } from "./hook";
import {
	clearUntranslated,
	getStats,
	getTopUntranslated,
	isEnabled,
	loadDictionaries,
	setEnabled,
	setRecordUntranslated,
	setWidthApi,
} from "./translator";

const CONFIG_PATH = path.join(os.homedir(), ".omp", "i18n.json");
const OVERRIDE_PATH = path.join(os.homedir(), ".omp", "i18n", "zh-CN.override.json");
const DICT_DIR = path.resolve(import.meta.dir, "..", "dicts", "zh-CN");

interface UserConfig {
	enabled?: boolean;
	recordUntranslated?: boolean;
}

function readConfig(): UserConfig {
	try {
		if (!fs.existsSync(CONFIG_PATH)) return {};
		const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, "")) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return parsed as UserConfig;
	} catch {
		return {};
	}
}

function writeConfig(cfg: UserConfig): void {
	try {
		fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
		fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", "utf8");
	} catch {
		// Ignore read-only home dirs
	}
}

// Minimal ExtensionAPI surface so this plugin compiles with zero external type deps
interface PluginAPI {
	on(event: string, handler: (...args: unknown[]) => unknown): void;
	registerCommand(
		name: string,
		options: {
			description?: string;
			handler: (args: string, ctx: { ui?: { notify?: (msg: string, level?: string) => void } }) => Promise<void> | void;
		},
	): void;
}

export default function ompI18nZhCn(pi: PluginAPI): void {
	// Inject live host module references before loading dictionaries or installing hooks
	setWidthApi({ spaces, truncate, visibleWidth });
	setPaintApi(paint as unknown as PaintApi);

	const cfg = readConfig();
	setEnabled(cfg.enabled !== false);
	setRecordUntranslated(cfg.recordUntranslated === true);

	loadDictionaries(DICT_DIR, OVERRIDE_PATH);
	// Hook whatever painters are already registered at load time
	installPainterHooks();

	// Re-scan once session starts (in interactive TUI, all 150+ role painters register before session_start)
	pi.on("session_start", () => {
		installPainterHooks();
	});

	pi.registerCommand("zh", {
		description: "切换或查看中文汉化插件状态 (/zh on|off|status|reload|record|dump)",
		handler: async (args, ctx) => {
			const argsText = typeof args === "string" ? args : "";
			const sub = argsText.trim().split(/\s+/)[0]?.toLowerCase() ?? "status";
			const notify = (msg: string, level: "info" | "warning" = "info") => {
				if (ctx?.ui?.notify) ctx.ui.notify(msg, level);
			};

			if (sub === "on" || sub === "enable") {
				setEnabled(true);
				installPainterHooks();
				writeConfig({ ...readConfig(), enabled: true });
				notify("已开启简体中文界面汉化（下次重绘/切换界面立即生效）");
				return;
			}
			if (sub === "off" || sub === "disable") {
				setEnabled(false);
				writeConfig({ ...readConfig(), enabled: false });
				notify("已关闭中文汉化，恢复英文原版界面（下次重绘/切换界面生效）");
				return;
			}
			if (sub === "reload") {
				const loaded = loadDictionaries(DICT_DIR, OVERRIDE_PATH);
				const hooked = installPainterHooks();
				notify(`已重载词典：${loaded.files} 个文件 / ${loaded.entries} 条；新拦截 kind=${hooked.kinds}, role=${hooked.roles}`);
				return;
			}
			if (sub === "record") {
				const next = argsText.trim().split(/\s+/)[1]?.toLowerCase() !== "off";
				setRecordUntranslated(next);
				writeConfig({ ...readConfig(), recordUntranslated: next });
				notify(next ? "已开启未翻译文案采集（使用 /zh dump 导出）" : "已关闭未翻译文案采集");
				return;
			}
			if (sub === "dump") {
				const dumpPath = path.join(os.homedir(), ".omp", "i18n", "untranslated.json");
				try {
					fs.mkdirSync(path.dirname(dumpPath), { recursive: true });
					const items = Object.fromEntries(getTopUntranslated(300));
					fs.writeFileSync(dumpPath, JSON.stringify(items, null, 2) + "\n", "utf8");
					clearUntranslated();
					notify(`已导出 ${Object.keys(items).length} 条未翻译文案到 ${dumpPath}`);
				} catch (err) {
					notify(`导出未翻译文案失败：${err instanceof Error ? err.message : String(err)}`, "warning");
				}
				return;
			}

			// Default: status
			const ds = getStats();
			const hs = getHookStats();
			notify(
				[
					`汉化状态：${isEnabled() ? "已开启" : "已关闭"}`,
					`词典：${ds.loadedFiles.length} 个文件 / ${ds.entries} 条`,
					`渲染拦截：kind=${hs.wrappedKinds} / role=${hs.wrappedRoles}（当前已注册 ${hs.registeredRoles}）`,
					`未翻译缓存：${ds.untranslatedCount} 条`,
					`用户覆盖文件：${OVERRIDE_PATH}`,
					`用法：/zh on | off | reload | record | dump`,
				].join("\n"),
			);
		},
	});
}
