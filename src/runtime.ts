import * as fs from "node:fs";
import * as path from "node:path";
import { getHookStats, installPainterHooks } from "./hook";
import {
	clearUntranslated,
	getStats,
	getTopUntranslated,
	isEnabled,
	isRecordUntranslated,
	loadDictionaries,
	setEnabled,
	setRecordUntranslated,
} from "./translator";

interface UserConfig {
	enabled?: boolean;
	recordUntranslated?: boolean;
	[key: string]: unknown;
}

interface RuntimeContext {
	ui?: { notify?: (message: string, level?: "info" | "warning") => void };
}

export interface PluginAPI {
	on(event: "session_start", handler: (event: unknown, context?: RuntimeContext) => void): void;
	registerCommand(name: string, options: {
		description: string;
		handler: (args: string, context: RuntimeContext) => Promise<void> | void;
	}): void;
}

export interface RuntimePaths {
	configPath: string;
	overridePath: string;
	dictDir: string;
	dumpPath: string;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function readConfig(filePath: string): { config: UserConfig; errors: string[] } {
	try {
		const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error("配置必须是 JSON 对象");
		}
		const config = parsed as UserConfig;
		for (const key of ["enabled", "recordUntranslated"] as const) {
			if (Object.hasOwn(config, key) && typeof config[key] !== "boolean") {
				throw new Error(`配置字段 ${key} 必须是布尔值`);
			}
		}
		return { config, errors: [] };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { config: {}, errors: [] };
		return { config: {}, errors: [`读取配置失败：${errorMessage(error)}`] };
	}
}

function writeJsonAtomic(filePath: string, value: unknown): void {
	const parent = path.dirname(filePath);
	fs.mkdirSync(parent, { recursive: true });
	const temporaryFile = path.join(parent, `.omp-i18n-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
	try {
		fs.writeFileSync(temporaryFile, JSON.stringify(value, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
		fs.renameSync(temporaryFile, filePath);
	} catch (error) {
		try { fs.rmSync(temporaryFile, { force: true }); } catch { /* ignore cleanup errors */ }
		throw error;
	}
}

export function initializeRuntime(pi: PluginAPI, paths: RuntimePaths): void {
	const initialConfig = readConfig(paths.configPath);
	setEnabled(initialConfig.config.enabled !== false);
	setRecordUntranslated(initialConfig.config.recordUntranslated === true);
	loadDictionaries(paths.dictDir, paths.overridePath);
	installPainterHooks();

	pi.on("session_start", (_event, context) => {
		installPainterHooks();
		const errors = [...readConfig(paths.configPath).errors, ...getStats().loadErrors, ...getHookStats().errors];
		if (errors.length > 0) context?.ui?.notify?.(`汉化诊断：\n${[...new Set(errors)].join("\n")}`, "warning");
	});

	pi.registerCommand("zh", {
		description: "切换或查看中文汉化插件状态 (/zh on|off|status|reload|record|dump)",
		handler: async (args, context) => {
			const [sub = "status", option] = (typeof args === "string" ? args : "").trim().split(/\s+/).filter(Boolean);
			const command = sub.toLowerCase();
			const notify = (message: string, level: "info" | "warning" = "info") => context?.ui?.notify?.(message, level);
			const persist = (patch: Partial<UserConfig>, message: string) => {
				try {
					const current = readConfig(paths.configPath);
					if (current.errors.length > 0) throw new Error(current.errors.join("\n"));
					writeJsonAtomic(paths.configPath, { ...current.config, ...patch });
					notify(message);
				} catch (error) {
					notify(`${message}；仅当前会话生效，配置保存失败：${errorMessage(error)}`, "warning");
				}
			};

			if (command === "on" || command === "enable") {
				setEnabled(true);
				installPainterHooks();
				persist({ enabled: true }, "已开启简体中文界面汉化（下次重绘/切换界面生效）");
				return;
			}
			if (command === "off" || command === "disable") {
				setEnabled(false);
				persist({ enabled: false }, "已关闭中文汉化，恢复英文原版界面（下次重绘/切换界面生效）");
				return;
			}
			if (command === "reload") {
				const loaded = loadDictionaries(paths.dictDir, paths.overridePath);
				if (loaded.errors.length > 0) {
					notify(`词典重载失败，${loaded.retained ? "已保留原词典" : "当前无可用词典"}：\n${loaded.errors.join("\n")}`, "warning");
					return;
				}
				const hooked = installPainterHooks();
				notify(`已重载词典：${loaded.files} 个文件 / ${loaded.entries} 条；新拦截 kind=${hooked.kinds}, role=${hooked.roles}`);
				return;
			}
			if (command === "record") {
				const setting = option?.toLowerCase();
				if (setting && setting !== "on" && setting !== "off") {
					notify("用法：/zh record [on|off]", "warning");
					return;
				}
				const next = setting !== "off";
				setRecordUntranslated(next);
				persist({ recordUntranslated: next }, next ? "已开启未翻译文案采集（使用 /zh dump 导出）" : "已关闭未翻译文案采集");
				return;
			}
			if (command === "dump") {
				const entries = getTopUntranslated();
				const dropped = getStats().untranslatedDropped;
				if (entries.length === 0 && dropped === 0) {
					const hint = isRecordUntranslated() ? "" : "（采集当前已关闭，可先运行 /zh record on）";
					notify(`当前没有待导出的未翻译文案，已有导出文件保持不变${hint}`);
					return;
				}
				try {
					writeJsonAtomic(paths.dumpPath, Object.fromEntries(entries));
					clearUntranslated();
					const overflow = dropped > 0 ? `；采集达到容量上限，另有 ${dropped} 次新文案未收录` : "";
					notify(`已导出全部 ${entries.length} 条未翻译文案到 ${paths.dumpPath}${overflow}`, dropped > 0 ? "warning" : "info");
				} catch (error) {
					notify(`导出失败，采集记录已保留：${errorMessage(error)}`, "warning");
				}
				return;
			}
			if (command !== "status") {
				notify("未知汉化指令。用法：/zh on | off | status | reload | record [on|off] | dump", "warning");
				return;
			}

			const ds = getStats();
			const hs = getHookStats();
			const errors = [...readConfig(paths.configPath).errors, ...ds.loadErrors, ...hs.errors];
			notify([
				`汉化状态：${isEnabled() ? "已开启" : "已关闭"}`,
				`词典：${ds.loadedFiles.length} 个文件 / ${ds.entries} 条${ds.loadErrors.length > 0 && ds.entries > 0 ? "（当前仍使用先前加载的有效词典）" : ""}`,
				`渲染拦截：kind=${hs.wrappedKinds} / role=${hs.wrappedRoles}（当前已注册 ${hs.registeredRoles}）`,
				`未翻译采集：${isRecordUntranslated() ? "已开启" : "已关闭"}；缓存 ${ds.untranslatedCount} 条${ds.untranslatedDropped > 0 ? `；因容量上限未收录 ${ds.untranslatedDropped} 次` : ""}`,
				`用户覆盖文件：${paths.overridePath}`,
				...(errors.length > 0 ? [`诊断：\n${[...new Set(errors)].join("\n")}`] : []),
				"用法：/zh on | off | status | reload | record [on|off] | dump",
			].join("\n"), errors.length > 0 ? "warning" : "info");
		},
	});
}
