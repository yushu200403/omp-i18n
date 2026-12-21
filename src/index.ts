/** 官方便携版 omp 的简体中文界面扩展，不修改宿主二进制或业务数据。 */
import * as os from "node:os";
import * as path from "node:path";
// 宿主兼容层仅重写入口中的导入，必须在此取得实际渲染模块的单例。
import * as paint from "@oh-my-pi/pi-tui/term/paint";
import { spaces, truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { setPaintApi, type PaintApi } from "./hook";
import { initializeRuntime, type PluginAPI } from "./runtime";
import { setWidthApi } from "./translator";

export default function ompI18nZhCn(pi: PluginAPI): void {
	setWidthApi({ spaces, truncate, visibleWidth });
	setPaintApi(paint as unknown as PaintApi);

	const home = path.join(os.homedir(), ".omp");
	initializeRuntime(pi, {
		configPath: path.join(home, "i18n.json"),
		overridePath: path.join(home, "i18n", "zh-CN.override.json"),
		dictDir: path.resolve(import.meta.dir, "..", "dicts", "zh-CN"),
		dumpPath: path.join(home, "i18n", "untranslated.json"),
	});
}
