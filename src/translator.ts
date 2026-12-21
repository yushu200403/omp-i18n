/**
 * Core translation engine for omp-i18n-zh-cn.
 *
 * Strategy:
 * 1. Exact dictionary lookup (O(1) Map hit) on trimmed string, preserving leading/trailing whitespace.
 * 2. Case-tolerant fallback for short standalone UI tokens (e.g. "off" / "Off").
 * 3. Safe anchored regex template rules for dynamic UI phrases (counts, versions, key hints, progress).
 * 4. ANSI-safe post-translation for hardcoded chrome rows inside painters, preserving border alignment
 *    via host `@oh-my-pi/pi-tui/text/width` (`visibleWidth`, `spaces`, `truncate`).
 */
import * as fs from "node:fs";
import * as path from "node:path";

export interface WidthApi {
	spaces(count: number): string;
	visibleWidth(text: string): number;
	truncate?(text: string, width: number, ellipsis?: string): string;
}

let hostWidth: WidthApi = {
	spaces: (n: number) => (n > 0 ? " ".repeat(n) : ""),
	visibleWidth: (text: string) => text.replace(ANSI_RE, "").length,
};

export function setWidthApi(api: WidthApi): void {
	if (api && typeof api.visibleWidth === "function" && typeof api.spaces === "function") {
		hostWidth = api;
	}
}

export interface TemplateRule {
	readonly re: RegExp;
	readonly replace: string | ((...args: any[]) => string);
}

const ANSI_CSI_SOURCE = "\\x1b\\[[0-?]*[ -/]*[@-~]";
const ANSI_OSC_SOURCE = "\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)";
const ANSI_SEQ_SOURCE = `(?:${ANSI_CSI_SOURCE}|${ANSI_OSC_SOURCE}|\\x1b[@-Z\\\\-_])`;
const ANSI_RE = new RegExp(`(${ANSI_SEQ_SOURCE})`, "g");
const CLOSING_ANSI_RE = /^(?:\x1b\[(?:0|22|23|24|25|27|28|29|39|49|59)?m|\x1b\]8;;(?:\x07|\x1b\\))$/;
// Single-column right-edge scrollbar glyphs (preceded by non-block char so progress bars like `████` aren't peeled).
const SCROLLBAR_TRAILING_RE = new RegExp(
	`(?<![█▓▒░▐▌▍▎▋▊▉▏▕])((?:${ANSI_SEQ_SOURCE})*[┃║█▓▒░▐▌▍▎▋▊▉▏▕╿╽╵╷╹╻┆┇┊┋╎╏](?:${ANSI_SEQ_SOURCE})*\\s*)$`,
);

function stripTrailingScrollbar(row: string): { body: string; tail: string } {
	if (!row) return { body: row, tail: "" };
	const match = SCROLLBAR_TRAILING_RE.exec(row);
	if (!match) return { body: row, tail: "" };
	const tail = match[1]!;
	const body = row.slice(0, match.index);
	// Never peel the sole character of a 1-column row.
	if (!body.replace(ANSI_RE, "")) return { body: row, tail: "" };
	return { body, tail };
}

/** Common status/key/update phrases rendered with dynamic numbers or versions. */
const TEMPLATE_RULES: readonly TemplateRule[] = [
	// Welcome self-update indicator
	{ re: /^→ v(\S+) next launch$/, replace: "→ v$1 下次启动生效" },
	{ re: /^→ v(\S+) update failed$/, replace: "→ v$1 更新失败" },
	{ re: /^→ v(\S+) updating…$/, replace: "→ v$1 正在更新…" },
	{ re: /^v(\S+) updating…$/, replace: "v$1 正在更新…" },
	{ re: /^※\s*recap:\s*(.*)$/i, replace: "※ 回顾：$1" },
	{ re: /^Tip:\s*(.+)$/, replace: (_m, body) => `提示：${translateGlobal(body)}` },

	// Settings window dynamic strings
	{ re: /^default:\s*(.+)$/, replace: (_m, val) => `默认：${translateShortValue(val)}` },
	{ re: /^Default:\s*(.+)$/, replace: (_m, val) => `默认：${translateShortValue(val)}` },
	{ re: /^(\d+)\s+matching settings?$/, replace: "$1 项匹配设置" },
	{ re: /^(\d+)\s+settings? changed$/, replace: "已修改 $1 项设置" },
	{ re: /^(\d+)\s+changed$/, replace: "已修改 $1 项" },
	{ re: /^(\d+)\s+selected$/, replace: "已选 $1 项" },
	{ re: /^(\d+)\s+items?$/, replace: "$1 项" },
	{ re: /^(\d+)\s+results?$/, replace: "$1 条结果" },
	{ re: /^(\d+)\s+matches?$/, replace: "$1 处匹配" },
	{ re: /^(\d+)\s+commands?$/, replace: "$1 条指令" },
	{ re: /^(\d+)\s+tools?$/, replace: "$1 个工具" },
	{ re: /^(\d+)\s+skills?$/, replace: "$1 个技能" },
	{ re: /^(\d+)\s+plugins?$/, replace: "$1 个插件" },
	{ re: /^(\d+)\s+agents?$/, replace: "$1 个智能体" },
	{ re: /^(\d+)\s+sessions?$/, replace: "$1 个会话" },
	{ re: /^(\d+)\s+errors?$/, replace: "$1 个错误" },
	{ re: /^(\d+)\s+warnings?$/, replace: "$1 条警告" },
	{ re: /^(\d+)\s+files?$/, replace: "$1 个文件" },
	{ re: /^(\d+)\s+lines?$/, replace: "$1 行" },
	{ re: /^(\d+)\s+tokens?$/, replace: "$1 Token" },
	{ re: /^(\d+)\s+turns?$/, replace: "$1 轮" },
	{ re: /^(\d+)\s+of\s+(\d+)$/, replace: "$1 / $2" },
	{ re: /^Showing\s+(\d+)-(\d+)\s+of\s+(\d+)$/, replace: "显示 $1-$2 / 共 $3" },
	{ re: /^Page\s+(\d+)\s+of\s+(\d+)$/, replace: "第 $1 / $2 页" },

	// Toggle / mode hints — only rewrite when the target actually translates (prevents Chinglish like "打开in an editor")
	{ re: /^(Toggle|Enable|Disable|Open|Show|Hide)\s+(.+)$/, replace: (m, verb: string, rest: string) => {
		const vMap: Record<string, string> = { Toggle: "切换", Enable: "启用", Disable: "禁用", Open: "打开", Show: "显示", Hide: "隐藏" };
		const zhRest =
			exactMap.get(rest) ??
			ownValue(NOUN_MAP, rest) ??
			ownValue(NOUN_MAP, rest.toLowerCase());
		if (!zhRest || zhRest === rest) return m;
		return `${ownValue(vMap, verb) ?? verb}${zhRest}`;
	} },
	{ re: /^Switch to\s+(.+)$/, replace: (m, rest: string) => {
		const hit = exactMap.get(rest);
		if (hit && hit !== rest) return `切换至 ${hit}`;
		// Allow model/branch/ID selectors (containing `/`, `-`, `:`, digits) without mangling English UI phrases
		if (/[\/:\d]/.test(rest) || !rest.includes(" ")) return `切换至 ${rest}`;
		return m;
	} },
	{ re: /^Current:\s*(.+)$/, replace: (_m, rest) => `当前：${translateShortValue(rest)}` },
	{ re: /^Status:\s*(.+)$/, replace: (_m, rest) => `状态：${translateShortValue(rest)}` },
	// Resume / Sessions picker (`omp.sessions`) dynamic titles, placeholders, and family passages
	{ re: /^Resume Session\s*\(current folder\)$/, replace: "恢复会话（当前文件夹）" },
	{ re: /^Resume Session\s*\(all projects\)$/, replace: "恢复会话（所有项目）" },
	{ re: /^Resume Session\s*\((.+)\)$/, replace: "恢复会话（$1）" },
	{ re: /^Search sessions in\s+(.+?)…$/, replace: "在 $1 中搜索会话…" },
	{ re: /^Forks of\s+[“"](.+)[”"]$/, replace: "“$1” 的分支" },
	{ re: /^Forked from\s+[“"](.+)[”"]$/, replace: "分叉自 “$1”" },
	{ re: /^Select a\s+(.+?)\s+account for this session$/, replace: "为当前会话选择 $1 账号" },
	{ re: /^(\d+)\s+branches?\s*·\s*latest\s+just now$/, replace: "$1 个分支 · 最新 刚刚" },
	{ re: /^(\d+)\s+branches?\s*·\s*latest\s+(.+?)\s+ago$/, replace: "$1 个分支 · 最新 $2 前" },

	// /ssh & /mcp command outputs & reports (`omp.report`)
	{ re: /^\+\s*Added SSH host\s+"(.+?)"\s+to\s+(.+?)\s+config$/, replace: '+ 已将 SSH 主机 "$1" 添加至 $2 配置' },
	{ re: /^-\s*Removed SSH host\s+"(.+?)"\s+from\s+(.+?)\s+config$/, replace: '- 已从 $2 配置移除 SSH 主机 "$1"' },
	{ re: /^\+\s*Added server\s+"(.+?)"\s+to\s+(.+?)\s+config$/, replace: '+ 已将服务器 "$1" 添加至 $2 配置' },
	{ re: /^-\s*Removed server\s+"(.+?)"\s+from\s+(.+?)\s+config$/, replace: '- 已从 $2 配置移除服务器 "$1"' },
	{ re: /^Unknown subcommand:\s*(\S+)\.\s*Type\s+(\/\S+\s+help)\s+for usage\.?$/, replace: "未知子命令：$1。输入 $2 查看用法。" },
	{ re: /^Host\s+"(.+?)"\s+not found in\s+(\S+)\s+config\.?$/, replace: '在 $2 配置中未找到主机 "$1"。' },
	{ re: /^Server\s+"(.+?)"\s+not found in\s+(\S+)\s+config\.?$/, replace: '在 $2 配置中未找到服务器 "$1"。' },
	{ re: /^Server\s+"(.+?)"\s+is disabled\.\s*Run\s+(.+?)\s+first\.?$/, replace: '服务器 "$1" 已禁用，请先运行 $2。' },
	{ re: /^Failed to add host:\s*(.+)$/, replace: "添加主机失败：$1" },
	{ re: /^Failed to remove host:\s*(.+)$/, replace: "移除主机失败：$1" },
	{ re: /^Failed to list hosts:\s*(.+)$/, replace: "列出主机失败：$1" },
	{ re: /^Failed to add server:\s*(.+)$/, replace: "添加服务器失败：$1" },
	{ re: /^Failed to connect to\s+"(.+?)":\s*(.+)$/, replace: '连接 "$1" 失败：$2' },
	{ re: /^Failed to reconnect to\s+"(.+?)"\.\s*Check server status and logs\.?$/, replace: '重新连接 "$1" 失败，请检查服务器状态与日志。' },
	{ re: /^Failed to reconnect to\s+"(.+?)":\s*(.+)$/, replace: '重新连接 "$1" 失败：$2' },
	{ re: /^Failed to (clear auth|enable server|disable server|list servers|remove server|reload MCP|reauthorize server):\s*(.+)$/, replace: (_m, op, err) => {
		const map: Record<string, string> = {
			"clear auth": "清除授权",
			"enable server": "启用服务器",
			"disable server": "禁用服务器",
			"list servers": "列出服务器",
			"remove server": "移除服务器",
			"reload MCP": "重载 MCP",
			"reauthorize server": "重新授权服务器",
		};
		return `${ownValue(map, op) ?? op}失败：${err}`;
	} },
	{ re: /^Server\s+"(.+?)"\s+not found\.?$/, replace: '未找到服务器 "$1"。' },
	{ re: /^Server\s+"(.+?)"\s+is already (enabled|disabled)\.?$/, replace: (_m, n, st) => `服务器 "${n}" 已处于${st === "enabled" ? "启用" : "禁用"}状态。` },
	{ re: /^Authentication failed for\s+"(.+?)":\s*(.+)$/, replace: '"$1" 认证失败：$2' },
	{ re: /^Authentication required for\s+"(.+?)":\s*(.+)$/, replace: '"$1" 需要认证：$2' },
	{ re: /^OAuth flow failed for\s+"(.+?)":\s*(.+)$/, replace: '"$1" 的 OAuth 流程失败：$2' },
	{ re: /^Server name required\.\s*Usage:\s*(.+)$/, replace: "需要提供服务器名称。用法：$1" },
	{ re: /^Unknown option:\s*(.+)$/, replace: "未知选项：$1" },
	{ re: /^Missing value for\s+(.+?)\.?$/, replace: "缺少参数值：$1" },
	{ re: /^Invalid --transport value\.\s*Use http or sse\.?$/, replace: "无效的 --transport 值，请使用 http 或 sse。" },
	{ re: /^Use either --url or -- <command\.\.\.>,\s*not both\.?$/, replace: "请仅使用 --url 或 -- <command...> 之一，不要同时指定。" },
	{ re: /^--token requires --url \(HTTP\/SSE transport\)\.?$/, replace: "--token 需要配合 --url（HTTP/SSE 传输）使用。" },

	// Composer right-side empty-field placeholder hints (`composer-hints.ts`, `interactive-mode.ts`)
	{ re: /^to see\s+(\d+)\s+running agents?$/, replace: "查看 $1 个运行中的智能体" },
	{ re: /^↑\s*answer the questions above,\s*or type here to skip them$/, replace: "↑ 回答上方问题，或在此输入以跳过" },
	{ re: /^Press Enter again to run\s+(\S+);\s*add a leading space to send\s+"(.+)"\s+as a message$/, replace: '再按一次 Enter 运行 $1；行首加空格以作为消息发送 "$2"' },
	{ re: /^Press\s+(.+?)\s+again to clear the prompt$/, replace: "再按一次 $1 清空输入" },
	{ re: /^A bash command is already running\.\s*Press\s+(.+?)\s+to cancel it first\.?$/, replace: "已有 bash 命令正在运行，请先按 $1 取消。" },
	{ re: /^A Python execution is already running\.\s*Press\s+(.+?)\s+to cancel it first\.?$/, replace: "已有 Python 代码正在运行，请先按 $1 取消。" },
	{ re: /^Testing connection to\s+"(.+?)"\.\.\.\s*\((.+?)\s+to cancel\)$/, replace: '正在测试 "$1" 连接…（按 $2 取消）' },
	{ re: /^Waiting for authorization\.\.\.\s*\(Press\s+(.+?)\s+to cancel,\s*5 minute timeout\)$/, replace: "等待授权中…（按 $1 取消，5 分钟超时）" },
	{ re: /^(.+?)\s+to paste inline$/, replace: "$1 内联粘贴" },

	// Model assignment / role / thinking grey status notices (`showStatus`)
	{ re: /^(Default|Smol|Slow|Vision|Plan|Commit|Tiny|Memory|Task|Advisor|Widget|Image|Web|Speech|Dictation|Judge)\s+model:\s*(.+)$/, replace: (_m, role, model) => `${translateRoleName(role)}模型：${model}` },
	{ re: /^Agent\s+(\S+)\s+model:\s*(.+)$/, replace: "智能体 $1 模型：$2" },
	{ re: /^Session-only model:\s*(.+?)\.\s*Use\s+(.+?)\s+or\s+\/model\s+for\s+roles\.?$/, replace: "仅当前会话模型：$1（使用 $2 或 /model 分配角色）" },
	{ re: /^Model set to\s+(.+?)\.?$/, replace: "已将模型设为 $1" },
	{ re: /^Thinking blocks:\s*(hidden|visible)$/, replace: (_m, v) => `思维链块：${v === "hidden" ? "已隐藏" : "已显示"}` },
	{ re: /^Thinking set to\s+(.+?)\.?$/, replace: (_m, v) => `已将推理强度设为 ${translateThinkingLabel(v)}` },
	{ re: /^Tool activity:\s*(.+)$/, replace: (_m, v) => `工具活动：${translateShortValue(v)}` },
	{ re: /^Tool activity is hidden — show it with\s+(.+?)\s+before expanding$/, replace: "工具活动已隐藏 — 请先按 $1 显示后再展开" },
	{ re: /^Plan mode enabled\.\s*Plan file:\s*(.+)$/, replace: "已开启计划模式。计划文件：$1" },
	{ re: /^Saved plan to\s+(.+?)\.?$/, replace: "已将计划保存至 $1" },
	{ re: /^Saved secret\s+(.+)$/, replace: "已保存密钥 $1" },
	{ re: /^Saved TTSR rule to\s+(.+)$/, replace: "已将 TTSR 规则保存至 $1" },
	{ re: /^Saved\s+(\d+)\s+pasted lines to\s+(.+)$/, replace: "已将 $1 行粘贴内容保存至 $2" },
	{ re: /^Session renamed to\s+"(.+)"\.?$/, replace: '会话已重命名为“$1”' },
	{ re: /^Session exported to:\s*(.+)$/, replace: "会话已导出至：$1" },
	{ re: /^Session deleted:\s*(.+?)\.\s*New session:\s*(\S+)\s*\((.+)\)\.?$/, replace: "会话已删除：$1。新会话：$2（$3）。" },
	{ re: /^Started new session\s+(\S+),\s*but failed to delete\s+(.+?):\s*(.+)$/, replace: "已开启新会话 $1，但删除 $2 失败：$3" },
	{ re: /^Failed to start a new session:\s*(.+)$/, replace: "开启新会话失败：$1" },
	{ re: /^Share URL:\s*(.+)$/, replace: "分享链接：$1" },
	{ re: /^Trace:\s*(.+)$/, replace: "追踪链接：$1" },
	{ re: /^Resumed session in\s+(.+)$/, replace: "已在 $1 中恢复会话" },
	{ re: /^Recording to\s+(.+?)\s*·\s*\/record again to stop$/, replace: "正在录制到 $1 · 再次输入 /record 停止" },
	{ re: /^Removed phase:\s*(.+)$/, replace: "已移除阶段：$1" },
	{ re: /^Removed:\s*(.+)$/, replace: "已移除：$1" },
	{ re: /^Started:\s*(.+)$/, replace: "已开始：$1" },
	{ re: /^Wrote todos to\s+(.+)$/, replace: "已将待办写入 $1" },
	{ re: /^Todos updated from editor:\s*(\d+)\s*phase\(s\),\s*(\d+)\s*task\(s\)\.?$/, replace: "已从编辑器更新待办：$1 个阶段，$2 项任务" },
	{ re: /^Imported\s+(\d+)\s*phase\(s\),\s*(\d+)\s*task\(s\)\s*from\s+(.+?)\.?$/, replace: "已从 $3 导入 $1 个阶段，$2 项任务" },
	{ re: /^Pinned\s+(.+?)\s+to this session for\s+(.+?)\.?$/, replace: "已在本会话为 $2 固定账号 $1" },
	{ re: /^Fresh provider session started\s*\((\d+)\s+provider states?\s+pruned\)\.?$/, replace: "已开启新的提供商会话（已清理 $1 个状态）" },
	{ re: /^Cancelled MCP test for\s+"(.+)"$/, replace: '已取消对 "$1" 的 MCP 测试' },
	{ re: /^MCP test for\s+"(.+)"\s+already finished$/, replace: '对 "$1" 的 MCP 测试已结束' },
	{ re: /^Installed\s+(\S+)\s+from\s+(\S+)$/, replace: "已从 $2 安装 $1" },
	{ re: /^Installing\s+(\S+)\s+from\s+(\S+)…$/, replace: "正在从 $2 安装 $1…" },
	{ re: /^Uninstalled\s+(\S+)$/, replace: "已卸载 $1" },
	{ re: /^Uninstalling\s+(\S+)…$/, replace: "正在卸载 $1…" },
	{ re: /^Press\s+(.+?)\s+again to exit$/, replace: "再按一次 $1 退出" },
	{ re: /^No history recorded for\s+(.+?)\.?$/, replace: "$1 暂无历史记录" },
	{ re: /^No mental models on bank\s+(.+?)\.?$/, replace: "记忆库 $1 中暂无心智模型" },
	{ re: /^Advisor Status\s*\((\d+)\s+advisors?\)$/, replace: "顾问状态（$1 个顾问）" },
	{ re: /^Host name required\.\s*Usage:\s*(.+)$/, replace: "需要主机名。用法：$1" },
	{ re: /^--host is required\.\s*Usage:\s*(.+)$/, replace: "必须指定 --host。用法：$1" },
	{ re: /^Invalid --port value\.\s*Must be an integer between 1 and 65535\.?$/, replace: "无效的 --port 值，必须是 1 到 65535 之间的整数。" },
	{ re: /^Usage:\s*\/(memory|ssh|mcp)\s+(.+)$/, replace: "用法：/$1 $2" },
	{ re: /^Usage:\s*(\/\S+)(.*)$/, replace: "用法：$1$2" },
	{ re: /^mm (list|show|history|refresh|seed|reload|delete) failed:\s*(.+)$/, replace: "mm $1 失败：$2" },
	// Broad command error / failure / validation templates from full 64-file scan
	{ re: /^Unknown \/([a-z0-9:_-]+) (subcommand|verb)(?::\s*|\s+)"?([^"\n]+?)"?(?:\.\s*(.+))?$/s, replace: (_m, cmd: string, kind: string, val: string, tail?: string) => {
		const tailZh = tail ? (exactMap.get(tail) ?? (tail.startsWith("Use ") ? translateGlobal(tail) : tail)) : "";
		return `未知的 /${cmd} ${kind === "verb" ? "操作" : "子命令"}：${val}${tailZh ? `。${tailZh}` : ""}`;
	} },
	{ re: /^Unknown model:\s*(.+?)(?:\.\s*(.+))?$/, replace: (_m, sel: string, tail?: string) => `未知模型：${sel}${tail ? `。${tail}` : ""}` },
	{ re: /^Unknown debug tool\s+"([^"]+)";\s*\/debug lists them$/, replace: '未知调试工具 "$1"；输入 /debug 查看列表' },
	{ re: /^Unknown OAuth provider:\s*(.+)$/, replace: "未知 OAuth 提供商：$1" },
	{ re: /^Unknown (disposition|export format|export option|security cloud option|security operation|security plan option|security scan):\s*(.+)$/, replace: (_m, k, v) => {
		const map: Record<string, string> = {
			disposition: "处置状态",
			"export format": "导出格式",
			"export option": "导出选项",
			"security cloud option": "安全云选项",
			"security operation": "安全操作",
			"security plan option": "安全计划选项",
			"security scan": "安全扫描",
		};
		return `未知${ownValue(map, k) ?? k}：${v}`;
	} },
	{ re: /^Invalid credential id:\s*(.+)$/, replace: "无效的凭据 ID：$1" },
	{ re: /^Invalid lookback:\s*(.+)$/, replace: "无效的回溯时间范围：$1" },
	{ re: /^(--[a-z0-9-]+|[a-z0-9:_-]+)\s+requires a value$/, replace: "$1 需要提供参数值" },
	{ re: /^(--[a-z0-9-]+|[a-z0-9:_-]+)\s+requires a rationale$/, replace: "$1 需要提供理由说明" },
	{ re: /^\/([a-z0-9:_-]+)\s+takes text only;\s*remove the images to run it$/, replace: "/$1 仅接受纯文本；请先移除图片后再运行" },
	{ re: /^A \/cleanse run is already active\s*—\s*(.+?)\s+cancels it\.?$/, replace: "当前已有 /cleanse 任务在运行 — 按 $1 取消。" },
	{ re: /^Bash command failed:\s*(.+)$/, replace: "Bash 命令执行失败：$1" },
	{ re: /^Python execution failed:\s*(.+)$/, replace: "Python 执行失败：$1" },
	{ re: /^Custom share failed:\s*(.+)$/, replace: "自定义分享失败：$1" },
	{ re: /^Cannot create\s+"([^"]+)":\s*parent directory does not exist$/, replace: '无法创建 "$1"：父目录不存在' },
	{ re: /^Cannot\s+(\S+)\s+a directory while streaming\.?$/, replace: "流式输出期间无法执行目录操作（$1）。" },
	{ re: /^Directory does not exist:\s*(.+)$/, replace: "目录不存在：$1" },
	{ re: /^Not a directory:\s*(.+)$/, replace: "不是目录：$1" },
	{ re: /^No active session to\s+(\S+)\.?$/, replace: "当前没有活跃会话可执行 $1。" },
	{ re: /^Session\s+"([^"]+)"\s+not found\.?$/, replace: '未找到会话 "$1"。' },
	{ re: /^Session-only secret #(\d+) not found\.?$/, replace: "未找到当前会话专用密钥 #$1。" },
	{ re: /^No task matched\s+"([^"]+)"\.\s*Use \/todo to list current tasks\.?$/, replace: '未找到匹配 "$1" 的任务。请使用 /todo 查看当前任务。' },
	{ re: /^No task or phase matched\s+"([^"]+)"\.?$/, replace: '未找到匹配 "$1" 的任务或阶段。' },
	{ re: /^Could not parse\s+([^:]+):\s*(.+)$/s, replace: "无法解析 $1：$2" },
	{ re: /^Could not load provider accounts:\s*(.+)$/, replace: "无法加载提供商账号：$1" },
	{ re: /^Could not load stored credentials:\s*(.+)$/, replace: "无法加载已保存的凭据：$1" },
	{ re: /^Could not set the\s+(\S+)\s+icon:\s*(.+)$/, replace: "无法设置 $1 图标：$2" },
	{ re: /^Failed to (copy advisor history|copy session|create directory|export session|fetch usage data|open trace|save pending settings|share session|switch workspace|write debug transcript|write session dump|open external editor|suspend|delete session|read todos|write todos|apply the browser mode|join collab session|render collab QR code|start collab session|add SSH host|list SSH hosts|remove SSH host|list MCP servers|remove MCP server):\s*(.+)$/, replace: (_m, op, err) => {
		const map: Record<string, string> = {
			"copy advisor history": "复制顾问历史",
			"copy session": "复制会话",
			"create directory": "创建目录",
			"export session": "导出会话",
			"fetch usage data": "获取用量数据",
			"open trace": "打开追踪",
			"save pending settings": "保存待应用设置",
			"share session": "分享会话",
			"switch workspace": "切换工作区",
			"write debug transcript": "写入调试记录",
			"write session dump": "写入会话转储",
			"open external editor": "打开外部编辑器",
			suspend: "挂起进程",
			"delete session": "删除会话",
			"read todos": "读取待办",
			"write todos": "写入待办",
			"apply the browser mode": "应用浏览器模式",
			"join collab session": "加入协作会话",
			"render collab QR code": "渲染协作二维码",
			"start collab session": "启动协作会话",
			"add SSH host": "添加 SSH 主机",
			"list SSH hosts": "列出 SSH 主机",
			"remove SSH host": "移除 SSH 主机",
			"list MCP servers": "列出 MCP 服务器",
			"remove MCP server": "移除 MCP 服务器",
		};
		return `${ownValue(map, op) ?? op}失败：${err}`;
	} },
	{ re: /^Failed to (list|persist)\s+(.+?)\s+sessions?:\s*(.+)$/, replace: (_m, op, src, err) => `${op === "list" ? "列出" : "保存"} ${src} 会话失败：${err}` },
	{ re: /^Failed to (add|remove|test|enable|disable|reauth|unauth|reconnect|reload)\s+MCP server:\s*(.+)$/, replace: (_m, op: string, err: string) => {
		const map: Record<string, string> = {
			add: "添加",
			remove: "移除",
			test: "测试",
			enable: "启用",
			disable: "禁用",
			reauth: "重新授权",
			unauth: "清除授权",
			reconnect: "重连",
			reload: "重载",
		};
		return `${ownValue(map, op) ?? op} MCP 服务器失败：${err}`;
	} },
	{ re: /^Failed to reauthorize server\s+"([^"]+)":\s*(.+)$/, replace: '重新授权服务器 "$1" 失败：$2' },
	{ re: /^Connection to\s+"([^"]+)"\s+failed:\s*(.+)$/, replace: '连接 "$1" 失败：$2' },
	{ re: /^Move failed:\s*(.+)$/, replace: "移动失败：$1" },
	{ re: /^Rename failed:\s*(.+)$/, replace: "重命名失败：$1" },
	{ re: /^Install failed:\s*(.+)$/, replace: "安装失败：$1" },
	{ re: /^Uninstall failed:\s*(.+)$/, replace: "卸载失败：$1" },
	{ re: /^Login failed:\s*(.+)$/, replace: "登录失败：$1" },
	{ re: /^Logout failed:\s*(.+)$/, replace: "退出登录失败：$1" },
	{ re: /^Worktree creation failed:\s*(.+)$/, replace: "创建 worktree 失败：$1" },
	{ re: /^Marketplace error:\s*(.+)$/, replace: "插件市场错误：$1" },
	{ re: /^Plugin error:\s*(.+)$/, replace: "插件错误：$1" },
	{ re: /^Stats dashboard failed:\s*(.+)$/, replace: "统计仪表盘失败：$1" },
	{ re: /^Extension sendMessage failed:\s*(.+)$/, replace: "扩展 sendMessage 失败：$1" },
	{ re: /^Extension sendUserMessage failed:\s*(.+)$/, replace: "扩展 sendUserMessage 失败：$1" },
	{ re: /^Suspend\s*\((.+?)\)\s*is not supported on this platform$/, replace: "当前平台不支持挂起（$1）" },
	{ re: /^That command runs in the main session\s*—\s*press\s+(.+?)\s+to return first$/, replace: "该指令需在主会话中运行 — 请先按 $1 返回" },
	{ re: /^No local file backs\s+(.+)$/, replace: "$1 没有对应的本地文件" },
	{ re: /^Conversation changed before \/([a-z0-9:_-]+) ran;\s*returned it to the editor$/, replace: "在 /$1 执行前对话已变更，已退回输入框" },
	{ re: /^Failed to roll back move:\s*(.+)$/, replace: "回滚移动失败：$1" },
	{ re: /^Failed to restore source workspace after rollback:\s*workspace remains at\s*(.+)$/, replace: "回滚后无法恢复源工作区：当前仍位于 $1" },
	{ re: /^Worktree created,\s*but cleaning source checkout failed:\s*(.+)$/, replace: "已创建 worktree，但清理源工作区失败：$1" },
	{ re: /^Refresh failed for\s+(\S+):\s*(.+)$/, replace: "刷新 $1 失败：$2" },
	{ re: /^Seed failed for\s+(\S+):\s*(.+)$/, replace: "初始化 $1 失败：$2" },
	{ re: /^(.+?)\s+skipped:\s*context is already compacting$/, replace: "$1 已跳过：上下文正在压缩中" },
	{ re: /^Todo update failed:\s*(.+)$/, replace: "待办更新失败：$1" },
	{ re: /^Todo update failed\.\s*Progress may be stale until todo succeeds\.?$/, replace: "待办更新失败。在 todo 成功前进度可能已过时。" },
	{ re: /^Extension\s+(.+?)\s+failed to render:\s*(.+)$/, replace: "扩展 $1 渲染失败：$2" },
	{ re: /^Tern could not open the fork:\s*(.+)$/, replace: "Tern 无法打开分支：$1" },
	{ re: /^Tern did not confirm the fork:\s*(.+)$/, replace: "Tern 未确认打开分支：$1" },
	{ re: /^Cannot change working directory to\s+([^:]+):\s*(.+)$/, replace: "无法切换工作目录至 $1：$2" },
	{ re: /^Cannot branch \/btw:\s*(.+)$/, replace: "无法基于 /btw 创建分支：$1" },
	{ re: /^Could not start recording:\s*(.+)$/, replace: "无法开始录制：$1" },
	{ re: /^Invalid plan save path:\s*(.+)$/, replace: "无效的计划保存路径：$1" },
	{ re: /^Failed to save plan to\s+([^:]+):\s*(.+)$/, replace: "无法保存计划至 $1：$2" },
	{ re: /^Failed to (save|read|finalize approved|refine) plan:\s*(.+)$/, replace: (_m, op, err) => {
		const map: Record<string, string> = {
			save: "保存",
			read: "读取",
			"finalize approved": "定稿已批准",
			refine: "优化",
		};
		return `${ownValue(map, op) ?? op}计划失败：${err}`;
	} },
	{ re: /^Failed to open plan review:\s*(.+)$/, replace: "无法打开计划审查：$1" },
	{ re: /^Plan review failed:\s*(.+)$/, replace: "计划审查失败：$1" },
	{ re: /^Plan file not found at\s+(.+)$/, replace: "未找到计划文件：$1" },
	{ re: /^Shutdown failed:\s*(.+)$/, replace: "关闭失败：$1" },
	{ re: /^Could not move the session here from missing\s+([^:]+):\s*(.+)$/, replace: "无法从不存在的目录 $1 将会话移至此：$2" },
	{ re: /^Failed to persist\s+(.+?)\s+session$/, replace: "保存 $1 会话失败" },
	{ re: /^Selected\s+(.+?)\s+session is no longer available$/, replace: "所选的 $1 会话已不可用" },
	{ re: /^Session directory\s+(.+?)\s+is missing or cannot be entered;\s*continuing in\s+(.+)$/, replace: "会话目录 $1 不存在或无法进入；将在 $2 中继续" },
	{ re: /^Agent\s+(\S+)\s+is homed on another thread and can only be viewed from the main thread\.?$/, replace: "子智能体 $1 归属于其他线程，仅可在主线程中查看。" },
	{ re: /^Agent\s+(\S+)\s+runs outside this session:\s*open its transcript in the Agent Hub\.?$/, replace: "子智能体 $1 运行于当前会话之外：请在子智能体中心打开其记录。" },
	{ re: /^A :(\S+) suffix sets the main session's service tier;\s*unfocus the subagent first\.?$/, replace: ":$1 后缀用于设置主会话的服务层级；请先取消聚焦子智能体。" },
	{ re: /^(\/\S+|\S+)\s+is host-only during a collab session\.?$/, replace: "协作会话期间 $1 仅限房主使用。" },
	{ re: /^Security scan\s+(\S+)\s+has no SARIF result$/, replace: "安全扫描 $1 没有 SARIF 结果" },
	{ re: /^Security scan\s+(\S+)\s+has no report$/, replace: "安全扫描 $1 没有报告" },
	{ re: /^Security:\s*(.+)$/, replace: "安全：$1" },
	{ re: /^Skills:\s*(.+)$/, replace: "技能：$1" },
	{ re: /^Server\s+"([^"]+)"\s+not found in user or project config\.?$/, replace: '在用户或项目配置中未找到服务器 "$1"。' },
	{ re: /^Server\s+"([^"]+)"\s+not found\.\s*Run \/mcp list to see configured servers\.?$/, replace: '未找到服务器 "$1"。运行 /mcp list 查看已配置的服务器。' },
	{ re: /^Server\s+"([^"]+)"\s+not found\.\s+Tip:\s*Run\s+\/mcp list\s+to see available servers\.?$/s, replace: '未找到服务器 "$1"。\n\n提示：运行 /mcp list 查看可用服务器。' },
	{ re: /^\/mcp\s+(\S+)\s+requires OAuth or browser flows only available in the TUI client\.?$/, replace: "/mcp $1 需要 OAuth 或浏览器流程，仅限 TUI 客户端使用。" },
	{ re: /^\/todo\s+(\S+)\s+controls the interactive HUD and is unavailable in this mode\.?$/, replace: "/todo $1 用于控制交互式 HUD，当前模式下不可用。" },
	{ re: /^OAuth login already in progress for\s+(.+?)\.\s*Complete or cancel it before starting MCP OAuth\.?$/, replace: "$1 的 OAuth 登录正在进行中，请先完成或取消后再启动 MCP OAuth。" },
	{ re: /^Authentication required for\s+"([^"]+)",\s*but OAuth endpoints could not be discovered\.?(?:\s+Use \/mcp add (\S+) \(wizard\) or configure auth manually\.?)?$/, replace: (_m, n: string, wizard?: string) => `"${n}" 需要认证，但无法自动发现 OAuth 端点。${wizard ? `请使用 /mcp add ${wizard}（向导）或手动配置认证。` : ""}` },
	{ re: /^Use \/mcp help for available subcommands\.?$/, replace: "使用 /mcp help 查看可用子命令。" },
	{ re: /^Use \/ssh help for available subcommands\.?$/, replace: "使用 /ssh help 查看可用子命令。" },
	{ re: /^Moved to\s+(.+?)\.?$/, replace: "已切换至 $1。" },
	{ re: /^Session renamed to\s+(.+?)\.?$/, replace: "会话已重命名为 $1。" },
	// /context viewer native pre-pass templates
	{ re: /^Used\s+([\d,]+)\s+of\s+([\d,]+)\s+tokens\s*·\s*(<?\d+(?:\.\d+)?%)$/, replace: "已用 $1 / $2 Token · $3" },
	{ re: /^of\s+([\d,]+)\s+tokens\s*·\s*(<?\d+(?:\.\d+)?%)$/, replace: "/ $1 Token · $2" },
	{ re: /^([\d,]+)\s+left before auto-compaction at\s+(<?\d+(?:\.\d+)?%)$/, replace: "距自动压缩（$2）还剩 $1" },
	{ re: /^Past auto-compaction at\s+(<?\d+(?:\.\d+)?%)$/, replace: "已超过自动压缩阈值（$1）" },
	{ re: /^Auto-compaction at\s+(<?\d+(?:\.\d+)?%)\s*·\s*([\d,]+)\s+tokens$/, replace: "自动压缩阈值 $1 · $2 Token" },
	{ re: /^([\d,]+)\s+free$/, replace: "剩余 $1" },
	{ re: /^Cancel job:\s*(.+)$/, replace: "取消任务：$1" },
	{ re: /^written by\s+(.+)$/, replace: "由 $1 写入" },
	{ re: /^\+(\d+)\s+more$/, replace: "+$1 更多" },
	{ re: /^…\s*(\d+)\s+more command lines$/, replace: "… 还有 $1 行命令" },
	// Generic `<Action>  <key>` tooltip rule (e.g. `Close  esc`, `Refresh  r`, `Accept  ⇥`)
	{ re: /^([A-Za-z][A-Za-z0-9 &/'()-]{1,64})(\s{2,})([a-zA-Z0-9⌃⌥⌘⇧⎋↵⏎⇥←→↑↓+/_-]+)$/, replace: (m, action: string, gap: string, key: string) => {
		const zh = exactMap.get(action);
		return zh && zh !== action ? `${zh}${gap}${key}` : m;
	} },
	{ re: /^Debug transcript written to:\s*\n(.+)$/s, replace: "调试记录已写入：\n$1" },
	{ re: /^Next turn forced to use\s+(.+?)\.?$/, replace: "下一轮已强制使用工具 $1。" },
	{ re: /^Forgot learned skill\s+"([^"]+)"\.?$/, replace: '已忘记学习到的技能 "$1"。' },
	{ re: /^Browser mode:\s*(headless|visible)$/, replace: (_m, m) => `浏览器模式：${m === "headless" ? "无头模式" : "可见模式"}` },
	{ re: /^Tool output expansion:\s*(enabled|disabled)$/, replace: (_m, s) => `工具输出展开：${s === "enabled" ? "已开启" : "已关闭"}` },
	{ re: /^Logout skipped:\s*no stored credentials for\s+(.+?)\.(.*)$/, replace: "已跳过退出登录：没有已保存的 $1 凭据。$2" },
	{ re: /^Logout skipped:\s*(.+?)\s+is no longer stored for\s+(.+?)\.?$/, replace: "已跳过退出登录：$2 中已不存在 $1。" },
	{ re: /^(\S+)\s+is no longer available to pin\.?$/, replace: "$1 已不可用于固定。" },
	// Autoresearch notifications & git warnings (`autoresearch/index.ts`, `autoresearch/git.ts`)
	{ re: /^Reset worktree to baseline\s+([^\s.]+)\.?$/, replace: "已将工作树重置至基线 $1。" },
	{ re: /^Failed to reset worktree to baseline:\s*(.+)$/, replace: "重置工作树至基线失败：$1" },
	{ re: /^Unable to inspect git status before starting autoresearch:\s*(.+)$/, replace: "启动自动研究前无法检查 Git 状态：$1" },
	{ re: /^Failed to create autoresearch branch\s+(\S+):\s*(.+)$/, replace: "创建自动研究分支 $1 失败：$2" },
	{ re: /^Worktree is dirty\s*\((.+?)\)\.\s*Commit or stash these changes before starting autoresearch\s*—\s*a fresh autoresearch\/\* branch needs a clean baseline\.?$/, replace: "工作树存在未提交修改（$1）。启动自动研究前请先提交或暂存 — 新的 autoresearch/* 分支需要干净基线。" },
	{ re: /^Mental Models\s+—\s+(.+)$/, replace: "心智模型 — $1" },
	{ re: /^History\s+—\s+(.+)$/, replace: "历史记录 — $1" },
	{ re: /^Mental model not found:\s*(.+)$/, replace: "未找到心智模型：$1" },
	{ re: /^Memory queue is not available for the\s+(.+?)\s+backend\.?$/, replace: "$1 后端不支持记忆队列。" },
	{ re: /^Memory\s+(clear|enqueue|queue|sync|stats|diagnose)\s+failed:\s*(.+)$/, replace: (_m, op, err) => {
		const map: Record<string, string> = { clear: "清空", enqueue: "入队", queue: "查看队列", sync: "同步", stats: "统计", diagnose: "诊断" };
		return `记忆${ownValue(map, op) ?? op}失败：${err}`;
	} },
	{ re: /^Refresh queued for mental model\s+(.+?)\.?$/, replace: "已将心智模型 $1 加入刷新队列" },
	// Mid-turn steering / follow-up / queued status notices (`input-controller.ts`, `ui-helpers.ts`)
	{ re: /^Queued\s+(\d+)\s+messages?\s+for after compaction\.?$/, replace: "已排队 $1 条消息，将在压缩上下文后发送" },
	{ re: /^Queued\s+(\d+)\s+messages?\s+for when the agent yields\.?$/, replace: "已排队 $1 条消息，将在智能体本轮结束后发送" },
	{ re: /^Sent first message;\s*queued\s+(\d+)\s+for later yields\.?$/, replace: "已发送首条消息；其余 $1 条已排队等待后续回合" },
	{ re: /^Failed to send queued messages?:\s*(.+)$/, replace: "发送排队消息失败：$1" },
	{ re: /^Edit\s{2,}(.+)$/, replace: "编辑  $1" },
	{ re: /^Deleted mental model\s+(.+?)\s+from bank\s+(.+?)\.?$/, replace: "已从记忆库 $2 删除心智模型 $1" },
	{ re: /^Seeded\s+(\d+)\s+new mental model\(s\);\s*(\d+)\s+already present\.?$/, replace: "已初始化 $1 个新心智模型；$2 个已存在" },
	{ re: /^Copied\s+(.+?)\s+to clipboard$/, replace: "已将 $1 复制到剪贴板" },
	{ re: /^Copied \/btw\s+(.+?)\s+to clipboard$/, replace: "已将 /btw $1 复制到剪贴板" },
	{ re: /^Opening\s+(.+?):\s*(.+)$/, replace: "正在打开 $1：$2" },
	{ re: /^New version\s+(\S+)\s+is available\.\s*Run:?$/, replace: "发现新版本 $1，请运行：" },
	{ re: /^New version\s+(\S+)\s+is available\.\s*Run:\s*(.+)$/, replace: "发现新版本 $1，请运行：$2" },
	{ re: /^·\s*New version\s+(\S+)\s+is available\.\s*Run$/, replace: "· 发现新版本 $1，请运行" },
	{ re: /^The agent finished:\s*sent it\s+(.+)$/, replace: "智能体已完成：已发送 $1" },
	{ re: /^The agent stopped:\s*(.+?)\s+went back to the editor$/, replace: "智能体已停止：$1 已退回输入框" },
	{ re: /^Left out\s+(\d+)\s+blank placeholder images?$/, replace: "已忽略 $1 张空白占位图片" },
	{ re: /^Kept\s+(\d+)\s+of\s+(\d+)\s+from\s+(.+?)\.(.*)$/, replace: "已从 $3 保留 $1 / $2$4" },
	{ re: /^Agent\s+(\S+)\s+is\s+(\S+);\s*returned to\s+(.+)$/, replace: "智能体 $1 状态：$2；已返回 $3" },
	{ re: /^Copy failed:\s*(.+)$/, replace: "复制失败：$1" },
	{ re: /^Load older failed:\s*(.+)$/, replace: "加载更早日志失败：$1" },
	// Fallback for short `<Label> failed: <error>` notices (kept AFTER all specific `failed:` rules)
	{ re: /^([A-Za-z0-9][A-Za-z0-9 _/:.-]{0,38})\s+failed:\s*(.+)$/, replace: (_m, lbl: string, err: string) => `${lbl} 失败：${err}` },

	// Dynamic slash-command autocomplete descriptions (`getTuiAutocompleteDescription`)
	// Format: "<命令功能说明>。当前状态：<动态值>" — explains what the command DOES, not just its current option.
	{ re: /^Model:\s*none selected$/, replace: "修改模型。当前未选择模型" },
	{ re: /^Model:\s*(.+)$/, replace: "修改模型。当前模型：$1" },
	{ re: /^Advisor:\s*on\s*\((\d+)\s+advisors?\)$/, replace: "管理顾问模型。当前状态：已开启（$1 个顾问）" },
	{ re: /^Advisor:\s*on\s*\((.+)\)$/, replace: "管理顾问模型。当前状态：已开启（$1）" },
	{ re: /^Advisor:\s*configured,\s*no model$/, replace: "管理顾问模型。当前状态：已配置（未选模型）" },
	{ re: /^Advisor:\s*off$/, replace: "管理顾问模型。当前状态：关" },
	{ re: /^Collab:\s*hosting\s*\((\d+)\s+guests?\)$/, replace: "协作分享会话。当前状态：主持中（$1 位访客）" },
	{ re: /^Collab:\s*read-only guest$/, replace: "协作分享会话。当前状态：只读访客" },
	{ re: /^Collab:\s*guest$/, replace: "协作分享会话。当前状态：访客" },
	{ re: /^Collab:\s*off$/, replace: "协作分享会话。当前状态：关" },
	{ re: /^Leave collab:\s*hosting$/, replace: "退出当前协作。当前状态：结束主持" },
	{ re: /^Leave collab:\s*guest$/, replace: "退出当前协作。当前状态：离开房间" },
	{ re: /^Leave collab:\s*not in collab$/, replace: "退出当前协作。当前状态：不在协作中" },
	{ re: /^Browser:\s*disabled$/, replace: "切换浏览器模式。当前状态：已禁用" },
	{ re: /^Browser:\s*headless$/, replace: "切换浏览器模式。当前状态：无头模式" },
	{ re: /^Browser:\s*visible$/, replace: "切换浏览器模式。当前状态：可见模式" },
	{ re: /^Force:\s*no active tools$/, replace: "强制下一轮使用指定工具。当前无活跃工具" },
	{ re: /^Force:\s*(\d+)\s+active tools?$/, replace: "强制下一轮使用指定工具。当前有 $1 个活跃工具" },
	{ re: /^Compact:\s*context\s+(\d+)%\s+used$/, replace: "压缩上下文以节省 Token。当前已用：$1%" },
	{ re: /^Compact:\s*context unavailable$/, replace: "压缩上下文以节省 Token。当前上下文不可用" },
	{ re: /^Clear:\s*drop context,\s*keep session$/, replace: "清空上下文并保留当前会话" },
	{ re: /^Clear:\s*unavailable while streaming$/, replace: "清空上下文并保留会话。当前输出流进行中不可用" },
	{ re: /^Fresh:\s*ready$/, replace: "请求全新上下文窗口。当前状态：就绪" },
	{ re: /^Fresh:\s*unavailable while streaming$/, replace: "请求全新上下文窗口。当前输出流进行中不可用" },
	{ re: /^Reload:\s*changes held to fold;\s*\/reload applies them now$/, replace: "重载配置与扩展。当前有待折叠变更，运行 /reload 立即生效" },
	{ re: /^Reload:\s*nothing held to fold;\s*picks up disk edits$/, replace: "重载配置与扩展。当前无待折叠变更，将读取磁盘修改" },
	{ re: /^Extended context:\s*(on|off)$/, replace: (_m, s) => `切换扩展上下文窗口。当前状态：${s === "on" ? "开" : "关"}` },
	{ re: /^Skill listing:\s*(on|off)$/, replace: (_m, s) => `切换提示词中的技能列表。当前状态：${s === "on" ? "开" : "关"}` },
	{ re: /^Fast:\s*(on|off)$/, replace: (_m, s) => `切换快速服务层级。当前状态：${s === "on" ? "开" : "关"}` },
	{ re: /^Ultrafast:\s*(on|off)$/, replace: (_m, s) => `切换极速服务层级。当前状态：${s === "on" ? "开" : "关"}` },
	{ re: /^Slow:\s*(on|off)$/, replace: (_m, s) => `切换慢速服务层级。当前状态：${s === "on" ? "开" : "关"}` },
	{ re: /^(Fast|Ultrafast|Slow):\s*unavailable for\s+(.+)$/, replace: (_m, label, model) => `切换${label === "Fast" ? "快速" : label === "Ultrafast" ? "极速" : "慢速"}服务层级。当前 ${model} 不支持` },
	{ re: /^Goal:\s*off$/, replace: "切换目标模式。当前状态：关" },
	{ re: /^Goal:\s*disabled in settings$/, replace: "切换目标模式。当前已在设置中禁用" },
	{ re: /^Goal:\s*blocked by\s+(plan|precise|vibe)\s+mode$/, replace: (_m, mode) => `切换目标模式。当前被 ${mode} 模式阻止` },
	{ re: /^Goal:\s*([a-z_]+)\s*\((.+)\)$/, replace: (_m, st, detail) => `切换目标模式。当前状态：${translateShortValue(st)}（${detail}）` },
	{ re: /^Plan:\s*off$/, replace: "切换计划模式（先规划再执行）。当前状态：关" },
	{ re: /^Plan:\s*disabled in settings$/, replace: "切换计划模式（先规划再执行）。当前已在设置中禁用" },
	{ re: /^Plan:\s*blocked by\s+(goal|precise|vibe)\s+mode$/, replace: (_m, mode) => `切换计划模式（先规划再执行）。当前被 ${mode} 模式阻止` },
	{ re: /^Plan:\s*on\s*\((.+)\)$/, replace: "切换计划模式（先规划再执行）。当前状态：已开启（$1）" },
	{ re: /^Plan:\s*on$/, replace: "切换计划模式（先规划再执行）。当前状态：已开启" },
	{ re: /^Plan review:\s*available$/, replace: "打开最新计划审阅。当前状态：可用" },
	{ re: /^Plan review:\s*plan mode inactive$/, replace: "打开最新计划审阅。当前未处于计划模式" },
	{ re: /^Precise:\s*off$/, replace: "切换精确模式。当前状态：关" },
	{ re: /^Precise:\s*on$/, replace: "切换精确模式。当前状态：开" },
	{ re: /^Precise:\s*blocked by\s+(goal|plan|vibe)\s+mode$/, replace: (_m, mode) => `切换精确模式。当前被 ${mode} 模式阻止` },
	{ re: /^Vibe:\s*off$/, replace: "切换 Vibe 工作模式。当前状态：关" },
	{ re: /^Vibe:\s*on$/, replace: "切换 Vibe 工作模式。当前状态：开" },
	{ re: /^Vibe:\s*blocked by\s+(goal|plan|precise)\s+mode$/, replace: (_m, mode) => `切换 Vibe 工作模式。当前被 ${mode} 模式阻止` },
	{ re: /^Loop:\s*off$/, replace: "切换循环自动执行模式。当前状态：关" },
	{ re: /^Loop:\s*paused$/, replace: "切换循环自动执行模式。当前状态：已暂停" },
	{ re: /^Loop:\s*on\s*\(repeating prompt\)$/, replace: "切换循环自动执行模式。当前已开启（重复提示词）" },
	{ re: /^Loop:\s*on\s*\(waiting for next prompt\)$/, replace: "切换循环自动执行模式。当前已开启（等待下一条提示词）" },
	{ re: /^Loop:\s*on\s*\((.+)\)$/, replace: "切换循环自动执行模式。当前已开启（$1）" },
	{ re: /^Presets:\s*none saved$/, replace: "管理模型预设。当前暂无已保存预设" },
	{ re: /^Presets:\s*(\d+)\s+saved$/, replace: "管理模型预设。当前已保存：$1 个" },
	{ re: /^Thinking:\s*model default$/, replace: "设置推理强度。当前思考强度：模型默认" },
	{ re: /^Thinking:\s*(.+)$/, replace: (_m, lvl) => `设置推理强度。当前思考强度：${translateThinkingLabel(lvl)}` },
	// Live working / retry / compaction / error-banner messages
	{ re: /^Retrying\s*\((\d+)\/(\d+)\)\s+in\s+([^\s·)…]+)(…)?(?:\s*\(([^)]+?)\s+to cancel\))?\.?$/, replace: (_m, a: string, b: string, d: string, ell?: string, cancelKey?: string) => `正在重试（${a}/${b}），${d}后重试${ell ?? ""}${cancelKey ? `（按 ${cancelKey} 取消）` : ""}` },
	{ re: /^Compacting context in the background\s*\((.+?)\s+to cancel\)$/, replace: "正在后台压缩上下文（按 $1 取消）" },
	{ re: /^Thinking for\s+(.+)$/, replace: "思考耗时 $1" },
	{ re: /^Thought for\s+(.+)$/, replace: "思考了 $1" },
	{ re: /^Retrying\s*\((\d+)\/(\d+)\):\s*(.+)$/, replace: (_m, a, b, err) => `正在重试（${a}/${b}）：${translateErrorText(err)}` },
	{ re: /^Retrying\s*·\s*attempt\s+(\d+)\s+of\s+(\d+)$/, replace: "正在重试 · 第 $1 / $2 次" },
	{ re: /^Retry failed after\s+(\d+)\s+attempts?:\s*(.+)$/, replace: (_m, n, err) => `重试 ${n} 次后失败：${translateErrorText(err)}` },
	{ re: /^Retry budget exhausted after\s+(\d+)\s+attempts?$/, replace: "重试次数已耗尽（共 $1 次）" },
	{ re: /^(\d+)\s+tool calls?\s+elided\s*—\s*no result on this branch$/, replace: "已省略 $1 次工具调用 — 当前分支无结果" },
	{ re: /^…\s*\+(\d+)\s+more lines\s*\((.+?)\s+to expand\)$/, replace: "… 还有 $1 行（$2 展开）" },
	{ re: /^…\s*(\d+)\s+more lines?$/, replace: "… 还有 $1 行" },
	{ re: /^…\s*(\d+)\s+earlier lines?$/, replace: "… 隐藏前 $1 行" },
	{ re: /^Context:\s*unavailable$/, replace: "查看上下文占用详情。当前不可用" },
	{ re: /^Context:\s*(\d+)%\s*\(([^/]+)\/([^)]+)\)$/, replace: "查看上下文占用详情。当前：$1%（$2 / $3）" },
	{ re: /^Jobs:\s*none$/, replace: "查看后台任务。当前无任务" },
	{ re: /^Jobs:\s*(\d+)\s+running,\s*(\d+)\s+recent$/, replace: "查看后台任务。当前：$1 个运行中，$2 个近期" },
	{ re: /^Scheduled:\s*(\d+)$/, replace: "管理定时提示词。当前已定时：$1 个" },
	{ re: /^Todos:\s*none$/, replace: "管理待办清单。当前无待办" },
	{ re: /^Todos:\s*(\d+)\s+open\s*\((\d+)\s+in progress,\s*(\d+)\s+done\)$/, replace: "管理待办清单。当前：$1 项未完成（$2 项进行中，$3 项已完成）" },
	{ re: /^Tools:\s*none available$/, replace: "查看可用工具。当前无可用工具" },
	{ re: /^Tools:\s*(\d+)\s+active\s*\/\s*(\d+)\s+available$/, replace: "查看可用工具。当前：$1 个启用 / $2 个可用" },
	{ re: /^Login:\s*choose provider$/, replace: "登录模型提供商。当前状态：选择提供商" },
	{ re: /^Login:\s*waiting for\s+(.+?)\s+callback$/, replace: "登录模型提供商。当前状态：等待 $1 回调" },
	{ re: /^Provider:\s*(.+)$/, replace: "提供商：$1" },
	{ re: /^Session:\s*(.+)$/, replace: "会话：$1" },
	{ re: /^Theme:\s*(.+)$/, replace: "主题：$1" },
	{ re: /^Search:\s*(.+)$/, replace: "搜索：$1" },
	{ re: /^Filter:\s*(.+)$/, replace: "筛选：$1" },
	{ re: /^Error:\s*(.+)$/, replace: "错误：$1" },
	{ re: /^Warning:\s*(.+)$/, replace: "警告：$1" },
	{ re: /^Note:\s*(.+)$/, replace: "说明：$1" },
	{ re: /^Preview:\s*(.*)$/, replace: (_m, rest) => (rest ? `预览：${rest}` : "预览：") },
	{ re: /^Press\s+(.+?)\s+to\s+(.+)$/, replace: (_m, key, action) => `按 ${key} ${translateAction(action)}` },
	{ re: /^No\s+matching\s+(.+)$/, replace: (m, noun: string) => {
		const zh = translateNoun(noun);
		return zh === noun ? m : `没有匹配的${zh}`;
	} },
	{ re: /^No\s+(.+?)\s+available$/, replace: (m, noun: string) => {
		const zh = translateNoun(noun);
		return zh === noun ? m : `暂无可用的${zh}`;
	} },
	{ re: /^No\s+(.+?)\s+found$/, replace: (m, noun: string) => {
		const zh = translateNoun(noun);
		return zh === noun ? m : `未找到${zh}`;
	} },
	{ re: /^Loading\s+(.+?)…$/, replace: (_m, noun) => `正在加载${translateNoun(noun)}…` },
	{ re: /^Loading\s+(.+?)\.\.\.$/, replace: (_m, noun) => `正在加载${translateNoun(noun)}…` },
	{ re: /^Searching\s+(.+?)…$/, replace: (_m, noun) => `正在搜索${translateNoun(noun)}…` },
	{ re: /^Checking\s+(.+?)…$/, replace: (_m, noun) => `正在检查${translateNoun(noun)}…` },
	{ re: /^Saving\s+(.+?)…$/, replace: (_m, noun) => `正在保存${translateNoun(noun)}…` },
	{ re: /^Connecting to\s+(.+?)…$/, replace: "正在连接 $1…" },
	// Marketplace / plugin / setup / modes / controllers / slash-commands templates (v0.5.0 sweep)
	{ re: /^No mental models opted into auto-refresh;\s*(\d+)\s+curated model\(s\) left untouched\.\s*Pass an explicit id to refresh one of them\.?$/, replace: "没有启用自动刷新的心智模型；已保留 $1 个精选模型未改动。如需刷新请显式传入 id。" },
	{ re: /^Refresh queued for\s+(\d+)\/(\d+)\s+auto-refresh model\(s\)(?:;\s*skipped\s+(\d+)\s+curated model\(s\))?\.?$/, replace: (_m, q: string, t: string, s?: string) => `已将 ${q}/${t} 个自动刷新模型加入刷新队列${s ? `；跳过 ${s} 个精选模型` : ""}。` },
	{ re: /^No built-in seeds apply to scoping=(\S+)\.?$/, replace: "没有适用于 scoping=$1 的内置种子。" },
	{ re: /^Opened a fork in\s+([^,]+),\s*but\s+(.+?)\s+This session continues here\.?$/, replace: "已在 $1 中打开分支，但 $2 当前会话将在此继续。" },
	{ re: /^Opened a fork in\s+([^(]+)\s*\(([^)]+)\);\s*this session continues here\.?$/, replace: "已在 $1（$2）中打开分支；当前会话将在此继续。" },
	{ re: /^Could not open a fork in\s+([^:.]+):\s*(.+)$/, replace: "无法在 $1 中打开分支：$2" },
	{ re: /^Could not open a fork in\s+([^.]+)\.\s*See logs for details\.?$/, replace: "无法在 $1 中打开分支，详情请查看日志。" },
	{ re: /^Session forked into a new\s+(.+?)\.?$/, replace: "会话已分支至新 $1。" },
	{ re: /^Session forked\s*·\s*return to original:\s*(.+?)\s+or\s+\/resume\s+(\S+)$/, replace: "会话已创建分支 · 返回原会话：$1 或 /resume $2" },
	{ re: /^Forked into a new session\s*·\s*\/resume\s+(\S+)\s+returns$/, replace: "已分支至新会话 · /resume $1 返回" },
	{ re: /^Context reset\s*—\s*(\d+)\s+(\S+)\s+dropped;\s*session continues\.?$/, replace: "上下文已重置 — 已丢弃 $1 条$2；会话继续。" },
	{ re: /^Bash command completed,\s*but OMP failed to update its working directory:\s*(.+)$/, replace: "Bash 命令已完成，但 OMP 未能更新工作目录：$1" },
	{ re: /^(.+?)\s+cancelled:\s*(.+)$/, replace: "$1已取消：$2" },
	{ re: /^(.+?)\s+cancelled$/, replace: "$1已取消" },
	{ re: /^(.+?)\s+failed;\s*continuing without maintenance$/, replace: "$1失败；将在不执行维护的情况下继续" },
	{ re: /^Fallback:\s*(\S+)\s*->\s*(\S+)(.*)$/, replace: "已回退：$1 -> $2$3" },
	{ re: /^Stopped waiting\s*·\s*(\d+)\s+background jobs?\s+still running\s*\(\/jobs\)$/, replace: "已停止等待 · 仍有 $1 个后台任务在运行 (/jobs)" },
	{ re: /^Tool\s+"([^"]+)":\s*(.+)$/, replace: '工具 "$1"：$2' },
	{ re: /^Extension\s+"([^"]+)":\s*(.+)$/, replace: '扩展 "$1"：$2' },
	{ re: /^Reused secret\s+(\S+)$/, replace: "已复用密钥 $1" },
	{ re: /^Protected as ephemeral\s+(\S+)\s*\(this session only\)$/, replace: "已作为临时密钥 $1 保护（仅限当前会话）" },
	{ re: /^WATCHDOG\.yml:\s*(.+)$/, replace: "WATCHDOG.yml：$1" },
	{ re: /^Task subagent model\s*\(session-only\):\s*(\S+)\.\s*Use \/agents to persist\.?$/, replace: "子智能体模型（仅当前会话）：$1。使用 /agents 持久化。" },
	{ re: /^(Global |Project )?(default|smol|slow|vision|plan|commit|tiny|memory|task|advisor|widget|image|web|speech|dictation|judge)\s+model:\s*(\S+)\s*\(this session\)$/, replace: (_m, sc: string | undefined, r: string, model: string) => `${sc === "Global " ? "全局 " : sc === "Project " ? "项目 " : ""}${ownValue(MODEL_HUB_TAG_MAP, r) ?? r}模型：${model}（当前会话）` },
	{ re: /^(Global |Project )?(default|smol|slow|vision|plan|commit|tiny|memory|task|advisor|widget|image|web|speech|dictation|judge)\s+model:\s*(.+)$/, replace: (_m, sc: string | undefined, r: string, model: string) => `${sc === "Global " ? "全局 " : sc === "Project " ? "项目 " : ""}${ownValue(MODEL_HUB_TAG_MAP, r) ?? r}模型：${model}` },
	{ re: /^(default|smol|slow|vision|plan|commit|tiny|memory|task|advisor|widget|image|web|speech|dictation|judge)\s+role cleared\s*\(this session\)$/, replace: (_m, r: string) => `已清除 ${ownValue(MODEL_HUB_TAG_MAP, r) ?? r} 角色（当前会话）` },
	{ re: /^(Global |Project )?(default|smol|slow|vision|plan|commit|tiny|memory|task|advisor|widget|image|web|speech|dictation|judge)\s+role cleared\s*—\s*auto-selection applies$/, replace: (_m, sc: string | undefined, r: string) => `已清除 ${sc === "Global " ? "全局 " : sc === "Project " ? "项目 " : ""}${ownValue(MODEL_HUB_TAG_MAP, r) ?? r} 角色 — 将自动选择` },
	{ re: /^([a-z0-9_-]+)\s+fallbacks:\s*(.+)$/, replace: (_m, r: string, ch: string) => `${ownValue(MODEL_HUB_TAG_MAP, r) ?? r}回退链：${ch}` },
	{ re: /^([a-z0-9_-]+)\s+fallbacks cleared$/, replace: (_m, r: string) => `已清除 ${ownValue(MODEL_HUB_TAG_MAP, r) ?? r} 回退链` },
	{ re: /^Quick-switch cycle:\s*(.+)$/, replace: "快捷切换轮换：$1" },
	{ re: /^Quick-switch cycle cleared$/, replace: "已清除快捷切换轮换" },
	{ re: /^(\S+)\s+icon (reset|saved)$/, replace: (_m, name: string, act: string) => `已${act === "reset" ? "重置" : "保存"} ${name} 图标` },
	{ re: /^Compaction limit for\s+([^:]+):\s*(.+)$/, replace: "$1 的压缩阈值：$2" },
	{ re: /^Resumed session,\s*moved here from missing\s+(.+)$/, replace: "已恢复会话，并从不存在的目录 $1 移至此" },
	{ re: /^Spending 1 saved reset for\s+([^(]+)\s*\(([^)]+)\)…$/, replace: "正在为 $1（$2）消耗 1 次已保存的重置额度…" },
	{ re: /^Starting sign-in:\s*(.+?)…$/, replace: "正在开始登录：$1…" },
	{ re: /^No stored OAuth accounts for\s+([^.]+)\.\s*Use \/login to add one\.?$/, replace: "没有已保存的 $1 OAuth 账号。请使用 /login 添加。" },
	{ re: /^No stored OAuth accounts for\s+([^.]+)\.\s*Current auth comes from\s+([^.]+)\.?$/, replace: "没有已保存的 $1 OAuth 账号，当前认证来自 $2。" },
	{ re: /^Could not load saved resets:\s*(.+)$/, replace: "无法加载已保存的重置额度：$1" },
	{ re: /^Reset failed for\s+([^:]+):\s*(.+)$/, replace: "为 $1 重置失败：$2" },
	{ re: /^Dispatched background tan\s+(\S+)$/, replace: "已派发后台分支任务 $1" },
	{ re: /^Appended to\s+([^:]+):\s*(.+)$/, replace: "已追加到 $1：$2" },
	{ re: /^Marked all tasks\s+([a-z_]+)\.?$/, replace: (_m, st: string) => `已将所有任务标记为${translateShortValue(st)}。` },
	{ re: /^Marked phase\s+(.+?)\s+(completed|pending|in_progress|cancelled)\.?$/, replace: (_m, ph: string, st: string) => `已将阶段 ${ph} 标记为${st === "completed" ? "已完成" : st === "in_progress" ? "进行中" : st === "cancelled" ? "已取消" : "待办"}。` },
	{ re: /^Marked\s+(completed|pending|in_progress|cancelled):\s*(.+)$/, replace: (_m, st: string, body: string) => `已标记为${st === "completed" ? "已完成" : st === "in_progress" ? "进行中" : st === "cancelled" ? "已取消" : "待办"}：${body}` },
	{ re: /^Collab:\s*(.+?)\s*—\s*(https?:\/\/\S+|\S+)$/, replace: "协作：$1 — $2" },
	{ re: /^In a collab session as a\s+(read-only )?guest\s*\(\/leave to exit\)$/, replace: (_m, ro?: string) => `当前作为${ro ? "只读" : ""}访客在协作会话中（输入 /leave 退出）` },
	{ re: /^Browser mode set to\s+(headless|visible),\s*but applying it failed:\s*(.+)$/, replace: (_m, mode: string, err: string) => `浏览器模式已设为${mode === "headless" ? "无头模式" : "可见模式"}，但应用失败：${err}` },
	{ re: /^Opening\s+(https?:\/\/\S+)$/, replace: "正在打开 $1" },
	{ re: /^Resumed after\s+(\S+)\s*—\s*agents are running again\.?$/, replace: "暂停 $1 后已恢复 — 智能体继续运行。" },
	{ re: /^(.+?)\s+queued for when the agent yields$/, replace: "$1已排队，将在智能体本轮结束后执行" },
	{ re: /^Prewalk on:\s*switching to\s+(\S+)\s+at the next edit\/write\s*\(todo-gated\)\.?$/, replace: "已开启 Prewalk：将在下次 edit/write 时切换至 $1（受待办门控）。" },
	{ re: /^(\S+)\s+expects\s+(.+?),\s*or default\.?$/, replace: "$1 需要参数 $2 或 default。" },
	{ re: /^OAuth login already in progress(?:\s+for\s+([^.]+))?\.\s*Paste the redirect URL with \/login <url>\.?$/, replace: (_m, p?: string) => `${p ? `${p} ` : ""}OAuth 登录正在进行中。请使用 /login <url> 粘贴回调 URL。` },
	{ re: /^Installing\s+([^…]+)…$/, replace: "正在安装 $1…" },
	{ re: /^Added marketplace:\s*(.+)$/, replace: "已添加插件市场：$1" },
	{ re: /^Removed marketplace:\s*(.+)$/, replace: "已移除插件市场：$1" },
	{ re: /^Updated marketplace:\s*(.+)$/, replace: "已更新插件市场：$1" },
	{ re: /^Updated\s+(\d+)\s+marketplace\(s\)$/, replace: "已更新 $1 个插件市场" },
	{ re: /^Upgraded\s+(\S+)\s+to\s+(\S+)$/, replace: "已将 $1 升级至 $2" },
	{ re: /^Upgraded\s+(\d+)\s+plugin\(s\):$/, replace: "已升级 $1 个插件：" },
	{ re: /^Added MCP server\s+"([^"]+)"\s*\(([^)]+)\)\.?$/, replace: '已添加 MCP 服务器 "$1"（$2）。' },
	{ re: /^Server\s+"([^"]+)"\s+(enabled|disabled)(?:\s*\(([^)]+)\s+config\))?\.?$/, replace: (_m, n: string, st: string, sc?: string) => `服务器 "${n}" 已${st === "enabled" ? "启用" : "禁用"}${sc ? `（${sc} 配置）` : ""}。` },
	{ re: /^Added SSH host\s+"([^"]+)"\s*\(([^)]+)\)\.?$/, replace: '已添加 SSH 主机 "$1"（$2）。' },
	{ re: /^Exported security scan\s+(\S+)\s+to\s+(.+?)\.?$/, replace: "已将安全扫描 $1 导出至 $2。" },
	{ re: /^Codex Security cloud scan\s+(\S+)\s+started for\s+([^.]+)\.\s*This consumes cloud scan allowance\.?$/, replace: "已为 $2 启动 Codex Security 云扫描 $1。此操作将消耗云扫描额度。" },
	{ re: /^Imported\s+(\d+)\s+Codex Security cloud finding\(s\)\s+as security scan\s+(\S+)\.?$/, replace: "已将 $1 条 Codex Security 云端发现导入为安全扫描 $2。" },
	{ re: /^Imported\s+(\d+)\s+finding\(s\)\s+as security scan\s+(\S+)\.?$/, replace: "已将 $1 条发现导入为安全扫描 $2。" },
	{ re: /^Finding\s+(\S+)\s+disposition is now\s+(\S+)\.?$/, replace: "发现项 $1 的处置状态现已更新为 $2。" },
	{ re: /^Security plan\s+(\S+)\s+is ready\.\s*Fingerprint:\s*([^.]+)\.?$/, replace: "安全计划 $1 已就绪。指纹：$2。" },
	{ re: /^Security scan\s+(\S+)\s+started as\s+(\S+)\.?$/, replace: "安全扫描 $1 已启动，操作 ID：$2。" },
	{ re: /^Copy not available in ACP mode;\s*printing instead:\n\n([\s\S]*)$/, replace: (_m, body: string) => `ACP 模式下无法复制，改为直接输出：\n\n${body === "No todos." ? "暂无待办事项。" : body}` },
	{ re: /^Run all\s+(\d+)\s+discovered checker\(s\)$/, replace: "运行全部 $1 个已发现的检查器" },
	{ re: /^Last\s+(\d+)\s+Releases$/, replace: "最近 $1 个版本" },
	{ re: /^Image not found at\s+(.+)$/, replace: "未找到图片：$1" },
	{ re: /^Pasted\s+(\d+)\s+lines$/, replace: "已粘贴 $1 行" },
	{ re: /^(.+?)\s+already exists\.\s*Overwrite it\?$/, replace: "$1 已存在，是否覆盖？" },
	{ re: /^Run\s+([a-z0-9:_-]+)\s+skill$/, replace: "运行 $1 技能" },
	{ re: /^Unknown \/shake mode\s+"([^"]+)"\.\s*Use elide, images, or thinking\.?$/, replace: '未知的 /shake 模式 "$1"。请使用 elide、images 或 thinking。' },
	{ re: /^\/ratchet needs the\s+(.+?)\s+tool active\.?$/, replace: "/ratchet 需要先启用 $1 工具。" },
	{ re: /^Invalid preset name\s+"([^"]+)":\s*use a letter,\s*then letters,\s*digits,\s*- or _$/, replace: '无效的预设名称 "$1"：须以字母开头，后接字母、数字、- 或 _' },
	{ re: /^Preset\s+"([^"]+)"\s+is defined by a project or --config file;\s*remove it there$/, replace: '预设 "$1" 定义于项目或 --config 文件，请在该处移除' },
	{ re: /^Preset not found:\s*(.+)$/, replace: "未找到预设：$1" },
	{ re: /^Replace the saved value for\s+@s:(\S+)\?$/, replace: "是否替换 @s:$1 的已保存值？" },
	{ re: /^No learned skills in\s+([^.]+)\.?$/, replace: "$1 中暂无学习到的技能。" },
	{ re: /^Learned skills\s*\(([^)]+)\):$/, replace: "学习到的技能（$1）：" },
	{ re: /^Unknown thinking level:\s*([^.]+)\.\s*Available:\s*(.+)$/, replace: "未知的推理强度：$1。可选值：$2" },
	{ re: /^Invalid --scope value:\s*"([^"]+)"\.\s*Must be "user" or "project"\.?$/, replace: '无效的 --scope 值："$1"。必须为 "user" 或 "project"。' },
	{ re: /^Unknown flag:\s*"([^"]+)"\.\s*(.+)$/, replace: '未知参数："$1"。$2' },
	{ re: /^Unexpected argument:\s*"([^"]+)"\.\s*(.+)$/, replace: '意外的参数："$1"。$2' },
	{ re: /^Provide --url or -- <command\.\.\.> for non-interactive add\.\s*(.+)$/, replace: "非交互式添加请提供 --url 或 -- <command...>。$1" },
	{ re: /^Missing (port|host)\.\s*(.+)$/, replace: (_m, k: string, u: string) => `缺少 ${k === "port" ? "端口" : "主机"}。${translateGlobal(u)}` },
	{ re: /^Dashboard available at:\s*(\S+)\s*\(sessions sync in the background\)$/, replace: "仪表盘已就绪：$1（会话将在后台同步）" },
	{ re: /^Dashboard already running at:\s*(\S+)\s*\(requested\s+(\S+)\s+ignored\)\s*\(sessions sync in the background\)$/, replace: "仪表盘已在运行：$1（已忽略请求地址 $2，会话将在后台同步）" },
	{ re: /^Unknown reset provider\s+"([^"]+)"(.*)$/, replace: '未知的重置提供商 "$1"$2' },
	{ re: /^No stored account matches\s+"([^"]+)"(.*)$/, replace: '没有匹配 "$1" 的已保存账号$2' },
	// Dock / Status / Composer / Fleet / Setup / Apps / Overlays templates (v0.5.0 sweep)
	{ re: /^\+(\d+)\s+lines?$/, replace: "+$1 行" },
	{ re: /^(\d+)\s+chars?$/, replace: "$1 字符" },
	{ re: /^Asking the side question\s*·\s*back to the chat\s{2}(.+)$/, replace: "正在旁路提问 · 返回对话  $1" },
	{ re: /^Messaging tangent\s+(\S+)\s*·\s*back to Main\s{2}(.+)$/, replace: "正在给支线 $1 发消息 · 返回主会话  $2" },
	{ re: /^(Runs in your shell|Runs in Python|Asks a \/btw side question)\s*·\s*not sent to the model$/, replace: (_m, p: string) => `${p === "Runs in your shell" ? "在 Shell 中运行" : p === "Runs in Python" ? "在 Python 中运行" : "发起 /btw 旁路提问"} · 不会发送给模型` },
	{ re: /^Viewing subagent\s+(\S+):\s*what you send goes to it$/, replace: "正在查看子智能体 $1：发送的消息将发给它" },
	{ re: /^View\s+(\S+)$/, replace: "查看 $1" },
	{ re: /^Back to the main session\s{2}(.+)$/, replace: "返回主会话  $1" },
	{ re: /^Sending to\s+(\S+)\s+without leaving this view\s+·\s+(.+?)\s+clears it$/, replace: "在不离开当前视图的情况下发给 $1 · 按 $2 清除" },
	{ re: /^Back to the main session:\s*clear the address\s{2}(.+)$/, replace: "返回主会话：清除收件对象  $1" },
	{ re: /^No agents running\s*·\s*(\d+)\s+in this session(?:\s{2}(.+))?$/, replace: (_m, n: string, k?: string) => `暂无运行中智能体 · 当前会话 ${n} 个${k ? `  ${k}` : ""}` },
	{ re: /^(\d+)\s+(agent|job)s?\s+running(?:\s{2}(.+))?$/, replace: (_m, n: string, tp: string, k?: string) => `${n} 个运行中的${tp === "agent" ? "智能体" : "任务"}${k ? `  ${k}` : ""}` },
	{ re: /^(.+),\s*console$/, replace: "$1，控制台" },
	{ re: /^\+(\d+)\s+more jobs?\s*·\s*\/jobs$/, replace: "+$1 个任务 · /jobs" },
	{ re: /^…\s*(\d+)\s+more stages?$/, replace: "… 还有 $1 个阶段" },
	{ re: /^\+(\d+)\s+earlier$/, replace: "+$1 条更早" },
	{ re: /^Compacted\s+(\d+)\s+times$/, replace: "已压缩 $1 次" },
	{ re: /^Compacted\s+from\s+([\d,.kKmM]+)\s+to\s+([\d,.kKmM]+)\s+tokens?$/i, replace: "已压缩：$1 → $2 Token" },
	{ re: /^Auto-compact at\s+(\d+%)$/, replace: "自动压缩阈值 $1" },
	{ re: /^Compaction summary starts at\s+(\d+%)$/, replace: "压缩摘要起始阈值 $1" },
	{ re: /^Session cost\s+(.+)$/, replace: "会话费用 $1" },
	{ re: /^([\d,]+)\s+of\s+([\d,]+)\s+tokens$/, replace: "$1 / $2 Token" },
	{ re: /^Context\s+(\d+%)\s+used$/, replace: "上下文已用 $1" },
	{ re: /^(\d+)\s+command outputs?$/, replace: "$1 条命令输出" },
	{ re: /^(\d+)\s+command outputs?\s*—\s*(?:shown in full|repeated) in the transcript when the agent pauses\s*·\s*(.+?)\s+to hide$/, replace: "$1 条命令输出 — 智能体暂停时将在对话中完整显示 · $2 隐藏" },
	{ re: /^Message\s+(\S+)$/, replace: "给 $1 发消息" },
	{ re: /^You\s*→\s*(\S+):$/, replace: "你 → $1：" },
	{ re: /^([▲○●✓■])\s+(\S+)\s+(finished|failed|stopped)(?:\s*·\s*(.+))?$/, replace: (_m, g: string, n: string, st: string, tail?: string) => `${g} ${n} ${st === "finished" ? "已完成" : st === "failed" ? "失败" : "已停止"}${tail ? ` · ${tail}` : ""}` },
	{ re: /^(\d+(?:\.\d+)?)%\s+used$/, replace: "已用 $1%" },
	{ re: /^(\d+)\s+ahead$/, replace: "领先 $1" },
	{ re: /^Session tree:\s*(.+)\nOpen \/tree to move between branches$/, replace: "会话树：$1\n打开 /tree 切换分支" },
	{ re: /^collab(\s+guest)?:(\d+)$/, replace: (_m, g: string | undefined, n: string) => `协作${g ? "(访客)" : ""}：${n}` },
	{ re: /^LIVE\s+(\d+)$/, replace: "直播 $1" },
	{ re: /^Goal\s+(\S+(?:\/\S+)?)$/, replace: "目标 $1" },
	{ re: /^(\d+h(?:\d+m)?|\d+m(?:\d+s)?|\d+s)\s+left$/, replace: "剩余 $1" },
	{ re: /^(until|while):\s*(.+)$/, replace: (_m, kw: string, body: string) => `${kw === "until" ? "直到" : "当"}：${body}` },
	{ re: /^Setup step\s+(\d+)\s+of\s+(\d+)$/, replace: "设置步骤 $1 / $2" },
	{ re: /^Saving\s+(.+?)\s+as (?:the|your) default model…$/, replace: "正在将 $1 设为默认模型…" },
	{ re: /^Couldn't save the default model:\s*(.+)$/, replace: "无法保存默认模型：$1" },
	{ re: /^Failed to load themes:\s*(.+)$/, replace: "加载主题失败：$1" },
	{ re: /^Signed in to\s+([^.]+)\.?$/, replace: "已登录 $1。" },
	{ re: /^Credentials saved to\s+(.+)$/, replace: "凭据已保存至 $1" },
	{ re: /^Couldn't sign in to\s+([^:]+):\s*(.+)$/, replace: "无法登录 $1：$2" },
	{ re: /^(\d+)\s+runs?\s+archived from earlier segments$/, replace: "早期分段已归档 $1 次运行" },
	{ re: /^Segment\s+(\d+)$/, replace: "分段 $1" },
	{ re: /^(\d+)\s+runs per segment$/, replace: "每分段 $1 次运行" },
	{ re: /^Run #(\d+)\s+(passed|failed)$/, replace: (_m, n: string, st: string) => `运行 #${n} ${st === "passed" ? "通过" : "失败"}` },
	{ re: /^(vs baseline|The baseline)\s*·\s*run #(\d+)$/, replace: (_m, lbl: string, n: string) => `${lbl === "The baseline" ? "基线" : "对比基线"} · 运行 #${n}` },
	{ re: /^Run #(\d+)$/, replace: "运行 #$1" },
	{ re: /^(\d+)\s+kept\s*·\s*(\d+)\s+discarded$/, replace: "$1 保留 · $2 已丢弃" },
	{ re: /^History\s*\((\d+)\)$/, replace: "历史记录（$1）" },
	{ re: /^Topic:\s*(.+)$/, replace: "主题：$1" },
	{ re: /^(\d+)\s+resets banked\s*·\s*(\d+)\s+available$/, replace: "已积攒 $1 次重置 · 可用 $2 次" },
	{ re: /^Plan limit:\s*(\d+)$/, replace: "套餐上限：$1" },
	{ re: /^Limit:\s*(\d+)\s*\(plan limit\)$/, replace: "上限：$1（套餐限制）" },
	{ re: /^Max In-Flight Requests:\s*(.+)$/, replace: "最大并发请求数：$1" },
	{ re: /^Role\s+"([^"]+)"\s+already exists$/, replace: '角色“$1”已存在' },
	{ re: /^Delete\s+[“"](.+)[”"]\?\s*This removes the session file\.?$/, replace: "删除“$1”？这将移除会话文件。" },
	{ re: /^No sessions in current folder\.\s*Press\s+(.+?)\s+to view all\.?$/, replace: "当前文件夹暂无会话。按 $1 查看全部。" },
	{ re: /^No entries match search\s+"([^"]+)"$/, replace: '没有匹配“$1”的条目' },
	{ re: /^(\d+)\s+entries hidden by the current filter\s+(.+)$/, replace: "当前筛选 $2 已隐藏 $1 条条目" },
	{ re: /^(\d+)\s+saved resets?$/, replace: "$1 次已保存重置" },
	{ re: /^(\d+)\/(\d+)\s+entries$/, replace: "$1/$2 条记录" },
	{ re: /^Copied\s+(\d+)\s+log entr(?:y|ies)$/, replace: "已复制 $1 条日志" },
	{ re: /^Copy failed:\s*(.+)$/, replace: "复制失败：$1" },
	{ re: /^Load older failed:\s*(.+)$/, replace: "加载更早日志失败：$1" },
	{ re: /^Failed to copy logs:\s*(.+)$/, replace: "复制日志失败：$1" },
	{ re: /^Failed to load older logs:\s*(.+)$/, replace: "加载更早日志失败：$1" },
	{ re: /^Kill\s+(.+?)\?$/, replace: "终止 $1？" },
	{ re: /^Set\s+([A-Z0-9_ ,]+)\s+in your environment,\s*or add a key in config\.?$/, replace: "请在环境变量中设置 $1，或在配置中添加密钥。" },
	{ re: /^Discard changes to\s+(.+?)\?\s*Press\s+(.+?)\s+again to confirm$/, replace: "放弃对 $1 的更改？再按一次 $2 确认" },
	{ re: /^Discard hunk\?\s*Press\s+(.+?)\s*\(or click\)\s+again to confirm$/, replace: "丢弃该更改块？再按一次 $1（或点击）确认" },
	{ re: /^Discard selected lines\?\s*Press\s+(.+?)\s+again to confirm$/, replace: "丢弃所选行？再按一次 $1 确认" },
	{ re: /^Filtering changes:\s*(.+)$/, replace: "正在筛选更改：$1" },
	{ re: /^No changes matched\s+"([^"]+)"$/, replace: '没有匹配 "$1" 的更改' },
	{ re: /^Generated message needs review:\s*(.+)$/, replace: "生成的提交信息需要检查：$1" },
	{ re: /^Enabled\s+([a-zA-Z0-9@._/-]+)$/, replace: "已启用 $1" },
	{ re: /^Disabled\s+([a-zA-Z0-9@._/-]+)$/, replace: "已禁用 $1" },
	{ re: /^(Updated|Saved|Deleted|Copied|Removed)\s+(\S+)$/, replace: (_m, verb: string, target: string) => {
		const m: Record<string, string> = { Updated: "已更新", Saved: "已保存", Deleted: "已删除", Copied: "已复制", Removed: "已移除" };
		return `${ownValue(m, verb) ?? verb} ${target}`;
	} },
];

/** Hardcoded exact phrases emitted directly inside painter functions (ANSI-safe post-pass). */
const CHROME_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
	// Settings window / pickers / menus
	["No matching settings", "没有匹配的设置"],
	["No settings available", "暂无可用设置"],
	["No matching history", "没有匹配的历史记录"],
	["No history yet", "暂无历史记录"],
	["No usage data available.", "暂无用量数据。"],
	["Type to search", "输入以搜索"],
	["type to search", "输入以搜索"],
	["type to filter", "输入以筛选"],
	["Type to filter", "输入以筛选"],
	["type to deny and steer", "输入内容以拒绝并引导方向"],
	["No matches", "无匹配项"],
	["1 match", "1 处匹配"],
	// Model Hub / Model Browser / Model Picker hardcoded UI strings
	["Model roles — f adds a retry fallback, cleared roles fall back to auto-selection", "模型角色 — 按 f 添加重试回退，清空后回退到自动选择"],
	["cycle is empty — press c on a role to add it", "轮换列表为空 — 在角色上按 c 添加"],
	["has no credentials configured", "未配置凭据"],
	["refreshing model list…", "正在刷新模型列表…"],
	["Recently used models", "最近使用的模型"],
	["Applying model…", "正在应用模型…"],
	["New fallback chain — ", "新建回退链 — "],
	["Adding fallback for ", "正在添加回退："],
	["Replacing fallback of ", "正在替换回退："],
	[" picks the model it protects, ", " 选择受保护模型，"],
	[" picks the fallback model, ", " 选择回退模型，"],
	[" Assigning ", " 正在分配 "],
	[" assigns, ", " 分配，"],
	[" cancels", " 取消"],
	["Log in with OAuth", "使用 OAuth 登录"],
	["not configured", "未配置"],
	["no thinking", "无思考"],
	["compacts before the next turn", "将在下一轮前自动压缩"],
	["+ New role…", "+ 新建角色…"],
	["+ New fallback…", "+ 新建回退…"],
	["New role name:", "新角色名称："],
	["Preset name:", "预设名称："],
	["Preset: custom", "预设：自定义"],
	["Preset:", "预设："],
	["Roles:", "角色："],
	["Kind:", "类型："],
	["chat  kinds", "对话  专用"],
	[" Models ", " 模型 "],
	["All available models", "全部可用模型"],
	["All models", "全部模型"],
	// Resume / Sessions picker hardcoded chrome
	["Resume Session (current folder)", "恢复会话（当前文件夹）"],
	["Resume Session (all projects)", "恢复会话（所有项目）"],
	["Resume Session", "恢复会话"],
	["Delete session?", "删除会话？"],
	["Rename Session", "重命名会话"],
	["Loading all projects…", "正在加载所有项目…"],
	["Search all sessions…", "搜索所有会话…"],
	["Search sessions…", "搜索会话…"],
	// /ssh & /mcp report chrome
	["SSH Host Management", "SSH 主机管理"],
	["Configured SSH Hosts", "已配置的 SSH 主机"],
	["MCP Server Management", "MCP 服务器管理"],
	["Configured MCP Servers", "已配置的 MCP 服务器"],
	["Manage SSH host configurations for remote command execution.", "管理用于远程命令执行的 SSH 主机配置。"],
	["Manage Model Context Protocol (MCP) servers for external tool integrations.", "管理用于外部工具集成的 MCP（模型上下文协议）服务器。"],
	["List all configured SSH hosts", "列出所有已配置的 SSH 主机"],
	["Remove an SSH host (default: project)", "移除 SSH 主机（默认：项目级）"],
	["Add a new MCP server (interactive wizard)", "添加新的 MCP 服务器（交互向导）"],
	["List all configured MCP servers", "列出所有已配置的 MCP 服务器"],
	["Remove an MCP server (default: project)", "移除 MCP 服务器（默认：项目级）"],
	["Test connection to an MCP server", "测试与 MCP 服务器的连接"],
	["Reauthorize OAuth for an MCP server", "重新授权 MCP 服务器的 OAuth"],
	["Remove OAuth auth from an MCP server", "移除 MCP 服务器的 OAuth 授权"],
	["Enable an MCP server", "启用 MCP 服务器"],
	["Disable an MCP server", "禁用 MCP 服务器"],
	["Reconnect to a specific MCP server", "重新连接指定的 MCP 服务器"],
	["Force reload and rediscover MCP runtime tools", "强制重载并重新发现 MCP 运行时工具"],
	["List available resources from connected servers", "列出已连接服务器的可用资源"],
	["List available prompts from connected servers", "列出已连接服务器的可用提示词"],
	["Show notification capabilities and subscription state", "显示通知能力与订阅状态"],
	["Show this help message", "显示此帮助信息"],
	["No SSH hosts configured.", "尚未配置 SSH 主机。"],
	["No MCP servers configured.", "尚未配置 MCP 服务器。"],
	["Successfully connected to server", "已成功连接至服务器"],
	["Server added but not yet connected", "服务器已添加，但尚未连接"],
	["to see all configured hosts.", "查看所有已配置主机。"],
	["to see all configured servers.", "查看所有已配置服务器。"],
	["to add a host.", "添加主机。"],
	["to add a server.", "添加服务器。"],
	["Commands:", "子命令："],
	[" · custom", " · 自定义"],
	[" · thinking ", " · 思考 "],
	["--models scope", "--models 范围"],
	// Agent Hub / Copy / Link Browser / Jobs / Extensions / Usage / PTY / Pause / Tree
	["Read-only · 0 LoC", "只读 · 0 行改动"],
	["No agents in this session. Finished, parked and killed subagents stay with the session that created them.", "当前会话暂无子智能体。已完成、已挂起和已终止的子智能体仍归属于创建它们的会话。"],
	["Finished, parked, and killed subagents remain with the session that created them.", "已完成、已挂起和已终止的子智能体仍归属于创建它们的会话。"],
	["Resume that session with omp-dev --continue, or spawn a task here.", "可使用 omp --continue 恢复该会话，或在此处派发新任务。"],
	["No agents in this session", "当前会话暂无子智能体"],
	["Loading saved agents…", "正在加载已保存的子智能体…"],
	["1 Agents", "1 子智能体"],
	["2 Activity", "2 活动"],
	["By parent", "按父级"],
	["Recent activity", "最近活动"],
	["fallback →", "回退 →"],
	["Usage —", "用量 —"],
	["usage —", "用量 —"],
	["search: ", "搜索："],
	["Select an extension", "选择扩展"],
	["to view details", "以查看详情"],
	["pick what to put on the clipboard", "选择要复制到剪贴板的内容"],
	["pick one anywhere in the transcript", "选择对话记录中的任意链接"],
	["Too many links on one row to tag; widen the terminal", "单行链接过多无法标注，请加宽终端"],
	["Type a tag or click a link", "输入标签或点击链接"],
	["Label (empty to remove):", "标签（留空则移除）："],
	["input forwarded to PTY", "输入已转发至 PTY"],
	["Background jobs", "后台任务"],
	["Extension links", "扩展链接"],
	["Agent Hub", "子智能体中心"],
	["Usage · Details", "用量 · 详情"],
	["no limits", "无限制"],
	["syncing…", "同步中…"],
	[" · expired", " · 已过期"],
	// Footer & dialog key hints across all screens
	["Press Enter to select", "按 Enter 选择"],
	["Click to toggle", "点击切换"],
	["drag selected items to reorder", "拖动已选项调整顺序"],
	["1-9 place", "1-9 排序"],
	[" to switch tabs", " 切换页签"],
	[" to jump tabs", " 跳转页签"],
	[" to jump sections", " 跳转分组"],
	[" to exit search", " 退出搜索"],
	[" to clear the search", " 清空搜索"],
	[" to copy again", " 再次复制"],
	[" to go back", " 返回"],
	[" to return", " 返回"],
	[" to resume", " 恢复"],
	// Always-visible dock / queue / subagents / deferred / tool status chrome
	["repeated in the transcript when the agent pauses", "智能体暂停时将在对话记录中重复显示"],
	["shown in full when the agent pauses", "智能体暂停时完整显示"],
	["… show less", "… 收起"],
	["more — expand", "项 — 展开"],
	["— expand", "— 展开"],
	["elapsed ", "已用时 "],
	[" to show all, ", " 显示全部，"],
	[" to show all,", " 显示全部，"],
	[" for default", " 恢复默认"],
	["to edit all queued messages", "编辑所有排队消息"],
	["to restore queued message", "恢复排队消息"],
	["Steering · ", "立刻引导 · "],
	["After yield · ", "本轮完成后发送 · "],
	["Queued · ", "排队中 · "],
	[" — resume", " — 恢复"],
	["Esc to cancel", "Esc 取消"],
	["Esc to close", "Esc 关闭"],
	["Esc cancel", "Esc 取消"],
	["Esc close", "Esc 关闭"],
	["Esc back", "Esc 返回"],
	["Enter select", "Enter 选择"],
	["Enter toggle", "Enter 切换"],
	["Enter edit", "Enter 编辑"],
	["Enter confirm", "Enter 确认"],
	["Tab switch", "Tab 切换"],
	["Space toggle", "空格切换"],
	["Click/", "点击/"],
	["copied · ", "已复制 · "],
	["… args (", "… 参数 ("],
	["New Session", "新会话"],
	["New session", "新会话"],
];

/**
 * Exact action labels allowed at the end of a ` · `-separated footer guide segment
 * (e.g. `⏎ assign roles · ↑↓ models · ← providers · Esc close`).
 * Scoped strictly to footer segments so prose/model IDs are never mangled.
 */
const FOOTER_ACTION_MAP: Readonly<Record<string, string>> = {
	"new model/provider fallback chain": "新建模型/提供商回退链",
	"pick the protected model": "选择受保护模型",
	"accept compaction point": "确认压缩阈值",
	"set compaction point": "设置压缩阈值",
	"create + pick model": "创建并选择模型",
	"compaction limit": "压缩阈值",
	"thinking level": "思考等级",
	"assign/clear": "分配/清除",
	"assign roles": "分配角色",
	"pick fallback": "选择回退",
	"add fallback": "添加回退",
	"add another": "再添加一个",
	"clear chain": "清空回退链",
	"save preset": "保存预设",
	"save scope": "保存范围",
	"force-kill": "强制终止",
	"go back": "返回",
	"log in": "登录",
	"providers": "提供商",
	"fallback": "回退",
	"thinking": "思考",
	"models": "模型",
	"preset": "预设",
	"roles": "角色",
	"rows": "列表",
	"tabs": "页签",
	"kind": "类型",
	"pick": "选择",
	"keep": "保留",
	"apply": "应用",
	"choose": "选择",
	"assign": "分配",
	"replace": "替换",
	"remove": "移除",
	"clear": "清除",
	"cycle": "轮换",
	"reorder": "排序",
	"refresh": "刷新",
	"close": "关闭",
	"cancel": "取消",
	"new": "新建",
	"save": "保存",
	"accept": "确认",
	"confirm": "确认",
	"navigate": "浏览",
	"scroll": "滚动",
	"search": "搜索",
	"filter": "筛选",
	"edit": "编辑",
	"delete": "删除",
	"copy": "复制",
	"reset": "重置",
	"open": "打开",
	"show": "显示",
	"hide": "隐藏",
	"composer": "返回输入框",
	"toggle": "切换",
	"select": "选择",
	"expand": "展开",
	"collapse": "折叠",
	"resume": "恢复",
	"retry": "重试",
	"quit": "退出",
	"exit": "退出",
	"back": "返回",
	"next": "下一步",
	"prev": "上一步",
	"done": "完成",
	"approve": "批准",
	"deny": "拒绝",
	"allow": "允许",
	"remember": "记住",
	"pin": "固定",
	"unpin": "取消固定",
	"stage": "暂存",
	"unstage": "取消暂存",
	"commit": "提交",
	"diff": "差异",
	"rename": "重命名",
	"fork": "分叉",
	"kill": "终止",
	"stop": "停止",
	"pause": "暂停",
	"all projects": "所有项目",
	"current folder": "当前文件夹",
	"this folder": "当前文件夹",
	"show forks": "展开分支",
	"fold forks": "折叠分支",
	"show graph": "显示分支图",
	"hide graph": "隐藏分支图",
	"hunk": "更改块",
	"file": "文件",
	"discard": "丢弃",
	"view": "视图",
	"keys": "快捷键",
	"fold": "折叠",
	"tree": "目录树",
	"mute": "静音",
	"end": "结束",
	"mic": "麦克风",
	"speaker": "扬声器",
	"page": "翻页",
	"first/last": "首/末",
	"collapse/expand": "折叠/展开",
	"all": "全部",
	"older": "更早日志",
	"pid": "PID 过滤",
	"info": "信息",
	"logs": "日志",
	"restart": "重启",
	"all scopes": "全部作用域",
	"layers": "图层",
	"details": "详情",
	"play": "播放",
	"step": "单步",
	"live": "实时",
	"seek": "跳转",
	"speed": "速度",
	"skip": "跳过",
	"exit setup": "退出设置",
	"overview": "概览",
	"overview/details": "概览/详情",
	"less": "收起",
	"deny and send": "拒绝并发送",
	"earlier turns": "更早轮次",
	"show all": "显示全部",
	"rewind": "回退",
	"block": "块",
	"annotate": "批注",
	"undo": "撤销",
	"newline": "换行",
};

const FOOTER_ACTION_KEYS = Object.keys(FOOTER_ACTION_MAP).sort((a, b) => b.length - a.length);
// Disjoint key-atom tokens (`[^\\s/]+` excludes `/`, preventing exponential backtracking).
const FOOTER_KEY_ATOM = `(?:[⌃⌥⌘⇧]+[A-Za-z0-9]|[⌃⌥⌘⇧⎋↵⏎⇥←→↑↓]+|(?:ctrl|alt|shift|meta|cmd)\\+(?:(?:ctrl|alt|shift|meta|cmd)\\+)*[^\\s/]+|esc(?:ape)?|enter|return|tab|space|pgup|pgdn|pageup|pagedown|home|end|up|down|left|right|backspace|del(?:ete)?|click|type|wheel|f\\d{1,2}|[a-z0-9\\[\\]+?;-])`;
const FOOTER_SEGMENT_RE = new RegExp(
	`^(\\s*${FOOTER_KEY_ATOM}(?:\\s*\\/\\s*${FOOTER_KEY_ATOM})*\\s+)(${FOOTER_ACTION_KEYS.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(\\s*)$`,
	"i",
);

const KEY_HINT_VERB_MAP: Readonly<Record<string, string>> = {
	hide: "隐藏", navigate: "浏览", change: "更改", select: "选择", toggle: "切换",
	confirm: "确认", cancel: "取消", expand: "展开", collapse: "折叠", close: "关闭",
	save: "保存", reset: "重置", delete: "删除", copy: "复制", filter: "筛选",
	open: "打开", preview: "预览", refresh: "刷新", retry: "重试", quit: "退出",
	exit: "退出", edit: "编辑",
};

/** Regex post-pass rules for dynamic hardcoded painter strings (run BEFORE exact phrases so counts reorder naturally). */
const CHROME_REGEX_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string | ((...args: string[]) => string)]> = [
	[/\bSession deleted:\s*([^.]+)\.\s*New session:\s*([^\s(]+)\s*\(([^)]+)\)\.?/g, "会话已删除：$1。新会话：$2（$3）。"],
	[/\bSet\s+([A-Z0-9_ ,]+)\s+in your environment,\s*or add a key in config\.?/g, "请在环境变量中设置 $1，或在配置中添加密钥。"],
	[/\bshared by (\d+) sessions\b/g, "$1 个会话共享"],
	[/\brunning, pid (\d+)\b/g, "运行中，pid $1"],
	[/(●\s*)connected\b/g, "$1已连接"],
	[/(◌\s*)connecting\b/g, "$1连接中"],
	[/(○\s*)not connected\b/g, "$1未连接"],
	[/(◌\s*)inactive\b/g, "$1未启用"],
	[/(◌\s*)disabled\b/g, "$1已禁用"],
	[/(◌\s*)skipped:/g, "$1已跳过："],
	[/(◌\s*)replaced:/g, "$1已替代："],
	[/\bUser level\b/g, "用户级"],
	[/\bProject level\b/g, "项目级"],
	[/\bReplaced by built-ins\b/g, "已被内置工具替代"],
	[/\bOther platforms\b/g, "其他平台"],
	[/\bNo resources available on connected servers\./g, "已连接服务器上暂无可用资源。"],
	[/\bNo prompts available on connected servers\./g, "已连接服务器上暂无可用提示词。"],
	[/\bNo servers support notifications\./g, "暂无支持通知的服务器。"],
	[/\binactive \(notifications disabled\)/g, "未激活（通知已禁用）"],
	[/\bno active subscriptions\b/g, "无活跃订阅"],
	[/\bsubscribed \((\d+) URIs?\)/g, "已订阅（$1 个 URI）"],
	[/\bnot supported\b/g, "不支持"],
	[/\(mcp\.notifications setting\)/g, "（mcp.notifications 设置）"],
	[/\(discovered servers\):/g, "（自动发现的服务器）："],
	[/\(o2ctl mcp mount, not saved\):/g, "（o2ctl mcp mount，未保存）："],
	[/\(\/mcp enable <name> connects one anyway\):/g, "（可通过 /mcp enable <name> 强制连接）："],
	[/\b(\d+)\s+models in catalog:/g, "目录中有 $1 个模型："],
	[/\b(\d+)\s+matching settings?\b/g, "$1 项匹配设置"],
	[/\b(\d+)\s+matches\b/g, "$1 处匹配"],
	[/\b(\d+)\s+models\b/g, "$1 个模型"],
	[/\bto see (\d+) running agents?\b/g, "查看 $1 个运行中的智能体"],
	[/\b(\d+)\s+running agents?\b/g, "$1 个运行中的智能体"],
	[/\b(\d+)\s+running\b/g, "$1 个运行中"],
	[/(…\s*)\+?(\d+)\s+more lines\b/g, "$1还有 $2 行"],
	[/(?<!\w)\+?(\d+)\s+more lines\b/g, "还有 $1 行"],
	[/\b(\d+)\s+more rows\b/g, "还有 $1 行"],
	[/(?<=…\s*|·\s*|•\s*)\+?(\d+)\s+more(?=\s*(?:·|│|$|\)))/g, "还有 $1 项"],
	[/(?:^|(?<=\s))\+(\d+)\s+more(?=\s*(?:·|│|$|\)))/g, "还有 $1 项"],
	[/\b(\d+)\s+queued outputs?\b/g, "$1 条排队输出"],
	[/\b(\d+)\s+queued\b/g, "$1 条待处理"],
	[/\b(Steering|After yield|Queued)(\s*[·•]\s*\d+)/g, (_m, lbl: string, rest: string) => {
		const m: Record<string, string> = { Steering: "立刻引导", "After yield": "本轮完成后发送", Queued: "排队中" };
		return `${ownValue(m, lbl) ?? lbl}${rest}`;
	}],
	[/\bto edit all queued messages\b/gi, "编辑所有排队消息"],
	[/\bto restore queued message\b/gi, "恢复排队消息"],
	[/(^|[\s·([│,])Click\s+to (hide|navigate|change|select|toggle|confirm|cancel|expand|collapse|close|save|reset|delete|copy|filter|open|preview|refresh|retry|quit|exit|edit)\b/gi, (_m, lead: string, v: string) => `${lead}点击${ownValue(KEY_HINT_VERB_MAP, v.toLowerCase()) ?? v}`],
	[/(?<=(?:Alt\+↑|⌥↑|alt\+up|(?:ctrl|alt|shift|meta|cmd)\+(?:(?:ctrl|alt|shift|meta|cmd)\+)*[^\s·]+|Esc|Enter|Tab|Space|PgUp|PgDn|Up|Down|Left|Right|Backspace|Del|Delete|[⌃⌥⌘⇧⎋↵⏎⇥←→↑↓]+)\s+)to (hide|navigate|change|select|toggle|confirm|cancel|expand|collapse|close|save|reset|delete|copy|filter|open|preview|refresh|retry|quit|exit|edit)\b/gi, (_m, v: string) => ownValue(KEY_HINT_VERB_MAP, v.toLowerCase()) ?? v],
	[/(?<=(?:^\s*|[·([│,/]\s*|\bPress\s+|按\s+)[a-z0-9](?:\/[a-z0-9])?\s+)to (hide|navigate|change|select|toggle|confirm|cancel|expand|collapse|close|save|reset|delete|copy|filter|open|preview|refresh|retry|quit|exit|edit)\b/gi, (_m, v: string) => ownValue(KEY_HINT_VERB_MAP, v.toLowerCase()) ?? v],
	[/\brepeated in the transcript when the agent pauses\b/g, "智能体暂停时将在对话中完整展示"],
	[/\bshown in full in the transcript when the agent pauses\b/g, "智能体暂停时将在对话中完整展示"],
	[/^\s*Queued\s*$/g, "排队中"],
	[/\b(\d+)\s+failed\b/g, "$1 项失败"],
	[/\b(\d+)\s+notes?\b/g, "$1 条批注"],
	[/\b(\d+)\s+children\b/g, "$1 个子项"],
	[/\b(\d+)\s+branches?\b/g, "$1 个分支"],
	[/\blatest\s+just now\b/g, "最新 刚刚"],
	[/\blatest\s+(\S+)\s+ago\b/g, "最新 $1 前"],
	[/\bResume Session\s*\(current folder\)/g, "恢复会话（当前文件夹）"],
	[/\bResume Session\s*\(all projects\)/g, "恢复会话（所有项目）"],
	[/\bResume Session\s*\(([^)]+)\)/g, "恢复会话（$1）"],
	[/\bSearch sessions in\s+([^…]+)…/g, "在 $1 中搜索会话…"],
	[/\+\s*Added SSH host\s+"([^"]+)"\s+to\s+(\S+)\s+config/g, '+ 已将 SSH 主机 "$1" 添加至 $2 配置'],
	[/-\s*Removed SSH host\s+"([^"]+)"\s+from\s+(\S+)\s+config/g, '- 已从 $2 配置移除 SSH 主机 "$1"'],
	[/\+\s*Added server\s+"([^"]+)"\s+to\s+(\S+)\s+config/g, '+ 已将服务器 "$1" 添加至 $2 配置'],
	[/-\s*Removed server\s+"([^"]+)"\s+from\s+(\S+)\s+config/g, '- 已从 $2 配置移除服务器 "$1"'],
	[/\bUnknown subcommand:\s*(\S+)\.\s*Type\s+(\/\S+\s+help)\s+for usage\.?/g, "未知子命令：$1。输入 $2 查看用法。"],
	[/\b(\d+)\s+earlier\b/g, "$1 条更早"],
	[/\bRetrying\s*\((\d+)\/(\d+)\)\s+in\s+([^\s·)…]+)/g, "正在重试（$1/$2），$3后重试"],
	[/\bRetrying\s*·\s*attempt\s+(\d+)\s+of\s+(\d+)/g, "正在重试 · 第 $1 / $2 次"],
	[/\bRetry budget exhausted after\s+(\d+)\s+attempts?/g, "重试次数已耗尽（共 $1 次）"],
	[/\b(\d+)\s+tool calls?\s+elided\s*—\s*no result on this branch/g, "已省略 $1 次工具调用 — 当前分支无结果"],
	[/↻\s*Recovered after\s+(\d+)\s+(?:retry|retries)\b/g, "↻ 重试 $1 次后已恢复"],
	[/\bNo agents running\s*·\s*(\d+)\s+in this session\b/g, "暂无运行中智能体 · 当前会话 $1 个"],
	[/\bAuto-compact at\s+(\d+%)/g, "自动压缩阈值 $1"],
	[/\bCompaction summary starts at\s+(\d+%)/g, "压缩摘要起始阈值 $1"],
	[/\bContext\s+(\d+%)\s+used\b/g, "上下文已用 $1"],
	[/\bSession cost\s+(\S+)/g, "会话费用 $1"],
	[/\bCache miss\s*·\s*(\S+)\s+tokens\b/gi, "缓存未命中 · $1 Token"],
	[/\b(\d+)\s+command outputs?\b/g, "$1 条命令输出"],
	[/\b(\d+)\s+rules applied:/g, "已应用 $1 条规则："],
	[/\bRule applied:\s*/g, "已应用规则："],
	[/\bInjecting\s+(\d+)\s+rules:/g, "正在注入 $1 条规则："],
	[/\bInjecting rule:\s*/g, "正在注入规则："],
	[/\bnot ready\b/g, "未就绪"],
	[/\b(\d+)\s+snapcompact frames?\s+attached/g, "已附加 $1 帧快照压缩"],
	[/\breminder\s+(\d+\/\d+)\b/g, "提醒 $1"],
	[/\bDismissed when you send your next message\./g, "发送下一条消息后自动消失。"],
	[/\bUnknown error\b/g, "未知错误"],
	[/\bto change thinking effort\b/g, "切换推理强度"],
	[/\(was\s+([^)]+)\)/g, "（实际 $1）"],
	[/\[Image:\s*([^\]]+)\]/g, "[图片：$1]"],
	[/\b(\d+)\s+of\s+(\d+)\s+answered\b/g, "已答 $1 / $2"],
	[/\b(\d+)\s+usable\b/g, "$1 次可用"],
	[/\blast\s+(\d+)\s+weeks\b/g, "最近 $1 周"],
	[/\bexpires\s+/g, "过期时间 "],
	[/\b[Cc]ontext:\s*(\S+)\s+exceeds\s+(\S+)\s+limit\b/g, "上下文：$1 超出 $2 上限"],
	[/\bcontext\s+(\S+)\s+exceeds\s+(\S+)\s+limit\b/g, "上下文 $1 超出 $2 上限"],
	[/\bPress\s+(?=(?:[⌃⌥⌘⇧⎋↵←→↑↓]|Ctrl|Alt|Shift|Meta|Cmd|Esc|Enter|Tab|Space|Backspace|PgUp|PgDn|Up|Down|Left|Right|F\d+|\[|[a-z](?:\s|$)|[0-9]))/g, "按 "],
	[/^([│ ]\s*)Recent(\s+\d+)?(?=\s*(?:│|$))/gm, "$1最近使用$2"],
	[/^([│ ]\s*)Roles(\s+\d+)?(?=\s*(?:│|$))/gm, "$1角色$2"],
];

/**
 * Translate individual ` · `-separated footer guide segments cleanly, e.g.:
 *   `↑↓ rows · ⏎ pick · type to search · ← providers · Esc close`
 * -> `↑↓ 列表 · ⏎ 选择 · 输入以搜索 · ← 提供商 · Esc 关闭`
 */

function translateFooterSegments(text: string): { out: string; changed: boolean } {
	if (!text.includes(" · ")) return { out: text, changed: false };
	// Preserve leading/trailing box borders (`│` / `┤` / `┃` / `║`) and optional `[...]` hint brackets
	const leadMatch = text.match(/^([│┃║├]\s*\[?|\s*\[)/);
	const trailMatch = text.match(/(\]?\s*[│┃║┤┫╣]|\s*\]\s*)$/);
	const lead = leadMatch?.[1] ?? "";
	const trail = trailMatch?.[1] ?? "";
	const inner = text.slice(lead.length, text.length - trail.length);

	const parts = inner.split(" · ");
	let changed = false;
	const next = parts.map(part => {
		const m = FOOTER_SEGMENT_RE.exec(part);
		if (!m) return part;
		const key = m[2]!.toLowerCase();
		const zh = ownValue(FOOTER_ACTION_MAP, key);
		if (!zh) return part;
		changed = true;
		return `${m[1]}${zh}${m[3]}`;
	});
	return changed ? { out: `${lead}${next.join(" · ")}${trail}`, changed: true } : { out: text, changed: false };
}

const SHORT_VALUES: Readonly<Record<string, string>> = {
	on: "开",
	off: "关",
	On: "开",
	Off: "关",
	ON: "开",
	OFF: "关",
	true: "是",
	false: "否",
	yes: "是",
	no: "否",
	Yes: "是",
	No: "否",
	auto: "自动",
	Auto: "自动",
	none: "无",
	None: "无",
	all: "全部",
	All: "全部",
	default: "默认",
	Default: "默认",
	custom: "自定义",
	Custom: "自定义",
	enabled: "已启用",
	disabled: "已禁用",
	Enabled: "已启用",
	Disabled: "已禁用",
	always: "始终",
	never: "从不",
	manual: "手动",
	Always: "始终",
	Never: "从不",
	Manual: "手动",
	"minimal": "最低",
	"low": "低",
	"medium": "中",
	"high": "高",
	"max": "最高",
	"full": "完整",
	compact: "紧凑",
	fast: "快速",
	slow: "慢速",
	light: "浅色",
	dark: "深色",
	system: "跟随系统",
	global: "全局",
	project: "项目",
	user: "用户",
	local: "本地",
	remote: "远程",
	hidden: "已隐藏",
	visible: "已显示",
	min: "最低",
	xhigh: "超高",
	XHigh: "超高",
	ultra: "Ultra",
	Ultra: "Ultra",
};

const NOUN_MAP: Readonly<Record<string, string>> = {
	settings: "设置",
	items: "项目",
	results: "结果",
	matches: "匹配项",
	models: "模型",
	plugins: "插件",
	skills: "技能",
	commands: "指令",
	tools: "工具",
	sessions: "会话",
	files: "文件",
	agents: "智能体",
	providers: "提供商",
	themes: "主题",
	history: "历史记录",
	memories: "记忆",
	secrets: "密钥",
	extensions: "扩展",
	updates: "更新",
	diagnostics: "诊断",
	"MCP servers": "MCP 服务器",
};

const ACTION_MAP: Readonly<Record<string, string>> = {
	cancel: "取消",
	close: "关闭",
	exit: "退出",
	quit: "退出",
	confirm: "确认",
	select: "选择",
	toggle: "切换",
	submit: "提交",
	save: "保存",
	copy: "复制",
	edit: "编辑",
	delete: "删除",
	search: "搜索",
	filter: "筛选",
	resume: "恢复",
	retry: "重试",
	expand: "展开",
	collapse: "折叠",
	"go back": "返回",
	"cycle": "循环切换",
};

const ROLE_NAME_MAP: Readonly<Record<string, string>> = {
	Default: "默认",
	Smol: "快速",
	Slow: "深度思考",
	Vision: "视觉",
	Plan: "架构规划",
	Commit: "提交信息",
	Tiny: "微型",
	Memory: "记忆",
	Task: "子智能体",
	Advisor: "顾问",
	Widget: "任务小组件",
	Image: "图像生成",
	Web: "网页搜索",
	Speech: "语音合成",
	Dictation: "语音听写",
	Judge: "评审",
};

/** Uppercase & lowercase role tags/chips rendered in Model Hub (`omp.model-hub`) & Model Browser. */
const MODEL_HUB_TAG_MAP: Readonly<Record<string, string>> = {
	DEFAULT: "默认",
	SMOL: "快速",
	SLOW: "深思",
	VISION: "视觉",
	PLAN: "规划",
	COMMIT: "提交",
	TINY: "微型",
	MEMORY: "记忆",
	TASK: "子智能体",
	ADVISOR: "顾问",
	WIDGET: "组件",
	IMAGE: "生图",
	WEB: "联网",
	SPEECH: "语音",
	DICTATION: "听写",
	JUDGE: "评审",
	// Lowercase `roleChipLabel()` forms rendered in Model Browser chips & Model Hub strips
	default: "默认",
	smol: "快速",
	slow: "深思",
	vision: "视觉",
	plan: "规划",
	commit: "提交",
	tiny: "微型",
	memory: "记忆",
	task: "子智能体",
	advisor: "顾问",
	widget: "组件",
	image: "生图",
	web: "联网",
	speech: "语音",
	dictation: "听写",
	judge: "评审",
	current: "当前",
};

/** Thinking / reasoning effort labels — exact user-specified mapping (`ultra` kept verbatim as `Ultra`). */
const THINKING_LABEL_MAP: Readonly<Record<string, string>> = {
	inherit: "继承默认",
	off: "关",
	min: "最低",
	minimal: "最低",
	low: "低",
	medium: "中",
	high: "高",
	xhigh: "超高",
	max: "最高",
	ultra: "Ultra",
	persistent: "持续",
	auto: "自动",
};

function ownValue<T>(values: Readonly<Record<string, T>>, key: string): T | undefined {
	return Object.hasOwn(values, key) ? values[key] : undefined;
}

function translateRoleName(role: string): string {
	return ownValue(ROLE_NAME_MAP, role) ?? role;
}

function translateThinkingLabel(level: string): string {
	const t = level.trim().toLowerCase();
	return ownValue(THINKING_LABEL_MAP, t) ?? level;
}

function translateShortValue(s: string): string {
	const t = s.trim();
	return ownValue(SHORT_VALUES, t) ?? exactMap.get(t) ?? s;
}

function translateNoun(s: string): string {
	const t = s.trim();
	return (
		ownValue(NOUN_MAP, t) ??
		ownValue(NOUN_MAP, t.toLowerCase()) ??
		exactMap.get(t) ??
		t
	);
}

function translateAction(s: string): string {
	const t = s.trim();
	return (
		ownValue(ACTION_MAP, t) ??
		ownValue(ACTION_MAP, t.toLowerCase()) ??
		exactMap.get(t) ??
		t
	);
}

const exactMap = new Map<string, string>();
const exactLowerMap = new Map<string, string>();
const exactLowerConflicts = new Set<string>();
const untranslated = new Map<string, number>();

interface TipPattern {
	readonly re: RegExp;
	readonly zhTemplate: string;
	readonly placeholders: string[];
}
const tipPatterns: TipPattern[] = [];

const TIP_NO_TERN = /^\[NO-TERN\]\s*/;
const TIP_NEW = /\s*\[NEW\]\s*$/;
const TIP_PLACEHOLDER = /\{(key|keys|tap|action):([^}]+)\}/g;

function escapeRegexLiteral(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function registerTipEntry(rawEn: string, rawZh: string, entries: Map<string, string>, patterns: TipPattern[]): void {
	const en = rawEn.replace(TIP_NO_TERN, "").replace(TIP_NEW, "").trim();
	const zh = rawZh.replace(TIP_NO_TERN, "").replace(TIP_NEW, "").trim();
	entries.set(en, zh);
	const placeholders: string[] = [];
	let pattern = "^";
	let last = 0;
	for (const m of en.matchAll(TIP_PLACEHOLDER)) {
		pattern += escapeRegexLiteral(en.slice(last, m.index)) + "(.+?)";
		placeholders.push(m[0]);
		last = m.index! + m[0].length;
	}
	if (placeholders.length) patterns.push({ re: new RegExp(pattern + escapeRegexLiteral(en.slice(last)) + "$"), zhTemplate: zh, placeholders });
}

let enabled = true;
let recordUntranslated = false;
let dictDir = path.resolve(import.meta.dir, "..", "dicts", "zh-CN");
let loadedFiles: string[] = [];
let userOverridePath: string | null = null;
let loadErrors: string[] = [];
let untranslatedDropped = 0;

/** 全部文件验证成功后才切换词典；失败不破坏当前可用状态。 */
export function loadDictionaries(dir?: string, overridePath?: string | null): { files: number; entries: number; errors: string[]; retained: boolean } {
	const nextDir = dir ?? dictDir;
	const nextOverride = overridePath === undefined ? userOverridePath : overridePath;
	const entries = new Map<string, string>();
	const patterns: TipPattern[] = [];
	const files: string[] = [];
	const errors: string[] = [];
	const priorities = new Map([["model-roles.json", 1], ["resume-and-reports.json", 2], ["status-messages.json", 3], ["slash-commands-extra.json", 4], ["tips.json", 5], ["tools-and-errors.json", 6]]);
	const merge = (file: string) => {
		try {
			const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("词典必须是键值对象");
			for (const [key, value] of Object.entries(parsed)) {
				if (!key.trim() || typeof value !== "string" || !value.trim()) throw new Error("词典键和值必须是非空字符串");
				const placeholders = [...key.matchAll(TIP_PLACEHOLDER)].map(match => match[0]).sort();
				const translatedPlaceholders = [...value.matchAll(TIP_PLACEHOLDER)].map(match => match[0]).sort();
				if (placeholders.join("\n") !== translatedPlaceholders.join("\n")) throw new Error("提示占位符必须完整保留");
				if (!key.replace(TIP_NO_TERN, "").replace(TIP_NEW, "").trim()) throw new Error("词典键不能仅含提示标记");
				entries.delete(key.trim());
				entries.set(key.trim(), value);
			}
			files.push(path.basename(file));
		} catch (error) { errors.push("读取词典 " + file + " 失败：" + (error instanceof Error ? error.message : String(error))); }
	};
	const overrideErrors: string[] = [];
	const hasOverride = !!(nextOverride && fs.existsSync(nextOverride));
	const baseErrors: string[] = [];
	try {
		const names = fs.readdirSync(nextDir).filter(name => name.endsWith(".json")).sort((a, b) => (priorities.get(a) ?? 0) - (priorities.get(b) ?? 0) || a.localeCompare(b));
		if (!names.length) baseErrors.push("词典目录中没有 JSON 文件：" + nextDir);
		for (const name of names) {
			const before = errors.length;
			merge(path.join(nextDir, name));
			if (errors.length > before) baseErrors.push(...errors.slice(before));
		}
	} catch (error) {
		const message = "读取词典目录失败：" + (error instanceof Error ? error.message : String(error));
		errors.push(message);
		baseErrors.push(message);
	}
	if (baseErrors.length) {
		loadErrors = errors;
		return { files: loadedFiles.length, entries: exactMap.size, errors: [...errors], retained: exactMap.size > 0 };
	}
	if (hasOverride) {
		const before = errors.length;
		merge(nextOverride!);
		if (errors.length > before) overrideErrors.push(...errors.slice(before));
	}
	loadErrors = errors;
	// 重载时覆盖出错仍保留旧词典；冷启动时先提交有效内置词典，避免单个覆盖错误导致全界面回退英文。
	if (overrideErrors.length && exactMap.size > 0) {
		return { files: loadedFiles.length, entries: exactMap.size, errors: [...errors], retained: true };
	}
	if (overrideErrors.length && exactMap.size === 0) {
		// 丢弃可能已部分合入的覆盖词条，仅提交已完整校验的内置词典。
		entries.clear();
		files.length = 0;
		const names = fs.readdirSync(nextDir).filter(name => name.endsWith(".json")).sort((a, b) => (priorities.get(a) ?? 0) - (priorities.get(b) ?? 0) || a.localeCompare(b));
		const savedErrors = [...errors];
		errors.length = 0;
		for (const name of names) merge(path.join(nextDir, name));
		loadErrors = savedErrors;
		if (errors.length) return { files: 0, entries: 0, errors: savedErrors, retained: false };
	}

	// 先完成覆盖合并，再从最终键构建去标记键和动态提示模板。
	const normalized = new Map<string, string>();
	for (const [en, zh] of entries) {
		normalized.set(en.replace(TIP_NO_TERN, "").replace(TIP_NEW, "").trim(), zh);
	}
	for (const [en, zh] of normalized) registerTipEntry(en, zh, entries, patterns);
	const lower = new Map<string, string>();
	const conflicts = new Set<string>();
	for (const [key, zh] of entries) {
		if (key.length > 32) continue;
		const k = key.toLowerCase();
		if (lower.has(k) && lower.get(k) !== zh) conflicts.add(k);
		else lower.set(k, zh);
	}
	for (const key of conflicts) lower.delete(key);
	exactMap.clear();
	for (const [key, value] of entries) exactMap.set(key, value);
	exactLowerMap.clear();
	for (const [key, value] of lower) exactLowerMap.set(key, value);
	exactLowerConflicts.clear();
	for (const key of conflicts) exactLowerConflicts.add(key);
	tipPatterns.splice(0, tipPatterns.length, ...patterns);
	loadedFiles = files;
	dictDir = nextDir;
	userOverridePath = nextOverride;
	return { files: files.length, entries: exactMap.size, errors: [...loadErrors], retained: false };
}

export function isEnabled(): boolean {
	return enabled;
}

export function setEnabled(value: boolean): void {
	enabled = value;
}

export function isRecordUntranslated(): boolean {
	return recordUntranslated;
}

export function setRecordUntranslated(value: boolean): void {
	recordUntranslated = value;
}

export function getStats() {
	return {
		enabled,
		dictDir,
		loadedFiles: [...loadedFiles],
		loadErrors: [...loadErrors],
		untranslatedDropped,
		entries: exactMap.size,
		untranslatedCount: untranslated.size,
	};
}

export function getTopUntranslated(limit = Number.POSITIVE_INFINITY): Array<[string, number]> {
	return [...untranslated.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

export function clearUntranslated(): void {
	untranslated.clear();
	untranslatedDropped = 0;
}

function recordMiss(s: string) {
	if (!recordUntranslated || s.length < 2 || !/[a-zA-Z]/.test(s)) return;
	if (/^https?:\/\//.test(s) || /^[\/~.]/.test(s)) return;
	const count = untranslated.get(s);
	if (count !== undefined) { untranslated.set(s, count + 1); return; }
	if (untranslated.size >= 5000) { untranslatedDropped++; return; }
	untranslated.set(s, 1);
}

/**
 * Translate a UI string if an exact or template rule matches.
 * Returns the original string untouched when no rule applies (zero breakage).
 */
export function translateGlobal(input: string, allowLowerFallback = false): string {
	if (!enabled || !input) return input;
	const leading = input.match(/^\s*/)?.[0] ?? "";
	const trailing = input.match(/\s*$/)?.[0] ?? "";
	let core = input.slice(leading.length, input.length - trailing.length);
	if (!core || !/[a-zA-Z]/.test(core)) return input;

	// 0. Exact lookup WITH leading status glyph first (preserves `✓ Health check passed`, `◌ connecting`, `● connected`)
	const rawExact = exactMap.get(core);
	if (rawExact !== undefined) return leading + rawExact + trailing;
	const fleetStatusMatch = core.match(/^([▲○●✓■])\s+(\S+)\s+(finished|failed|stopped)(?:\s*·\s*(.+))?$/);
	if (fleetStatusMatch) {
		const [, g, n, st, tail] = fleetStatusMatch;
		return leading + `${g} ${n} ${st === "finished" ? "已完成" : st === "failed" ? "失败" : "已停止"}${tail ? ` · ${tail}` : ""}` + trailing;
	}

	// Preserve optional leading status glyph (`✓ `, `✔ `, `✗ `, `⚠ `, `◌ `, `● `, `○ `)
	let glyphPrefix = "";
	const gm = core.match(/^([✓✔✗✘⚠◌●○]\s+)/);
	if (gm) {
		glyphPrefix = gm[1]!;
		core = core.slice(glyphPrefix.length);
		if (!core || !/[a-zA-Z]/.test(core)) return input;
	}

	// 0b. Handle ANSI-embedded error/tip strings (e.g. `Server "x" not found.\n\nTip: Run \x1b[32m/mcp list\x1b[0m...`)
	if (core.includes("\x1b[")) {
		const stripped = core.replace(ANSI_RE, "");
		if (/^Server\s+"[^"]+"\s+not found\.\s+Tip:\s*Run\s+\/mcp list\s+to see available servers\.?$/s.test(stripped)) {
			const res = stripped.replace(/^Server\s+"([^"]+)"\s+not found\.\s+Tip:\s*Run\s+\/mcp list\s+to see available servers\.?$/s, '未找到服务器 "$1"。\n\n提示：运行 /mcp list 查看可用服务器。');
			return leading + glyphPrefix + res + trailing;
		}
		const mcpOut = postProcessMcpCanvasRow(core);
		if (mcpOut !== core) {
			return leading + glyphPrefix + mcpOut + trailing;
		}
	}

	// 1. Exact lookup
	const hit = exactMap.get(core);
	if (hit !== undefined) return leading + glyphPrefix + hit + trailing;

	// 2. Strip trailing colon/ellipsis and re-attach
	if (core.endsWith(":") || core.endsWith("…")) {
		const punct = core.slice(-1);
		const stem = core.slice(0, -1).trim();
		const stemHit = exactMap.get(stem);
		if (stemHit !== undefined) return leading + glyphPrefix + stemHit + (punct === ":" ? "：" : "…") + trailing;
	}

	// 3. Optional lowercase fallback (used for tabs/values/badges)
	if (allowLowerFallback && !exactLowerConflicts.has(core.toLowerCase())) {
		const lhit = ownValue(SHORT_VALUES, core) ?? exactLowerMap.get(core.toLowerCase());
		if (lhit !== undefined) return leading + glyphPrefix + lhit + trailing;
	}

	// 4. Template rules (dynamic numbers/versions/prefixes)
	for (const rule of TEMPLATE_RULES) {
		if (rule.re.test(core)) {
			const out =
				typeof rule.replace === "function"
					? core.replace(rule.re, rule.replace as (...a: string[]) => string)
					: core.replace(rule.re, rule.replace);
			if (out !== core) return leading + glyphPrefix + out + trailing;
		}
	}

	// 5. Multi-line fallback (for `showHookConfirm` `${title}\n${message}`, joined `showStatus`, and `USAGE` blocks)
	if (core.includes("\n")) {
		const lines = core.split("\n");
		let lineChanged = false;
		const nextLines = lines.map(line => {
			if (!line.trim()) return line;
			const tl = translateGlobal(line, false);
			if (tl !== line) lineChanged = true;
			return tl;
		});
		if (lineChanged) return leading + glyphPrefix + nextLines.join("\n") + trailing;
	}

	recordMiss(core);
	return input;
}

/**
 * Translate a plain text or `TspSpan[]` array without breaking span styles or hyperlinks.
 * For span arrays, translates each span's `.t` individually (skipping `code`/`mono` spans
 * and link hrefs), OR translates the joined text when it matches an entire tip verbatim.
 */
export function translateTspText(val: unknown): unknown {
	if (!enabled) return val;
	if (typeof val === "string") return translateGlobal(val);
	if (!Array.isArray(val) || val.length === 0) return val;

	// Check if entire array of spans represents a single plain text entry (e.g. welcome tip with links)
	let changed = false;
	const out = val.map(item => {
		if (typeof item === "string") {
			const t = translateGlobal(item);
			if (t !== item) changed = true;
			return t;
		}
		if (item && typeof item === "object" && typeof (item as { t?: unknown }).t === "string") {
			const span = item as { t: string; s?: string; href?: string };
			// Don't translate pure code/mono spans unless they are known UI labels
			if (span.s && /\b(?:code|mono)\b/.test(span.s)) return item;
			const t = translateGlobal(span.t);
			if (t !== span.t) {
				changed = true;
				return { ...span, t };
			}
		}
		return item;
	});
	return changed ? out : val;
}

/** Match a single tip string against exact `tips.json` entries and compiled `{key:...}` patterns. */
function matchTipString(raw: string): string | null {
	const core = raw.replace(TIP_NO_TERN, "").replace(TIP_NEW, "").trim();
	if (!core) return null;
	const exact = exactMap.get(core);
	if (exact !== undefined) return exact;
	for (const tp of tipPatterns) {
		const m = tp.re.exec(core);
		if (m) {
			let out = tp.zhTemplate;
			for (let i = 0; i < tp.placeholders.length; i++) {
				const ph = tp.placeholders[i]!;
				const captured = m[i + 1] ?? "";
				out = out.replace(ph, () => captured);
			}
			return out;
		}
	}
	return null;
}

/**
 * Translate a Tip body that may contain markdown links `[label](url)` and expanded key glyphs.
 * When `tips.txt` entries are rendered as `TspSpan[]`, link labels are split into separate spans;
 * this helper reconstructs them, matches exact/pattern tips, and re-splits link spans with hrefs intact.
 */
export function translateTipValue(val: unknown): unknown {
	if (!enabled) return val;
	if (typeof val === "string") return matchTipString(val) ?? translateGlobal(val);
	if (!Array.isArray(val)) return val;
	type Span = { t: string; s?: string; href?: string; [key: string]: unknown };
	const originals: Span[] = [];
	for (const item of val) {
		if (typeof item === "string") originals.push({ t: item });
		else if (item && typeof item === "object" && typeof item.t === "string") originals.push(item);
		else return val;
	}
	const joined = originals.map(span => span.href ? "[" + span.t + "](" + span.href + ")" : span.t).join("");
	const translated = matchTipString(joined);
	if (translated === null) return translateTspText(val);
	const out: Span[] = [];
	const used = new Set<Span>();
	const base = originals.find(span => !span.href && !/\b(?:code|mono|key|kbd)\b/.test(span.s ?? ""));
	const anchors = originals.filter(span => !span.href && span.t.trim().length > 0 && /\b(?:code|mono|key|kbd)\b/.test(span.s ?? ""));
	const append = (text: string) => {
		while (text) {
			let selected: Span | undefined;
			let offset = text.length;
			for (const span of anchors) {
				if (used.has(span)) continue;
				const index = text.indexOf(span.t);
				if (index >= 0 && index < offset) { selected = span; offset = index; }
			}
			if (!selected) { out.push({ ...(base ?? {}), t: text }); break; }
			if (offset) out.push({ ...(base ?? {}), t: text.slice(0, offset) });
			out.push({ ...selected });
			used.add(selected);
			text = text.slice(offset + selected.t.length);
		}
	};
	let last = 0;
	while (last < translated.length) {
		let selected: { span: Span; start: number; labelEnd: number; end: number } | undefined;
		for (const span of originals) {
			if (!span.href || used.has(span)) continue;
			const marker = "](" + span.href + ")";
			const labelEnd = translated.indexOf(marker, last);
			if (labelEnd < 0) continue;
			const start = translated.lastIndexOf("[", labelEnd);
			if (start < last) continue;
			if (!selected || start < selected.start) selected = { span, start, labelEnd, end: labelEnd + marker.length };
		}
		if (!selected) break;
		append(translated.slice(last, selected.start));
		out.push({ ...selected.span, t: translated.slice(selected.start + 1, selected.labelEnd) });
		used.add(selected.span);
		last = selected.end;
	}
	append(translated.slice(last));
	if (originals.some(span => (span.href || /\b(?:key|kbd)\b/.test(span.s ?? "")) && !used.has(span))) return val;
	return out;
}

const HUB_COLON_HINTS: ReadonlyArray<readonly [RegExp, string]> = [
	[/:agents\b/g, ":子智能体"],
	[/:activity\b/g, ":活动"],
	[/:select\b/g, ":选择"],
	[/:roster\b/g, ":花名册"],
	[/:details\b/g, ":详情"],
	[/:scroll\b/g, ":滚动"],
	[/:open\b/g, ":打开"],
	[/:transcript\b/g, ":对话记录"],
	[/:follow\b/g, ":跟随"],
	[/:manage\b/g, ":管理"],
	[/:revive\b/g, ":恢复"],
	[/:kill\b/g, ":终止"],
	[/:close\b/g, ":关闭"],
	[/:filter\b/g, ":筛选"],
	[/:scope\b/g, ":范围"],
	[/:search\b/g, ":搜索"],
	[/:by parent\b/g, ":按父级"],
	[/:flat\b/g, ":平铺"],
];

const HUB_EXACT_MAP: Readonly<Record<string, string>> = {
	Roster: "花名册",
	Flat: "平铺",
	"By parent": "按父级",
	Task: "任务",
	Current: "当前",
	Usage: "用量",
	usage: "用量",
	Lineage: "层级",
	Changes: "变更",
	following: "跟随中",
	paused: "已暂停",
	running: "运行中",
	idle: "空闲",
	parked: "挂起",
	aborted: "已中止",
	"read-only": "只读",
	"just now": "刚刚",
};

/** Model Hub / Browser top `Kind:` and `Roles:` segment-track tab labels. */
const MODEL_KIND_TAB_MAP: Readonly<Record<string, string>> = {
	all: "全部",
	All: "全部",
	chat: "对话",
	Chat: "对话",
	tiny: "微型",
	Tiny: "微型",
	image: "图像",
	Image: "图像",
	tts: "语音合成",
	TTS: "语音合成",
	stt: "语音识别",
	STT: "语音识别",
	search: "搜索",
	Search: "搜索",
	judge: "评审",
	Judge: "评审",
	embedding: "嵌入向量",
	Embedding: "嵌入向量",
	rerank: "重排",
	Rerank: "重排",
	video: "视频",
	Video: "视频",
	kind: "专用",
	kinds: "专用",
	Kinds: "专用",
};

/**
 * ANSI-safe post-processor for hardcoded UI chrome strings emitted directly by painters.
 * Preserves box-border right edges (`│` / `╮` / `╯`) by recalculating padding with `visibleWidth()`.
 */
export function postProcessChromeRow(row: string, targetWidth?: number, role?: string): string {
	const isNoticeRole = role === "omp.notice" || role?.startsWith("omp.notice.");
	if (!enabled || !row || (!/[a-zA-Z]/.test(row) && !(isNoticeRole && /(?:错误|警告):/.test(row)))) return row;
	const { body: workRow, tail: scrollTail } = stripTrailingScrollbar(row);

	const isModelScreen =
		role === "omp.model-hub" ||
		role === "omp.model-picker" ||
		role === "omp.model-browser" ||
		role === "omp.hub.agents" ||
		role === "omp.setup.model";
	const isHubScreen = role === "omp.hub" || role === "omp.agents" || role === "omp.agent-hub";
	const isReportScreen = role === "omp.report" || role?.startsWith("omp.report.");
	const isAutoresearchScreen =
		role === "omp.widget.autoresearch" ||
		role === "omp.app.autoresearch" ||
		role === "omp.autoresearch" ||
		role?.startsWith("omp.autoresearch.");
	const isContextScreen = role === "omp.context" || role?.startsWith("omp.context.");
	const isJobsHud = role === "omp.hud.jobs" || role?.startsWith("omp.hud.job");
	const isSubagentsHud = role === "omp.hud.subagents";
	const isTodoHud = role === "omp.hud.todo";
	const isProgressHud = role === "omp.hud.progress" || role === "omp.hud.compaction";
	const isQueueScreen = role === "omp.queue" || role?.startsWith("omp.queue.");
	const isCompactionDividerRole =
		role === "omp.compaction" || role?.startsWith("omp.compaction.") ||
		role === "omp.divider" || role?.startsWith("omp.divider.") ||
		role === "omp.handoff" || role?.startsWith("omp.handoff.") ||
		role === "omp.branch" || role?.startsWith("omp.branch.");
	const isWelcomeScreen = role === "omp.welcome" || role?.startsWith("omp.welcome.");
	const isStatusScreen = role === "omp.status" || role?.startsWith("omp.status.");
	const isJobsSheet = role === "omp.jobs" || role?.startsWith("omp.jobs.");
	const isAsyncNotice = role === "omp.status-block" || role === "omp.notice.async" || role?.startsWith("omp.notice.async.");
	const isCollabQr = role === "omp.collab.qrcode";
	const isGitApp = role === "omp.app.git" || role === "omp.app.git-narrow" || role?.startsWith("omp.app.git.");
	const isLogsApp = role === "omp.app.logs" || role?.startsWith("omp.app.logs.");
	const isPsApp = role === "omp.app.ps" || role?.startsWith("omp.app.ps.") || role === "omp.ps.processes" || role === "omp.ps.info";
	const isShellApp = role === "omp.app.shell" || role?.startsWith("omp.app.shell.");
	const isRawSseApp = role === "omp.debug.bar";
	const isPlanReviewScreen = role === "omp.planReview" || role?.startsWith("omp.planReview.");
	const isExtensionsScreen = role === "omp.extensions" || role?.startsWith("omp.extensions.");
	const isTrayOrFleet =
		role === "omp.tray" || role?.startsWith("omp.tray.") ||
		role === "omp.tan" || role?.startsWith("omp.tan.") ||
		role === "omp.agent" || role?.startsWith("omp.agent.") ||
		role === "omp.job" || role?.startsWith("omp.job.") ||
		role === "omp.fleet" || role?.startsWith("omp.fleet.");
	const plainRow = workRow.replace(ANSI_RE, "");
	const isCompactionDividerLine =
		/^\s*─+.*\b(?:remote[\s-]?compacted|snap[\s-]?compacted|soft[\s-]?compacted|auto[\s-]?compacted|compacted|handed[\s-]?off|smol[\s-]?scanned|shaken|compaction summary|branch summary|context compacted|context was compacted)\b.*─+\s*$/i.test(plainRow);
	const isCompactionDivider = isCompactionDividerRole || isCompactionDividerLine;
	const isModelKindRow =
		isModelScreen && (/\b(?:Kind|Roles):/.test(plainRow) || /(?:类型|角色)：/.test(plainRow));

	let changed = false;
	const out = workRow.replace(
		new RegExp(`(${ANSI_SEQ_SOURCE}+)|([^\\x1b]+)`, "g"),
		(match, ansi: string | undefined, text: string | undefined) => {
			if (ansi !== undefined) return ansi;
			if (!text) return match;
			let cur = text;

			// 0. Model Hub / Model Browser uppercase & lowercase role tags/chips & thinking-level labels
			if (isModelScreen) {
				// Top `Kind:` / `Roles:` segment-track tabs (`all`, `chat`, `tiny`, `image`, `tts`, `stt`, `search`, `judge`, `embedding`, `rerank`, `video`, `kinds`)
				if (isModelKindRow) {
					const km = cur.match(/^(\s*)(all|All|chat|Chat|tiny|Tiny|image|Image|tts|TTS|stt|STT|search|Search|judge|Judge|embedding|Embedding|rerank|Rerank|video|Video|kind|kinds|Kinds)(\s*)$/);
					if (km && ownValue(MODEL_KIND_TAB_MAP, km[2]!)) {
						changed = true;
						return `${km[1]}${ownValue(MODEL_KIND_TAB_MAP, km[2]!)}${km[3]}`;
					}
				}
				// Whole-run exact tag (uppercase padded in Roles table, or lowercase chip after status glyph)
				const tagMatch = cur.match(
					/^(\s*(?:[^\w\s/-]+\s+)?)(DEFAULT|SMOL|SLOW|VISION|PLAN|COMMIT|TINY|MEMORY|TASK|ADVISOR|WIDGET|IMAGE|WEB|SPEECH|DICTATION|JUDGE|default|smol|slow|vision|plan|commit|tiny|memory|task|advisor|widget|image|web|speech|dictation|judge|current)(\s*)$/,
				);
				if (tagMatch) {
					const zhTag = ownValue(MODEL_HUB_TAG_MAP, tagMatch[2]!);
					if (zhTag) {
						changed = true;
						const origW = hostWidth.visibleWidth(tagMatch[2]!);
						const zhW = hostWidth.visibleWidth(zhTag);
						const padDelta = origW - zhW;
						const tail = tagMatch[3]!;
						// Preserve column padding inside Roles table (`padEnd(tagWidth)`)
						const tailSpaces = tail.match(/(\s*)$/)?.[1]?.length ?? 0;
						const trimCount = padDelta < 0 ? Math.min(tailSpaces, -padDelta) : 0;
						const nextTail =
							tagMatch[2] === tagMatch[2]!.toUpperCase() && padDelta !== 0
								? padDelta > 0
									? tail + hostWidth.spaces(padDelta)
									: tail.slice(0, tail.length - trimCount)
								: tail;
						return `${tagMatch[1]}${zhTag}${nextTail}`;
					}
				}
				// Inline lowercase role chips separated by ` · ` (never adjacent to `/` or `-`, so model IDs are untouched!)
				if (/(?:^|[\s●○◆✓·])(default|smol|slow|vision|plan|commit|tiny|memory|task|advisor|widget|image|web|speech|dictation|judge|current)(?=$|[\s·])/.test(cur) && !cur.includes("/")) {
					const replaced = cur.replace(
						/(^|[\s●○◆✓·])(default|smol|slow|vision|plan|commit|tiny|memory|task|advisor|widget|image|web|speech|dictation|judge|current)(?=$|[\s·])/g,
						(_m, pre: string, roleTok: string) => `${pre}${ownValue(MODEL_HUB_TAG_MAP, roleTok) ?? roleTok}`,
					);
					if (replaced !== cur) {
						cur = replaced;
						changed = true;
					}
				}
				// Inline thinking level labels (standalone OR right after a thinking glyph like `󰟷 high` / `⦸ off`)
				const thinkMatch = cur.match(/^(\s*(?:[^\w\s]+\s+)?)?(inherit|off|min|minimal|low|medium|high|xhigh|max|ultra|persistent|auto)(\s*)$/);
				if (thinkMatch) {
					const zh = ownValue(THINKING_LABEL_MAP, thinkMatch[2]!);
					if (zh) {
						changed = true;
						return `${thinkMatch[1] ?? ""}${zh}${thinkMatch[3]}`;
					}
				}
				// Inline ` · high` thinking chips when sharing a run with a role chip
				if (/[·•]\s*(inherit|off|min|minimal|low|medium|high|xhigh|max|ultra|persistent|auto)(?=$|\s|·)/.test(cur) && !cur.includes("/")) {
					const replacedT = cur.replace(
						/([·•]\s*)(inherit|off|min|minimal|low|medium|high|xhigh|max|ultra|persistent|auto)(?=$|\s|·)/g,
						(_m, sep: string, lvl: string) => `${sep}${ownValue(THINKING_LABEL_MAP, lvl) ?? lvl}`,
					);
					if (replacedT !== cur) {
						cur = replacedT;
						changed = true;
					}
				}
				// ` · thinking high` -> ` · 思考强度 高`
				if (/\bthinking\s+(inherit|off|min|minimal|low|medium|high|xhigh|max|ultra|persistent|auto)\b/.test(cur)) {
					cur = cur.replace(
						/\bthinking\s+(inherit|off|min|minimal|low|medium|high|xhigh|max|ultra|persistent|auto)\b/g,
						(_m, lvl: string) => `思考强度 ${ownValue(THINKING_LABEL_MAP, lvl) ?? lvl}`,
					);
					changed = true;
				}
			}

			// 0b. Agent Hub (`omp.hub`, Alt+A / double-tap left) key:action footers & section/status labels
			if (isHubScreen) {
				// Recent-activity tool row (`21:59:20 ✓ bash Checking repo states`)
				const hubConciseMatch = plainRow.match(/^(\s*[│┃\s]*\d{2}:\d{2}:\d{2}\s+\S+\s+)([a-z][a-z0-9_-]*)(?=\s|$)/);
				const hubConciseTool = hubConciseMatch ? ownValue(BUILTIN_TOOL_LABEL_MAP, hubConciseMatch[2]!) : undefined;
				if (hubConciseMatch && hubConciseTool !== undefined) {
					const tName = hubConciseMatch[2]!;
					if (cur.trim() === tName && !plainRow.includes(` ${tName} ${tName}`)) {
						changed = true;
						return cur.replace(tName, hubConciseTool);
					}
					const inlineM = cur.match(/^(\s*[│┃\s]*\d{2}:\d{2}:\d{2}\s+\S+\s+)([a-z][a-z0-9_-]*)(?=\s|$)/);
					const inlineTool = inlineM ? ownValue(BUILTIN_TOOL_LABEL_MAP, inlineM[2]!) : undefined;
					if (inlineM && inlineTool !== undefined) {
						changed = true;
						return `${inlineM[1]}${inlineTool}${cur.slice(inlineM[0].length)}`;
					}
				}
				for (const [re, rep] of HUB_COLON_HINTS) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep);
						changed = true;
					}
					re.lastIndex = 0;
				}
				if (cur.includes("Roster · ")) {
					cur = cur.replaceAll("Roster · ", "花名册 · ");
					changed = true;
				}
				if (cur.includes("Flat/")) {
					cur = cur.replaceAll("Flat/", "平铺/");
					changed = true;
				}
				if (cur.includes("/By parent")) {
					cur = cur.replaceAll("/By parent", "/按父级");
					changed = true;
				}
				const hubLead = cur.match(/^(\s*)/)?.[1] ?? "";
				const hubTrail = cur.match(/(\s*)$/)?.[1] ?? "";
				const hubCore = cur.slice(hubLead.length, cur.length - hubTrail.length);
				const hubZh = ownValue(HUB_EXACT_MAP, hubCore);
				if (hubZh !== undefined) {
					changed = true;
					return hubLead + hubZh + hubTrail;
				}
				if (/\b(\d+)\s+(running|idle|parked|aborted)\b/.test(cur)) {
					cur = cur.replace(
						/\b(\d+)\s+(running|idle|parked|aborted)\b/g,
						(_m, n: string, st: string) => `${n} ${ownValue(HUB_EXACT_MAP, st) ?? st}`,
					);
					changed = true;
				}
				if (/\b(\d+)\s+tools\b/.test(cur)) {
					cur = cur.replace(/\b(\d+)\s+tools\b/g, "$1 工具");
					changed = true;
				}
				// Agent Hub usage / metrics / counts / relative age
				const hubRules: ReadonlyArray<readonly [RegExp, string]> = [
					[/\b(\d+)\/(\d+)\s+measured\b/g, "$1/$2 已统计"],
					[/\b(\d+)\/(\d+)\s+timed\b/g, "$1/$2 已计时"],
					[/\bagent time\s*—/g, "子智能体耗时 —"],
					[/\bagent time\b/g, "子智能体耗时"],
					[/\b(\d[\d,]*)\s+req\b/g, "$1 请求"],
					[/\b(\d[\d,]*)\s+tok\b/g, "$1 Token"],
					[/\busage(?=\s*(?:·|—|$))/g, "用量"],
					[/\bjust now\b/g, "刚刚"],
					[/\bfollowing\b/g, "跟随中"],
					[/\bpaused\b/g, "已暂停"],
					[/\b(\d+[smhd])\s+ago\b/g, "$1 前"],
					[/\bactive\s+(?=\d|—)/g, "活跃 "],
					[/\b(\d+)\s+children\b/g, "$1 个子智能体"],
					[/\bSpawned by\s+/g, "由谁创建："],
					[/\bRegistered\s+/g, "注册于 "],
				];
				for (const [re, rep] of hubRules) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep);
						changed = true;
					}
					re.lastIndex = 0;
				}
			}
			// 0b2. Notice lines (`omp.notice.*`): safety net for `Error: ...` / `Warning: ...` rows
			if (role === "omp.notice" || role?.startsWith("omp.notice.")) {
				const nMatch = cur.match(/^(\s*)(Error|Warning|错误|警告)(:\s*|：\s*)(.+)$/);
				if (nMatch) {
					const zhLabel = nMatch[2] === "Error" ? "错误" : nMatch[2] === "Warning" ? "警告" : nMatch[2]!;
					const zhBody = translateGlobal(nMatch[4]!);
					const next = `${nMatch[1]}${zhLabel}：${zhBody}`;
					if (next !== cur) {
						changed = true;
						return next;
					}
				}
			}
			// 0c. Command report views (`omp.report`: /ssh, /mcp, /advisor, /jobs, /memory)
			if (isReportScreen) {
				const reportExact: Readonly<Record<string, string>> = {
					"Provider": "提供商",
					"Quota": "配额",
					"Messages": "消息",
					"Context": "上下文",
					"Spend": "消耗",
					"Totals": "总计",
					"Discovered": "自动发现",
					"read-only": "只读",
					"Model:": "模型：",
					"Tokens:": "Token：",
					"User:": "用户：",
					"Assistant:": "助手：",
					"Total:": "合计：",
					"Input:": "输入：",
					"Output:": "输出：",
					"Cache Read:": "缓存读取：",
					"Cost:": "费用：",
					"Running:": "运行中：",
					"Templates:": "模板：",
					"[running]": "[运行中]",
					"[off]": "[关闭]",
					"[no model]": "[无模型]",
					"[quota exhausted]": "[配额耗尽]",
					"[error]": "[错误]",
					"Advisor is disabled.": "顾问已禁用。",
					"No async jobs yet.": "暂无异步任务。",
					"No model is assigned to the 'advisor' role.": "未给 'advisor' 角色分配模型。",
					"Available Tools": "可用工具",
					"No tools are currently visible to the agent.": "当前智能体没有任何可见工具。",
					"No description provided.": "未提供说明。",
					"Status: enabled": "状态：已启用",
					"Status: disabled": "状态：已禁用",
					"Live provider requests": "实时提供商请求",
				};
				const rLead = cur.match(/^(\s*)/)?.[1] ?? "";
				const rTrail = cur.match(/(\s*)$/)?.[1] ?? "";
				const rCore = cur.slice(rLead.length, cur.length - rTrail.length);
				const reportZh = ownValue(reportExact, rCore);
				if (reportZh !== undefined) {
					changed = true;
					return rLead + reportZh + rTrail;
				}
				const rRules: ReadonlyArray<readonly [RegExp, string]> = [
					[/^Configured model "([^"]+)" is unavailable\.?$/, '已配置的模型 "$1" 不可用。'],
					[/\bUse \/ssh add to add a host\./g, "使用 /ssh add 添加主机。"],
					[/\bUse \/mcp add to add a server\./g, "使用 /mcp add 添加服务器。"],
					[/^(\s*)Use\s+$/, "$1使用 "],
					[/^(\s*)to add a host\.$/, "$1添加主机。"],
					[/^(\s*)to add a server\.$/, "$1添加服务器。"],
					[/\bDiscovered\b/g, "自动发现"],
					[/\bread-only\b/g, "只读"],
					[/^(\s*)Running:\s+/gm, "$1运行中："],
					[/^(\s*)Model:\s+/gm, "$1模型："],
					[/^(\s*)Tokens:\s+/gm, "$1Token："],
					[/^(\s*)User:\s+/gm, "$1用户："],
					[/^(\s*)Assistant:\s+/gm, "$1助手："],
					[/^(\s*)Total:\s+/gm, "$1合计："],
					[/^(\s*)Input:\s+/gm, "$1输入："],
					[/^(\s*)Output:\s+/gm, "$1输出："],
					[/^(\s*)Cache Read:\s+/gm, "$1缓存读取："],
					[/^(\s*)Cost:\s+/gm, "$1费用："],
					[/\b(\d[\d,]*)\s+in\s*\/\s*(\d[\d,]*)\s+out\b/g, "$1 输入 / $2 输出"],
					// `omp.report` panel titles & footer (`PgUp/PgDn scroll · <key> to close`)
					[/\bAvailable Tools\b/g, "可用工具"],
					[/\bPgUp\/PgDn scroll\s*·\s*/g, "PgUp/PgDn 滚动 · "],
					[/\s+to close(?=\s*(?:│|$))/g, " 关闭"],
					// `/tools` Markdown table header (`Tool` / `Description`)
					[/^(\s*[│|]?\s*)Tool(\s*)(?=[│|]|$)/g, (_m, pre: string, sp: string) => `${pre}工具${sp}`],
					[/^(\s*[│|]?\s*)Description(\s*)(?=[│|]|$)/g, (_m, pre: string, sp: string) => `${pre}说明${sp}`],
					// `/tools` empty state & missing description
					[/\bNo tools are currently visible to the agent\./g, "当前智能体没有任何可见工具。"],
					[/\bNo description provided\./g, "未提供说明。"],
					// `/tools` core built-in tool lead sentences (display-only, exact phrases)
					[/\bPersistent bash 5\.3\./g, "持久化 Bash 5.3 会话。"],
					[/\bUse `read` for static web; browser only if needed\./g, "读取本地文件/目录或静态网页（必要时再用浏览器）。"],
					[/\bSHOULD `edit` existing files; `write` for required new files or whole-file replacement\. NEVER create docs or emojis unless requested\./g, "修改现有文件优先用 `edit`；新建文件或整文件覆盖用 `write`。"],
					[/\bEdit by description\./g, "按自然语言描述编辑文件。"],
					[/\bStructural code search via ast-grep\. Use when syntax shape matters more than text \(calls, declarations, language constructs\)\./g, "通过 ast-grep 进行结构化语法树搜索。"],
					[/\bStructural AST-aware rewrites via ast-grep\. Use for codemods where text replace is unsafe\./g, "通过 ast-grep 进行 AST 结构化安全改写。"],
					[/\bAsk the user to fill in one HTML form; blocks until they submit or cancel\./g, "向用户弹出 HTML 表单并等待提交或取消。"],
					[/\bWait only when blocked with nothing else to do\./g, "仅在阻塞且无其他任务时等待后台任务或子智能体。"],
					[/\bSpawn `tasks\[\]` concurrently; IDs return immediately\./g, "并发启动多个子智能体任务并立即返回 ID。"],
					[/\bKnown URLs\/programmatic data → `read`\./g, "网页搜索（已知 URL 或接口数据请改用 `read`）。"],
					[/\bManage active goal-mode objective\./g, "管理当前目标模式（Goal Mode）的任务目标。"],
					[/\bDebugger access\. Prefer over bash for program state, breakpoints, stepping, or thread inspection\./g, "调试器访问（断点、单步、线程与状态查看）。"],
					[/\bSearch long-term memory; return raw relevance-ranked matching entries\./g, "检索长期记忆，返回按相关性排序的原始条目。"],
					[/\bStore ≥1 fact in long-term memory for future sessions\./g, "将重要事实写入长期记忆以供后续会话使用。"],
					[/\bCapture reusable lessons in long-term memory; optionally mint\/enhance a managed skill in the same call\./g, "将可复用经验写入长期记忆，并可同步创建或增强技能。"],
					[/\bContext checkpoint: before exploratory work; later `rewind`, retaining only concise report\./g, "创建上下文检查点，后续可 `rewind` 仅保留精简报告。"],
					[/\bEnd the active checkpoint; rewind context to it, replacing intermediate exploration with your report\./g, "结束当前检查点并回退上下文，用报告替代探索过程。"],
					[/\bSelective commits in a shared worktree: commit only the changes you and your subagents made while other agents and the user keep editing\./g, "共享工作树下的选择性提交（仅提交自身与子智能体的改动）。"],
					[/\bGenerate a speech audio file from text and write it to output_path\./g, "将文本合成为语音文件并写入 output_path。"],
					[/\bAccept newest draft as final output; end run\./g, "接受最新草稿作为最终输出并结束运行。"],
					[/\bSubmit compressed source draft \+ every drop\./g, "提交压缩后的源草稿及删减项。"],
				];
				for (const [re, rep] of rRules) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep);
						changed = true;
					}
					re.lastIndex = 0;
				}
			}
			// 0d. Autoresearch widget & sheet (`omp.widget.autoresearch`, `omp.app.autoresearch`, `omp.autoresearch.*`)
			if (isAutoresearchScreen) {
				const arExact: Readonly<Record<string, string>> = {
					"autoresearch": "自动研究",
					"running...": "运行中…",
					"pass": "通过",
					"fail": "失败",
					"passed": "通过",
					"failed": "失败",
					"mode on": "已开启",
					"mode off": "已关闭",
					"baseline pending": "待建立基线",
					"segment complete": "本阶段已完成",
					"run the baseline": "运行基线实验",
					"log_experiment required": "需调用 log_experiment 记录",
					"no kept runs yet": "暂无保留的运行",
					"No experiments logged yet.": "尚未记录任何实验。",
					"Current segment: 0 runs": "当前阶段：0 次运行",
					"Baseline: pending": "基线：待定",
					"Next action: finish log_experiment before starting another run.": "下一步：先调用 log_experiment 记录结果，再开始下一次运行。",
					"Next action: run and log the baseline experiment.": "下一步：运行并记录基线实验。",
					"Mode: off": "模式：已关闭",
					"Mode: mode on": "模式：已开启",
					"Mode: baseline pending": "模式：待建立基线",
					"Mode: segment complete": "模式：本阶段已完成",
					"keep": "保留",
					"discard": "丢弃",
					"crash": "崩溃",
					"checks_failed": "校验失败",
					"commit": "提交",
					"status": "状态",
					"description": "说明",
				};
				const arLead = cur.match(/^(\s*(?:\|\s*)?)/)?.[1] ?? "";
				const arTrail = cur.match(/(\s*)$/)?.[1] ?? "";
				const arCore = cur.slice(arLead.length, cur.length - arTrail.length);
				const arZh = ownValue(arExact, arCore);
				if (arZh !== undefined) {
					changed = true;
					const zh = arZh;
					// Preserve table cell width for fixed-column headers & status cells (`commit`/`status`/`description`/`keep`/etc.)
					if (arCore === "commit" || arCore === "status" || arCore === "description" || arCore === "keep" || arCore === "discard" || arCore === "crash" || arCore === "checks_failed" || arCore === "passed" || arCore === "failed") {
						const delta = hostWidth.visibleWidth(arCore) - hostWidth.visibleWidth(zh);
						if (delta > 0) return arLead + zh + arTrail + hostWidth.spaces(delta);
						if (delta < 0) {
							const trimCount = Math.min(arTrail.length, -delta);
							return arLead + zh + arTrail.slice(0, arTrail.length - trimCount);
						}
					}
					return arLead + zh + arTrail;
				}
				const arRules: ReadonlyArray<readonly [RegExp, string]> = [
					[/\bautoresearch:\s*/g, "自动研究："],
					[/\bautoresearch\b(?=\s|$)/g, "自动研究"],
					[/\bcollapse\b/g, "折叠"],
					[/\bexpand\b/g, "展开"],
					[/\boverlay\b/g, "全屏"],
					[/\bpending run #(\d+)\b/gi, "待记录运行 #$1"],
					[/\bPending run:\s*#(\d+)\s*\((passed|failed)\)\s*—\s*log_experiment required/g, (_m, n: string, st: string) => `待记录运行：#${n}（${st === "passed" ? "通过" : "失败"}）— 需调用 log_experiment 记录`],
					[/\bPending run:\s*#(\d+)/g, "待记录运行：#$1"],
					[/\bResult:\s*passed\b/g, "结果：通过"],
					[/\bResult:\s*failed\b/g, "结果：失败"],
					[/\bCurrent segment:\s*(\d+)\s+runs\s+(\d+)\s+kept\s+(\d+)\s+discarded\s+(\d+)\s+crashed\s+(\d+)\s+checks_failed/g, "当前阶段：$1 次运行  $2 保留  $3 丢弃  $4 崩溃  $5 校验失败"],
					[/\bCurrent segment:\s*(\d+)\s+runs\b/g, "当前阶段：$1 次运行"],
					[/\bArchived from earlier segments:\s*(\d+)\s+runs\b/g, "早期阶段归档：$1 次运行"],
					[/\bBaseline:\s*pending\b/g, "基线：待定"],
					[/\bBaseline:\s*/g, "基线："],
					[/\bBest:\s*/g, "最佳："],
					[/\bSecondary:\s*/g, "次要指标："],
					[/\bMode:\s*(mode on|mode off|baseline pending|segment complete|off)\b/g, (_m, st: string) => {
						const m: Record<string, string> = { "mode on": "已开启", "mode off": "已关闭", off: "已关闭", "baseline pending": "待建立基线", "segment complete": "本阶段已完成" };
						return `模式：${ownValue(m, st) ?? st}`;
					}],
					[/\b(mode on|mode off|baseline pending|segment complete)\b/g, (_m, st: string) => {
						const m: Record<string, string> = { "mode on": "已开启", "mode off": "已关闭", "baseline pending": "待建立基线", "segment complete": "本阶段已完成" };
						return ownValue(m, st) ?? st;
					}],
					[/\blog_experiment required\b/g, "需调用 log_experiment 记录"],
					[/\brun the baseline\b/g, "运行基线实验"],
					[/\bno kept runs yet\b/g, "暂无保留的运行"],
					[/\.\.\.\s*(\d+)\s+earlier runs hidden\s*\.\.\./g, "… 已隐藏更早的 $1 次运行 …"],
					[/\b(\d+)\s+runs\b/g, "$1 次运行"],
					[/\b(\d+)\s+kept\b/g, "$1 保留"],
					[/\+(\d+)\s+archived\b/g, "+$1 归档"],
					[/\b(\d+)\s+crash\b/g, "$1 崩溃"],
					[/\b(\d+)\s+checks_failed\b/g, "$1 校验失败"],
					[/\bbest\s+(?=\d|-)/g, "最佳 "],
					[/\bbaseline\s+(?=\d|-)/g, "基线 "],
					[/\bconf\s+(?=\d)/g, "置信度 "],
					[/\brunning\s+(?=\d)/g, "运行中 "],
					[/\brunning\.\.\./g, "运行中…"],
				];
				for (const [re, rep] of arRules) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep);
						changed = true;
					}
					re.lastIndex = 0;
				}
			}
			// 0e. Context Viewer (`/context`: `omp.context` / `omp.context.*`)
			if (isContextScreen) {
				const ctxLabels: Readonly<Record<string, string>> = {
					...CONTEXT_LABEL_MAP,
					"Category totals split Used by estimated share; the entries inside may not add up to them.":
						"分类总计按估算占比拆分“已用”总量；内部条目之和可能与其略有差异。",
					"Snapcompact: inactive (model has no image input)": "快照压缩：未启用（当前模型不支持图像输入）",
					"Snapcompact (estimated wire savings)": "快照压缩（预估传输节省）",
					"N/A · Interrupted": "不适用 · 已中断",
					"[Encrypted thinking]": "[已加密思考]",
					"[Content unavailable]": "[内容不可用]",
					"[Arguments unavailable]": "[参数不可用]",
					"unknown": "未知",
				};
				const ctxLead = cur.match(/^([│┃║\s]*)/)?.[1] ?? "";
				const ctxTrail = cur.match(/([\s│┃║]*)$/)?.[1] ?? "";
				const ctxCore = cur.slice(ctxLead.length, cur.length - ctxTrail.length);
				const ctxZh = ownValue(ctxLabels, ctxCore);
				if (ctxZh !== undefined) {
					changed = true;
					const zh = ctxZh;
					// Keep trailing padding adjusted for CJK width so legend token/share columns stay aligned
					const delta = hostWidth.visibleWidth(ctxCore) - hostWidth.visibleWidth(zh);
					if (ctxTrail.length > 0 && delta !== 0 && !/[│┃║]/.test(ctxTrail)) {
						const nextTrail =
							delta > 0
								? ctxTrail + hostWidth.spaces(delta)
								: ctxTrail.slice(0, ctxTrail.length - Math.min(ctxTrail.length, -delta));
						return ctxLead + zh + nextTrail;
					}
					return ctxLead + zh + ctxTrail;
				}
				const ctxRules: ReadonlyArray<readonly [RegExp, string | ((...args: string[]) => string)]> = [
					[/\bContext\s*·\s*/g, "上下文 · "],
					[/\bno model\b(?=\s*─|\s*│|\s*$)/g, "无模型"],
					[/^(\s*)Used\s+([\d,]+)\s+of\s+([\d,]+)\s+tokens\s*·\s*(<?\d+(?:\.\d+)?%)/g, "$1已用 $2 / $3 Token · $4"],
					[/^(\s*)of\s+([\d,]+)\s+tokens\s*·\s*(<?\d+(?:\.\d+)?%)/g, "$1/ $2 Token · $3"],
					[/^(\s*)([\d,]+)\s+left before auto-compaction at\s+(<?\d+(?:\.\d+)?%)/g, "$1距自动压缩（$3）还剩 $2"],
					[/^(\s*)Past auto-compaction at\s+(<?\d+(?:\.\d+)?%)/g, "$1已超过自动压缩阈值（$2）"],
					[/^(\s*)([\d,]+)\s+free(?=\s*(?:│|$))/g, "$1剩余 $2"],
					[/\bAuto-compaction at\s+(<?\d+(?:\.\d+)?%)\s*·\s*([\d,]+)\s+tokens\b/g, "自动压缩阈值 $1 · $2 Token"],
					[/\bContext usage by category\b/g, "按分类统计的上下文占用"],
					[/\bCategory totals split Used by estimated share; the entries inside may not add up to them\./g, "分类总计按估算占比拆分“已用”总量；内部条目之和可能与其略有差异。"],
					[
						/((?:\d+\s+instruction files?(?:\s+and\s+\d+\s+skills?)?|\d+\s+skills?))\s+stays?\s+in System Prompt:\s*the system prompt changed after it was built\s*\(e\.g\.\s*by an extension hook or SDK callback\)\.?/g,
						(_m, rawCounts: string) => {
							const counts = rawCounts
								.replace(/(\d+)\s+instruction files?/g, "$1 个指令文件")
								.replace(/(\d+)\s+skills?/g, "$1 个技能")
								.replace(/\s+and\s+/g, "和 ");
							return `${counts} 保留在系统提示词中：系统提示词在构建后发生变更（例如被扩展钩子或 SDK 回调修改）。`;
						},
					],
					[/\bSnapcompact: inactive \(model has no image input\)/g, "快照压缩：未启用（当前模型不支持图像输入）"],
					[/\bSnapcompact \(estimated wire savings\)/g, "快照压缩（预估传输节省）"],
					[
						/^(\s*)System prompt\s*\(([^)]+)\):\s*saves ~([\d,]+)\s*\(([\d,]+)\s+text\s*→\s*(\d+)\s+frames?\s*≈\s*([\d,]+)\)/g,
						"$1系统提示词（$2）：节省约 $3（$4 文本 → $5 帧 ≈ $6）",
					],
					[
						/^(\s*)System prompt\s*\(([^)]+)\):\s*stays text\s*\(([^)]+)\)/g,
						(_m, ind: string, scope: string, reason: string) =>
							`${ind}系统提示词（${scope}）：保持文本（${ownValue(CONTEXT_SNAPCOMPACT_REASONS, reason) ?? reason}）`,
					],
					[
						/^(\s*)Tool results:\s*saves ~([\d,]+)\s*\((\d+\/\d+)\s+imaged,\s*([\d,]+)\s+text\s*→\s*(\d+)\s+frames?\s*≈\s*([\d,]+)\)/g,
						"$1工具结果：节省约 $2（已转图 $3，$4 文本 → $5 帧 ≈ $6）",
					],
					[
						/^(\s*)Tool results:\s*none imaged\s*\((\d+)\s+in history\)/g,
						"$1工具结果：未转图（历史共 $2 条）",
					],
					[
						/^(\s*)Next request:\s*~([\d,]+)\s+tokens on the wire/g,
						"$1下次请求：实际传输约 $2 Token",
					],
					// `context-view.ts` markers, opaque sizes, placeholders
					[
						/\[Shown in ([^:\]]+):\s*([^\]]+)\]/g,
						(_m, cat: string, src: string) => `[已在${ownValue(CONTEXT_LABEL_MAP, cat) ?? cat}中展示：${src}]`,
					],
					[/\[Encrypted thinking\]/g, "[已加密思考]"],
					[/\[Content unavailable\]/g, "[内容不可用]"],
					[/\[Arguments unavailable\]/g, "[参数不可用]"],
					[/\[provider fallback:\s*([^\s\]]+)\s+to\s+([^\]]+)\]/g, "[提供商回退：$1 → $2]"],
					[/\[image\s*·\s*([^·\]]+?)\s*·\s*~([\d,]+)\s+bytes\]/g, "[图片 · $1 · 约 $2 字节]"],
					[/\[audio\s*·\s*([^·\]]+?)\s*·\s*~([\d,]+)\s+bytes\]/g, "[音频 · $1 · 约 $2 字节]"],
					[/\[video\s*·\s*([^\]]+)\]/g, "[视频 · $1]"],
					[/\b(signature|data|encrypted_content|encrypted_index)\s*·\s*([\d,]+)\s+chars\b/g, "$1 · $2 字符"],
					[/^(\s*)Schema unavailable:\s*(.+)$/g, "$1Schema 不可用：$2"],
					[/^(\s*)System Block\s+(\d+)\s*$/g, "$1系统块 $2"],
					[/^(\s*)Message\s+(\d+)\s*$/g, "$1消息 $2"],
					[/^(\s*)Thinking\s+(\d+\/\d+)\s*·\s*message\s+(\d+)/g, "$1思考 $2 · 消息 $3"],
					[
						/^(\s*)([a-zA-Z0-9_-]+)\s*·\s*message\s+(\d+)/g,
						(_m, ind: string, roleName: string, num: string) =>
							`${ind}${ownValue(CONTEXT_ROLE_MAP, roleName) ?? roleName} · 消息 ${num}`,
					],
					[/^(\s*\]\s*)N\/A\s*·\s*Interrupted/g, "$1不适用 · 已中断"],
					[/(\]\s*[\d,]+)\s+tokens?\b/g, "$1 Token"],
					[/(\·\s*[\d,]+)\s+tokens?\b/g, "$1 Token"],
					[/\bView Content\b/g, "查看内容"],
					[/(\s*…\s*)more\b/g, "$1更多"],
					// Footer key hints (`↑/↓ select/scroll · enter open · esc close`)
					[/\bselect\/scroll\b(?=\s*·|\s*│|\s*$)/g, "选择/滚动"],
					[/\bselect\b(?=\s*·|\s*│|\s*$)/g, "选择"],
					[/\bscroll\b(?=\s*·|\s*│|\s*$)/g, "滚动"],
					[/\bpage\b(?=\s*·|\s*│|\s*$)/g, "翻页"],
					[/\bopen\b(?=\s*·|\s*│|\s*$)/g, "打开"],
					[/\bclose\b(?=\s*·|\s*│|\s*$)/g, "关闭"],
					[/\bback\b(?=\s*·|\s*│|\s*$)/g, "返回"],
				];
				for (const [re, rep] of ctxRules) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep as never);
						changed = true;
					}
					re.lastIndex = 0;
				}
			}
			// 0f. Live Background Jobs HUD (`omp.hud.jobs` / `omp.hud.job*`)
			if (isJobsHud) {
				const jLead = cur.match(/^(\s*(?:[├─└│▸›]\s*)*)/)?.[1] ?? "";
				const jTrail = cur.match(/(\s*)$/)?.[1] ?? "";
				const jCore = cur.slice(jLead.length, cur.length - jTrail.length);
				// Handle `queued` after `▸`, `›`, or any single Unicode/Nerd Font `nav.expand` glyph
				const qMatch = cur.match(/^(\s*(?:[├─└│▸›]\s*|[^\x00-\x7f]\s+)?)queued(\s*)$/);
				if (qMatch) {
					changed = true;
					return `${qMatch[1]}排队中${qMatch[2]}`;
				}
				const moreMatch = jCore.match(/^\+(\d+)\s+more$/);
				if (moreMatch) {
					changed = true;
					return `${jLead}+${moreMatch[1]} 更多${jTrail}`;
				}
				// Do NOT run global chrome regexes on user command names / live stdout tails!
				return cur;
			}
			// 0g. Live Subagents HUD (`omp.hud.subagents`)
			if (isSubagentsHud) {
				const sLead = cur.match(/^(\s*)/)?.[1] ?? "";
				const sTrail = cur.match(/(\s*)$/)?.[1] ?? "";
				const sCore = cur.slice(sLead.length, cur.length - sTrail.length);
				if (sCore === "Subagents") {
					changed = true;
					return `${sLead}子智能体${sTrail}`;
				}
				const runMatch = sCore.match(/^([·•]\s*)(\d+)\s+running$/);
				if (runMatch) {
					changed = true;
					return `${sLead}${runMatch[1]}${runMatch[2]} 个运行中${sTrail}`;
				}
				const headMatch = sCore.match(/^Subagents(\s*[·•]\s*)(\d+)\s+running(?=\s|$)/);
				if (headMatch) {
					changed = true;
					return `${sLead}子智能体${headMatch[1]}${headMatch[2]} 个运行中${sCore.slice(headMatch[0].length)}${sTrail}`;
				}
				const expMatch = sCore.match(/^…\s*(\d+)\s+more\s*—\s*expand$/);
				if (expMatch) {
					changed = true;
					return `${sLead}… 还有 ${expMatch[1]} 个 — 展开${sTrail}`;
				}
				if (sCore === "… show less") {
					changed = true;
					return `${sLead}… 收起${sTrail}`;
				}
				// Live-preview tool call row (`└ grep: pattern`, `└ ✔ bash: npm test`, incl. Nerd Font `tree.hook`)
				const toolLabelZh = ownValue(BUILTIN_TOOL_LABEL_MAP, sCore);
				if (/^[│┃\s]*(?:[└╰├]|[^\x00-\x7f])/.test(plainRow) && toolLabelZh !== undefined) {
					// Avoid rewriting arbitrary text after `: ` by checking `cur` precedes `: ` or end
					if (!plainRow.includes(`: ${sCore}`)) {
						changed = true;
						return `${sLead}${toolLabelZh}${sTrail}`;
					}
				}
				const callMatch = sCore.match(/^((?:[└╰├][─\s]*|[^\x00-\x7f]\s+)(?:[✔✓✘✗⚠]\s*)?)([a-z][a-z0-9_-]*)(?=$|:|\s)/);
				const callToolZh = callMatch ? ownValue(BUILTIN_TOOL_LABEL_MAP, callMatch[2]!) : undefined;
				if (callMatch && callToolZh !== undefined) {
					changed = true;
					return `${sLead}${callMatch[1]}${callToolZh}${sCore.slice(callMatch[0].length)}${sTrail}`;
				}
				return cur;
			}
			// 0g2. Welcome card (`omp.welcome` — fixes double space after `Tip:` -> `提示：`)
			if (isWelcomeScreen) {
				if (/^(\s*)Tip:\s*$/.test(cur)) {
					changed = true;
					return cur.replace(/^(\s*)Tip:\s*$/, "$1提示：");
				}
				if (cur.includes("Tip: ")) {
					cur = cur.replaceAll("Tip: ", "提示：");
					changed = true;
				}
				const wExact: Readonly<Record<string, string>> = {
					"NEW!": "新!",
					"next launch": "下次启动生效",
					"update failed": "更新失败",
					"updating…": "正在更新…",
				};
				const wt = cur.trim();
				const wZh = ownValue(wExact, wt);
				if (wZh !== undefined) {
					changed = true;
					return cur.replace(wt, wZh);
				}
			}
			// 0g3. Todo HUD (`omp.hud.todo`: `TODO`, `done`, `… 3 more stages`)
			if (isTodoHud) {
				const tdRules: ReadonlyArray<readonly [RegExp, string]> = [
					[/\bTODO\b/g, "待办"],
					[/…\s*(\d+)\s+more stages?\b/g, "… 还有 $1 个阶段"],
					[/(☑\s*)done\b/g, "$1已完成"],
				];
				for (const [re, rep] of tdRules) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep);
						changed = true;
					}
					re.lastIndex = 0;
				}
				if (cur.trim() === "done") {
					changed = true;
					return cur.replace("done", "已完成");
				}
				return cur;
			}
			// 0g4. Progress / background compaction HUD (`omp.hud.progress`, `omp.hud.compaction`)
			if (isProgressHud) {
				if (/^\s*Compacting context in the background/.test(cur)) {
					const tc = translateWorkingMessage(cur.trim());
					if (tc !== cur.trim()) {
						changed = true;
						return cur.replace(cur.trim(), tc);
					}
				}
				if (/^(\s*)ready(\s*)$/.test(cur)) {
					changed = true;
					return cur.replace("ready", "就绪");
				}
				if (/^(\s*)downloading…(\s*)$/.test(cur)) {
					changed = true;
					return cur.replace("downloading…", "下载中…");
				}
				if (/\bfailed:\s*/.test(cur)) {
					cur = cur.replace(/\bfailed:\s*/g, "失败：");
					changed = true;
				}
				return cur;
			}
			// 0g5. Queue bar (`omp.queue`: handles ASCII `alt+up` and custom bindings for `└ <key> to edit`)
			if (isQueueScreen) {
				const qe = cur.match(/^(\s*└\s+)(.+?)(\s+)to edit(\s*)$/);
				if (qe) {
					changed = true;
					return `${qe[1]}${qe[2]}${qe[3]}编辑${qe[4]}`;
				}
				if (/\bAfter yield\b/.test(cur)) {
					cur = cur.replace(/\bAfter yield\b/g, "本轮完成后发送");
					changed = true;
				}
				if (/\bSteering\b/.test(cur)) {
					cur = cur.replace(/\bSteering\b/g, "立刻引导");
					changed = true;
				}
			}
			// 0g5b. Compaction / handoff / branch horizontal divider lines
			if (isCompactionDivider) {
				const compRules: ReadonlyArray<readonly [RegExp, string]> = [
					[/\bCompacted\s+from\s+([\d,.kKmM]+)\s+to\s+([\d,.kKmM]+)\s+tokens?\b/gi, "已压缩：$1 → $2 Token"],
					[/\bcontext was compacted\b/gi, "上下文已压缩"],
					[/\bContext compacted\b/gi, "上下文已压缩"],
					[/\bCompaction summary in progress\b/gi, "正在生成压缩摘要"],
					[/\bCompaction summary ready\b/gi, "压缩摘要已就绪"],
					[/\bCompaction summary\b/gi, "压缩摘要"],
					[/\bBranch summary\b/gi, "分支摘要"],
					[/\bremote[\s-]?compacted\b/gi, "远程压缩"],
					[/\bsnap[\s-]?compacted\b/gi, "快照压缩"],
					[/\bsoft[\s-]?compacted\b/gi, "软压缩"],
					[/\bauto[\s-]?compacted\b/gi, "自动压缩"],
					[/\bhanded[\s-]?off\b/gi, "已交接"],
					[/\bsmol[\s-]?scanned\b/gi, "小模型压缩"],
					[/\bCompacted once\b/gi, "已压缩 1 次"],
					[/\bCompacted\s+(\d+)\s+times\b/gi, "已压缩 $1 次"],
					[/\bcompacted\b/gi, "已压缩"],
					[/\bshaken\b/gi, "已精简"],
					[/\bHandoff\b/g, "交接"],
					[/\bto expand\b/gi, "展开"],
					[/\bto collapse\b/gi, "收起"],
				];
				for (const [re, rep] of compRules) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep);
						changed = true;
					}
					re.lastIndex = 0;
				}
			}
			// 0g6. Status line (`omp.status.*`): translate standalone status tokens safely
			if (isStatusScreen) {
				const stMap: Readonly<Record<string, string>> = {
					ready: "就绪", expired: "已过期", off: "关", auto: "自动", new: "新会话",
					"no-model": "无模型", REC: "录制中", INSERT: "插入", NORMAL: "普通",
					VISUAL: "可视", "V-LINE": "行可视", REPLACE: "替换",
					"Loop running": "循环运行中", "Loop paused": "循环已暂停",
				};
				const sTrim = cur.trim();
				const stZh = ownValue(stMap, sTrim);
				if (stZh !== undefined) {
					changed = true;
					return cur.replace(sTrim, stZh);
				}
				const stRules: ReadonlyArray<readonly [RegExp, string]> = [
					[/\b(\d+(?:\.\d+)?)%\s+used\b/g, "已用 $1%"],
					[/\blimited\s+(\d+\/\d+)/g, "受限 $1"],
					[/\bexp\s+(\d+[dhm](?: \d+[hm])?)\b/g, "$1 后过期"],
					[/\b(\d+)\s+ahead\b/g, "领先 $1"],
					[/\bGoal\s+(\S+(?:\/\S+)?)\b/g, "目标 $1"],
					[/\bLIVE\s+(\d+)\b/g, "直播 $1"],
					[/\bcollab\s+guest:(\d+)\b/g, "协作(访客)：$1"],
					[/\bcollab:(\d+)\b/g, "协作：$1"],
				];
				for (const [re, rep] of stRules) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep);
						changed = true;
					}
					re.lastIndex = 0;
				}
			}
			// 0g7. Tray / Tangent / Fleet / Agent / Job cards
			if (isTrayOrFleet) {
				const tfMap: Readonly<Record<string, string>> = {
					finished: "已完成", failed: "失败", stopped: "已停止", running: "运行中",
					queued: "排队中", Writing: "撰写中", "Writing…": "撰写中…", "Thinking…": "思考中…",
					Log: "日志", Fold: "折叠", "Re-run": "重新运行", "Stop it": "停止", "Back to Main": "返回主会话",
				};
				const tt = cur.trim();
				const tfZh = ownValue(tfMap, tt);
				if (tfZh !== undefined) {
					changed = true;
					return cur.replace(tt, tfZh);
				}
				if (/\b(\d+)\s+tools?\b/.test(cur)) {
					cur = cur.replace(/\b(\d+)\s+tools?\b/g, "$1 次工具调用");
					changed = true;
				}
				if (/\bexit\s+(\d+)\b/.test(cur)) {
					cur = cur.replace(/\bexit\s+(\d+)\b/g, "退出码 $1");
					changed = true;
				}
			}
			// 0g8. Surgical early-return guards for apps containing user diffs / raw logs / stdout / shell / SSE frames
			if (isGitApp) {
				// Never touch diff code lines (`+`, `-`, `@@`) or arbitrary left-pane source text.
				const trimmedPlain = plainRow.trimStart();
				const isDiffBody = /^[+-](?!○-)|^@@\s/.test(trimmedPlain);
				if (isDiffBody) return cur;
				if (cur.trim() === "-○- Generating commit message") { changed = true; return cur.replace("-○- Generating commit message", "-○- 正在生成提交信息"); }
				if (cur.trim() === "-○- Commit staged changes") { changed = true; return cur.replace("-○- Commit staged changes", "-○- 提交已暂存更改"); }
				if (cur.trim() === "-○- Stage all & commit") { changed = true; return cur.replace("-○- Stage all & commit", "-○- 全部暂存并提交"); }
				const isSidebarOrHeader =
					/^(?:[▸▾]\s+)?(?:Unstaged|Staged) Files(?:\s+\(\d+\))?$/.test(cur.trim()) ||
					/^☐ Amend previous commit$/.test(cur.trim()) ||
					/^Working tree clean — showing committed \S+/.test(cur.trim()) ||
					/^detached$/.test(cur.trim());
				if (isSidebarOrHeader) {
					const gRules: ReadonlyArray<readonly [RegExp, string]> = [
						[/^([▸▾]\s+)Unstaged Files \((\d+)\)$/, "$1未暂存文件 ($2)"],
						[/^([▸▾]\s+)Staged Files \((\d+)\)$/, "$1已暂存文件 ($2)"],
						[/\bWorking tree clean — showing committed (\S+)/g, "工作区干净 — 正在显示提交 $1"],
						[/\bUnstaged Files\b/g, "未暂存文件"],
						[/\bStaged Files\b/g, "已暂存文件"],
						[/\bdetached\b(?=\s|$)/g, "分离头指针"],
						[/☐ Amend previous commit/g, "☐ 修订上次提交"],
					];
					for (const [re, rep] of gRules) {
						if (re.test(cur)) { cur = cur.replace(re, rep); changed = true; }
						re.lastIndex = 0;
					}
					return cur;
				}
				if (cur.includes("esc close") && !plainRow.includes("│")) {
					const seg = translateFooterSegments(cur);
					if (seg.changed) { changed = true; cur = seg.out; }
					if (cur.includes("esc close")) { cur = cur.replaceAll("esc close", "esc 关闭"); changed = true; }
				}
				return cur;
			}
			if (isLogsApp) {
				const innerPlain = plainRow.replace(/^[│\s]+/, "").replace(/[│\s]+$/, "");
				// Only match fixed log-viewer chrome headers/status/footers — never mutate raw JSON log payloads!
				const isLogBanner = /^### (?:WARNING - Logs above are older than current session!|MOVE UP TO LOAD MORE\.\.\.)/.test(innerPlain);
				const isLogSummary = /^showing\s+\d+\/\d+\s+selected\s+\d+\s+expanded\s+\d+/.test(innerPlain);
				const isLogFilter = /^filter\s.*?\bpid (?:on|off)\b/.test(innerPlain);
				const isLogFooter = /\b(?:esc|escape|⎋)\s+close\b/.test(innerPlain) && /\bcopy\b/.test(innerPlain);
				const isLogHint = /\bloads older when highlighted\b/.test(innerPlain);
				if (isLogBanner || isLogSummary || isLogFilter || isLogFooter || isLogHint) {
					if (isLogFooter) {
						const seg = translateFooterSegments(cur);
						if (seg.changed) { changed = true; cur = seg.out; }
					}
					const lRules: ReadonlyArray<readonly [RegExp, string]> = [
						[/### WARNING - Logs above are older than current session!/g, "### 警告 - 上方日志早于当前会话！"],
						[/### MOVE UP TO LOAD MORE\.\.\./g, "### 上移以加载更多…"],
						[/\bpid on\b/g, "PID 过滤：开"],
						[/\bpid off\b/g, "PID 过滤：关"],
						[/\bhistory limit reached\b/g, "已达历史上限"],
						[/\bloading older…/g, "正在加载更早日志…"],
						[/\bloads older when highlighted; printable keys update filter\b/g, "高亮时加载更早日志；可打印字符更新筛选"],
						[/\btype to filter\b/g, "输入以筛选"],
						[/\bshowing\b/g, "显示"],
						[/\bselected\b/g, "已选"],
						[/\bexpanded\b/g, "已展开"],
						[/\bfilter\b/g, "筛选"],
						[/\b(\d+)\/(\d+)\s+entries\b/g, "$1/$2 条记录"],
					];
					for (const [re, rep] of lRules) {
						if (re.test(cur)) { cur = cur.replace(re, rep); changed = true; }
						re.lastIndex = 0;
					}
				}
				return cur;
			}
			if (isPsApp) {
				const innerPlain = plainRow.replace(/^[│\s]+/, "").replace(/[│\s]+$/, "");
				// Only match known ps-top header/info/footer chrome — never mutate `command:` args or raw logs!
				const isPsChrome =
					/^daemon (?:not running|pid \d+)/.test(innerPlain) ||
					/^\d+ units? in \d+ scopes?/.test(innerPlain) ||
					/^unit info$/.test(innerPlain) ||
					/^no units$/.test(innerPlain) ||
					/^(?:loading|updating)…$/.test(innerPlain) ||
					/\bview refreshes live\b|\bback · q back\b/.test(innerPlain) ||
					/^updated .+ ago$/.test(innerPlain);
				if (isPsChrome) {
					const seg = translateFooterSegments(cur);
					if (seg.changed) { changed = true; cur = seg.out; }
					const pRules: ReadonlyArray<readonly [RegExp, string]> = [
						[/\bdaemon not running — showing stored units\b/g, "守护进程未运行 — 显示已存储单元"],
						[/\bdaemon pid (\d+)\b/g, "守护进程 PID $1"],
						[/\bview refreshes live\b/g, "视图实时刷新"],
						[/\bupdated (.+) ago\b/g, "更新于 $1 前"],
						[/\bunit info\b/g, "单元信息"],
						[/\bupdating…/g, "正在更新…"],
						[/\bloading…/g, "加载中…"],
						[/\bno units\b/g, "无单元"],
						[/\(all\)/g, "（全部）"],
					];
					for (const [re, rep] of pRules) {
						if (re.test(cur)) { cur = cur.replace(re, rep); changed = true; }
						re.lastIndex = 0;
					}
				}
				return cur;
			}
			if (isShellApp) {
				if (/Raw ↔ Pseudo|Selected details| · /.test(plainRow)) {
					const seg = translateFooterSegments(cur);
					if (seg.changed) { changed = true; cur = seg.out; }
					cur = cur.replace(/v\s+Raw ↔ Pseudo\s+·\s+Pseudo/g, "v  原始 ↔ 伪代码  ·  伪代码")
						.replace(/Selected details (\d+)–(\d+)\/(\d+) · \[\/\] scroll/g, "所选详情 $1–$2/$3 · [/] 滚动");
					if (cur !== text) changed = true;
				}
				return cur;
			}
			if (isRawSseApp) {
				const innerPlain = plainRow.replace(/^[│\s]+/, "").trimStart();
				// Never mutate raw SSE payloads (`data:`, `event:`, `id:`, `retry:`, `: comment`)!
				if (/^(?:data:|event:|id:|retry:|:)/.test(innerPlain)) return cur;
				const rExact: Readonly<Record<string, string>> = {
					"Raw Provider Stream": "提供商原始数据流",
					"Raw provider stream": "提供商原始数据流",
					"waiting for first frame": "等待首帧",
					"follow on": "跟随：开",
					"follow off": "跟随：关",
					"No raw SSE frames captured yet.": "尚未捕获任何原始 SSE 帧。",
					"Copy raw": "复制原始流",
					"esc close · ctrl+c copy raw · end follow tail · wheel scroll · click summary toggles follow": "esc 关闭 · ctrl+c 复制原始流 · end 跟随末尾 · 滚轮 滚动 · 点击摘要切换跟随",
					"Copied raw SSE stream": "已复制原始 SSE 流",
				};
				const rt = cur.trim();
				const rZh = ownValue(rExact, rt);
				if (rZh !== undefined) { changed = true; return cur.replace(rt, rZh); }
				if (/^events\s+\d+\s+records\s+\d+/.test(innerPlain)) {
					const next = cur
						.replace(/\bevents(\s+\d+)/g, "事件$1")
						.replace(/\brecords(\s+\d+)/g, "记录$1")
						.replace(/\blast(\s+)/g, "最近$1");
					if (next !== cur) { cur = next; changed = true; }
				} else if (/\b(?:esc|escape|⎋)\s+close\b/.test(innerPlain) && /\bcopy raw\b/.test(innerPlain)) {
					const next = cur
						.replace(/\b(esc|escape|⎋)\s+close\b/gi, "$1 关闭")
						.replace(/\b(ctrl\+c|⌃C)\s+copy raw\b/gi, "$1 复制原始流")
						.replace(/\bend\s+follow tail\b/gi, "end 跟随末尾")
						.replace(/\bwheel\s+scroll\b/gi, "滚轮 滚动")
						.replace(/\bclick summary toggles follow\b/gi, "点击摘要切换跟随");
					if (next !== cur) { cur = next; changed = true; }
				} else if (rt === "events" || rt === "records" || rt === "last") {
					const lbl = rt === "events" ? "事件" : rt === "records" ? "记录" : "最近";
					cur = cur.replace(rt, lbl);
					changed = true;
				}
				return cur;
			}
			// 0g9. Plan Review / Extensions standalone words
			if (isPlanReviewScreen || isExtensionsScreen) {
				const peMap: Readonly<Record<string, string>> = {
					"Plan Review": "计划审查", "Plan preamble": "计划前言", annotate: "批注",
					undo: "撤销", choose: "选择", newline: "换行", connected: "已连接",
					connecting: "连接中", disconnected: "未连接", shadowed: "已被覆盖",
					inactive: "未启用", unavailable: "不可用",
				};
				const pet = cur.trim();
				const peZh = ownValue(peMap, pet);
				if (peZh !== undefined) { changed = true; return cur.replace(pet, peZh); }
			}
			// 0h. `/jobs` sheet (`omp.jobs.sheet` / `omp.jobs.*`)
			if (isJobsSheet) {
				const statusMap: Readonly<Record<string, string>> = {
					running: "运行中",
					completed: "已完成",
					failed: "失败",
					cancelled: "已取消",
					queued: "排队中",
					pending: "等待中",
					Running: "运行中",
					Done: "已完成",
					Failed: "失败",
					Cancelled: "已取消",
				};
				const typeMap: Readonly<Record<string, string>> = {
					bash: "命令",
					eval: "执行代码",
					task: "子智能体",
					service: "服务",
				};
				const jsRules: ReadonlyArray<readonly [RegExp, string | ((...args: string[]) => string)]> = [
					[/^(\s*)Background jobs(\s*[·•]\s*)(\d+)\s+running/g, "$1后台任务$2$3 个运行中"],
					[/^(\s*)No background jobs(\s*)$/g, "$1暂无后台任务$2"],
					[/^(\s*)…\s*(\d+)\s+more command lines(\s*)$/g, "$1… 还有 $2 行命令$3"],
					[
						/^([>\s]*[├─└│\s]*)(running|completed|failed|cancelled|queued|pending)(\s{2,})(bash|task|eval|service)(\s+\S+\s{2,})/g,
						(_m, pre: string, st: string, gap: string, tp: string, tail: string) =>
							`${pre}${ownValue(statusMap, st) ?? st}${gap}${ownValue(typeMap, tp) ?? tp}${tail}`,
					],
					[/\bexit\s+(\d+)\b/g, "退出码 $1"],
				];
				for (const [re, rep] of jsRules) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep as never);
						changed = true;
					}
					re.lastIndex = 0;
				}
			}
			// 0i. Async background job result / notify cards (`omp.status-block` / `omp.notice.async`)
			if (isAsyncNotice) {
				const aRules: ReadonlyArray<readonly [RegExp, string]> = [
					[/\bBackground job completed\b/g, "后台任务已完成"],
					[/\bBackground job failed\b/g, "后台任务失败"],
					[/\bBackground job cancelled\b/g, "后台任务已取消"],
					[/\bBackground job output\b/g, "后台任务输出"],
					[/\bSupervised process output\b/g, "托管进程输出"],
					[/\bSupervised process completed\b/g, "托管进程已完成"],
					[/\bSupervised process failed\b/g, "托管进程失败"],
					[/\bMinimized:\s*/g, "已最小化："],
					[/\bTangent dispatched\b/g, "已派发支线任务"],
					[/\bTangent failed\b/g, "支线任务失败"],
					[/\bTangent finished\b/g, "支线任务已完成"],
					[/\bexit\s+(\d+)\b/g, "退出码 $1"],
				];
				for (const [re, rep] of aRules) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep);
						changed = true;
					}
					re.lastIndex = 0;
				}
			}
			// 0j. Collab QR fallback (`omp.collab.qrcode`)
			if (isCollabQr) {
				if (cur.trim() === "Join") {
					changed = true;
					return cur.replace("Join", "加入");
				}
				const qrRules: ReadonlyArray<readonly [RegExp, string]> = [
					[/QR code hidden:\s*terminal width\s+(\d+);\s*need\s+(\d+)\.?/g, "二维码已隐藏：终端宽度 $1，需要 $2。"],
					[/QR code hidden:\s*viewport height\s+(\d+);\s*need\s+(\d+)\.?/g, "二维码已隐藏：视口高度 $1，需要 $2。"],
				];
				for (const [re, rep] of qrRules) {
					if (re.test(cur)) {
						cur = cur.replace(re, rep);
						changed = true;
					}
					re.lastIndex = 0;
				}
				return cur;
			}
			// 1. Exact whole-run dictionary lookup (handles hardcoded English labels/sentences inside chrome painters!)
			// Strictly skip bare lowercase identifiers, `/commands`, `@mentions`, and `--flags` so command names are NEVER altered.
			const leadWs = cur.match(/^([│├┤─\s]*)/)?.[1] ?? "";
			const trailWs = cur.match(/([\s│├┤─]*)$/)?.[1] ?? "";
			const core = cur.slice(leadWs.length, cur.length - trailWs.length);
			const isCommandLike = /^[/@#-]|^[a-z][a-z0-9:_-]*$/.test(core);
			if (core === "No" && role?.startsWith("omp.overlay.sessions")) {
				changed = true;
				return leadWs + "否" + trailWs;
			}
			if (core.length >= 3 && !isCommandLike && /[a-zA-Z]{2,}/.test(core)) {
				const exactHit = exactMap.get(core);
				if (exactHit !== undefined && exactHit !== core) {
					changed = true;
					return leadWs + exactHit + trailWs;
				}
			}

			// 2. Run regex rules first (so dynamic phrases like `12 models in catalog:` reorder naturally)
			for (const [re, rep] of CHROME_REGEX_REPLACEMENTS) {
				if (re.test(cur)) {
					cur =
						typeof rep === "function"
							? cur.replace(re, rep as (...args: string[]) => string)
							: cur.replace(re, rep);
					changed = true;
				}
				re.lastIndex = 0;
			}
			for (const [en, zh] of CHROME_REPLACEMENTS) {
				if (cur.includes(en)) {
					cur = cur.replaceAll(en, zh);
					changed = true;
				}
			}
			// 3. Safe per-segment translation for ` · `-delimited footer guides
			const segRes = translateFooterSegments(cur);
			if (segRes.changed) {
				cur = segRes.out;
				changed = true;
			}
			// 4. Safe standalone sidebar token replacement (e.g. `Recent`, `Roles` in split-pane hubs)
			if (/^\s*(Recent|Roles)(\s+\d+)?\s*$/.test(cur)) {
				cur = cur.replace(/\bRecent\b/, "最近使用").replace(/\bRoles\b/, "角色");
				changed = true;
			}
			return cur;
		},
	);

	if (!changed) return row;

	// For `/context` legend rows, ANSI resets right after the label before padding spaces,
	// so re-align the gap immediately before the right-hand token/share column.
	let aligned = out;
	if (isContextScreen) {
		const origW = hostWidth.visibleWidth(workRow);
		const outW = hostWidth.visibleWidth(out);
		const delta = origW - outW;
		if (delta !== 0 && /(?:\d[\d,]*|—)\s+(?:<?\d+(?:\.\d+)?%)?\s*[│┃║]?\s*$/.test(plainRow)) {
			const gapRe = new RegExp(`(\\s{2,})((?:${ANSI_SEQ_SOURCE})*\\s*(?:[\\d,]+|—)(?:${ANSI_SEQ_SOURCE})*\\s+(?:<?\\d+(?:\\.\\d+)?%)?\\s*[│┃║]?\\s*)$`);
			if (delta > 0) {
				aligned = out.replace(gapRe, `$1${hostWidth.spaces(delta)}$2`);
			} else {
				aligned = out.replace(gapRe, (_m, gap: string, tail: string) => {
					const keep = Math.max(1, gap.length + delta);
					return `${" ".repeat(keep)}${tail}`;
				});
			}
		}
	}

	if (isCompactionDividerLine && !BORDER_CHARS_RE.test(plainRow)) {
		const origW = hostWidth.visibleWidth(workRow);
		const outW = hostWidth.visibleWidth(aligned);
		let delta = origW - outW;
		const trailRuleRe = new RegExp(`(─+)((?:${ANSI_SEQ_SOURCE})*\\s*)$`);
		const leadRuleRe = new RegExp(`^(\\s*(?:${ANSI_SEQ_SOURCE})*)(─+)`);
		if (delta > 0) {
			aligned = aligned.replace(trailRuleRe, `$1${"─".repeat(delta)}$2`);
		} else if (delta < 0) {
			aligned = aligned.replace(trailRuleRe, (_m, dashes: string, tail: string) => {
				const shrink = Math.min(-delta, Math.max(0, dashes.length - 1));
				delta += shrink;
				return `${"─".repeat(dashes.length - shrink)}${tail}`;
			});
			if (delta < 0) {
				aligned = aligned.replace(leadRuleRe, (_m, lead: string, dashes: string) => {
					const shrink = Math.min(-delta, Math.max(0, dashes.length - 1));
					delta += shrink;
					return `${lead}${"─".repeat(dashes.length - shrink)}`;
				});
			}
			if (delta < 0 && hostWidth.visibleWidth(aligned) > origW) {
				aligned = truncateDisplayText(aligned, origW);
			}
		}
	}

	// Re-align every box cell and pin any right-edge scrollbar back to its EXACT original column.
	return realignRowBorders(row, aligned + scrollTail, targetWidth);
}

const ANSI_TOKEN_RE = new RegExp(`(${ANSI_SEQ_SOURCE}+)|([^\\x1b]+)`, "g");
const BORDER_CHARS_RE = /[│┃║┬┴┼╮╯┤┘┐┓┛┫┳┻╋╗╝╣╦╩╬╢╟╡╞]/;
const RULE_RIGHT_BORDER_RE = /[╮╯┘┤┬┴┼┓┛┫┳┻╋╗╝╣╦╩╬]/;

/** Split a row into alternating `[contentSegment, borderChar, contentSegment, ...]` preserving ANSI codes. */
function splitByBorderChars(s: string): { parts: string[]; borders: string[] } {
	const parts: string[] = [];
	const borders: string[] = [];
	let cur = "";
	ANSI_TOKEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = ANSI_TOKEN_RE.exec(s)) !== null) {
		if (m[1] !== undefined) {
			cur += m[1];
		} else if (m[2] !== undefined) {
			const txt = m[2];
			for (let i = 0; i < txt.length; i++) {
				const ch = txt[i]!;
				if (BORDER_CHARS_RE.test(ch)) {
					parts.push(cur);
					borders.push(ch);
					cur = "";
				} else {
					cur += ch;
				}
			}
		}
	}
	parts.push(cur);
	return { parts, borders };
}

/**
 * Trim up to `toTrim` trailing space characters from a cell, stepping safely PAST trailing ANSI SGR codes
 * so `\x1b[2mfoo   \x1b[0m` trims the spaces INSIDE the reset cleanly!
 */
function trimTrailingSpacesAnsi(segment: string, toTrim: number): { out: string; remaining: number } {
	if (toTrim <= 0) return { out: segment, remaining: 0 };
	// Tokenize into ANSI vs plain runs and trim from the end
	const tokens: Array<{ ansi: boolean; text: string }> = [];
	ANSI_TOKEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = ANSI_TOKEN_RE.exec(segment)) !== null) {
		if (m[1] !== undefined) tokens.push({ ansi: true, text: m[1] });
		else if (m[2] !== undefined) tokens.push({ ansi: false, text: m[2] });
	}
	let rem = toTrim;
	for (let i = tokens.length - 1; i >= 0 && rem > 0; i--) {
		const tok = tokens[i]!;
		if (tok.ansi) continue;
		let end = tok.text.length;
		while (rem > 0 && end > 0 && tok.text[end - 1] === " ") {
			end--;
			rem--;
		}
		tok.text = tok.text.slice(0, end);
		// Stop once we hit a non-space character — never eat inner gaps or leading padding!
		if (end > 0) break;
	}
	return { out: tokens.map(t => t.text).join(""), remaining: rem };
}

/**
 * Append `padCount` filler chars (` ` or `─`) RIGHT BEFORE any trailing ANSI SGR codes
 * (or at the very end) so borders stay aligned without breaking surrounding color resets.
 */
function appendFillerAnsi(segment: string, filler: string): string {
	if (!filler) return segment;
	const trailAnsi = segment.match(new RegExp(`((?:${ANSI_CSI_SOURCE})+)$`))?.[1] ?? "";
	if (trailAnsi) {
		return segment.slice(0, segment.length - trailAnsi.length) + filler + trailAnsi;
	}
	return segment + filler;
}

let displayGraphemes: Intl.Segmenter | undefined;

/** 普通文本复用宿主截断器；链接或缺少宿主能力时保留完整字素及原有关闭序列。 */
function truncateDisplayText(text: string, width: number): string {
	const safeWidth = Math.max(0, width);
	if (hostWidth.visibleWidth(text) <= safeWidth) return text;
	if (hostWidth.truncate && !text.includes("\x1b]8;")) return hostWidth.truncate(text, safeWidth, "…");
	const ellipsisWidth = hostWidth.visibleWidth("…");
	const ellipsis = ellipsisWidth <= safeWidth ? "…" : "";
	const limit = safeWidth - (ellipsis ? ellipsisWidth : 0);
	let out = "";
	let used = 0;
	let clipped = false;
	const tokenRe = new RegExp(`(${ANSI_SEQ_SOURCE})|([^\\x1b]+)`, "g");
	for (const match of text.matchAll(tokenRe)) {
		if (match[1] !== undefined) {
			if (!clipped || CLOSING_ANSI_RE.test(match[1])) out += match[1];
		} else if (!clipped && match[2]) {
			for (const { segment } of (displayGraphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" })).segment(match[2])) {
				const cells = hostWidth.visibleWidth(segment);
				if (used + cells > limit) {
					out += ellipsis;
					clipped = true;
					break;
				}
				out += segment;
				used += cells;
			}
		}
	}
	return out;
}

function fitSegmentWidth(origSeg: string, nextSeg: string, targetW: number, exact: boolean): string {
	const nW = hostWidth.visibleWidth(nextSeg);
	const diff = targetW - nW;
	if (diff === 0) return nextSeg;
	if (diff > 0) {
		return exact ? appendFillerAnsi(nextSeg, hostWidth.spaces(diff)) : nextSeg;
	}
	const trimmed = trimTrailingSpacesAnsi(nextSeg, -diff);
	let fixed = trimmed.out;
	if (trimmed.remaining > 0) {
		fixed = truncateDisplayText(fixed, targetW);
		if (exact) {
			const padding = targetW - hostWidth.visibleWidth(fixed);
			if (padding > 0) fixed = appendFillerAnsi(fixed, hostWidth.spaces(padding));
		}
	}
	return fixed;
}

/**
 * Force every border character and trailing right-edge scrollbar in `nextRow` back to the EXACT
 * visible column it occupied in `origRow`. Works for boxes, split-panes, scrollbars, and divider lines.
 */
function realignRowBorders(origRow: string, nextRow: string, targetWidth?: number): string {
	const origPeeled = stripTrailingScrollbar(origRow);
	const nextPeeled = stripTrailingScrollbar(nextRow);
	const hasScrollbar = origPeeled.tail.length > 0;
	const origBody = hasScrollbar ? origPeeled.body : origRow;
	const nextBody = hasScrollbar ? (nextPeeled.tail ? nextPeeled.body : nextRow) : nextRow;
	const tail = hasScrollbar ? origPeeled.tail : "";
	const tailW = tail ? hostWidth.visibleWidth(tail) : 0;
	const origBodyW = hostWidth.visibleWidth(origBody);
	const bodyTarget = targetWidth !== undefined ? Math.max(0, targetWidth - tailW) : undefined;
	const preserveBodyWidth = hasScrollbar || (bodyTarget !== undefined && origBodyW === bodyTarget);

	const origSplit = splitByBorderChars(origBody);
	const nextSplit = splitByBorderChars(nextBody);

	// 无边框行（含带右侧滚动条的行）
	if (origSplit.borders.length === 0) {
		if (preserveBodyWidth) {
			return fitSegmentWidth(origBody, nextBody, origBodyW, true) + tail;
		}
		if (bodyTarget !== undefined && hostWidth.visibleWidth(nextBody) > bodyTarget) {
			return truncateDisplayText(nextBody, bodyTarget) + tail;
		}
		return nextBody + tail;
	}

	// Only do per-cell realignment when border topology matches identically
	const topologyMatches =
		origSplit.borders.length === nextSplit.borders.length &&
		origSplit.borders.every((ch, idx) => ch === nextSplit.borders[idx]);
	if (!topologyMatches) {
		if (preserveBodyWidth) return fitSegmentWidth(origBody, nextBody, origBodyW, true) + tail;
		if (bodyTarget !== undefined && hostWidth.visibleWidth(nextBody) > bodyTarget) {
			return truncateDisplayText(nextBody, bodyTarget) + tail;
		}
		return nextBody + tail;
	}

	let rebuilt = "";
	for (let i = 0; i < origSplit.borders.length; i++) {
		const oSeg = origSplit.parts[i]!;
		const nSeg = nextSplit.parts[i]!;
		const borderCh = nextSplit.borders[i]!;

		const oW = hostWidth.visibleWidth(oSeg);
		const nW = hostWidth.visibleWidth(nSeg);
		const diff = oW - nW;

		if (diff === 0) {
			rebuilt += nSeg + borderCh;
			continue;
		}

		// Detect horizontal rule fill cell (top/bottom/divider borders with `─` / `━` / `═`)
		const ruleChar = oSeg.includes("─") && nSeg.includes("─") ? "─" : oSeg.includes("━") && nSeg.includes("━") ? "━" : oSeg.includes("═") && nSeg.includes("═") ? "═" : undefined;
		const isRuleCell = RULE_RIGHT_BORDER_RE.test(borderCh) && ruleChar !== undefined;

		if (isRuleCell) {
			const lastDash = nSeg.lastIndexOf(ruleChar);
			if (diff > 0) {
				rebuilt += nSeg.slice(0, lastDash) + ruleChar.repeat(diff) + nSeg.slice(lastDash) + borderCh;
			} else {
				const avail = countTrailingCharBefore(nSeg, lastDash + 1, ruleChar);
				const shrink = Math.min(-diff, Math.max(0, avail - 1));
				let fixed = shrink > 0 ? nSeg.slice(0, lastDash + 1 - shrink) + nSeg.slice(lastDash + 1) : nSeg;
				if (hostWidth.visibleWidth(fixed) > oW) fixed = truncateDisplayText(fixed, oW);
				const padAfter = oW - hostWidth.visibleWidth(fixed);
				if (padAfter > 0) {
					fixed = appendFillerAnsi(fixed, ruleChar.repeat(padAfter));
				}
				rebuilt += fixed + borderCh;
			}
			continue;
		}

		rebuilt += fitSegmentWidth(oSeg, nSeg, oW, true) + borderCh;
	}

	// Trailing segment after the last border (also align when scrollbar or targetWidth requires it!)
	const lastIdx = origSplit.parts.length - 1;
	const oLast = origSplit.parts[lastIdx] ?? "";
	const nLast = nextSplit.parts[lastIdx] ?? "";
	const oLastW = hostWidth.visibleWidth(oLast);
	if (preserveBodyWidth) {
		rebuilt += fitSegmentWidth(oLast, nLast, oLastW, true);
	} else if (bodyTarget !== undefined && hostWidth.visibleWidth(rebuilt + nLast) > bodyTarget) {
		const remain = Math.max(0, bodyTarget - hostWidth.visibleWidth(rebuilt));
		rebuilt += truncateDisplayText(nLast, remain);
	} else {
		rebuilt += nLast;
	}
	return rebuilt + tail;
}

function countTrailingCharBefore(s: string, end: number, ch: string): number {
	let count = 0;
	let i = end - 1;
	while (i >= 0 && s[i] === ch) {
		count++;
		i--;
	}
	return count;
}

// ---------------------------------------------------------------------------
// Working / Retry / Error Banner / Surgical Tool-Chrome Localization
// ---------------------------------------------------------------------------

/** Common LLM/API/network error explanation patterns (preserves codes, model names, URLs, and retry-after values). */
const ERROR_EXPLANATION_RULES: ReadonlyArray<readonly [RegExp, string]> = [
	[/\b(?:(?:HTTP(?:\/\d(?:\.\d)?)?\s+(?:(?:error|status)\s+)?|(?:api\s+error|request\s+failed|upstream\s+error|error\s+code|status(?:\s+code)?|(?<!\/\/\s)code)\s*[:=]?\s*)429\b|Too [Mm]any [Rr]equests|Rate limit(?: exceeded| reached)?)\b/i, "触发速率限制（请求过于频繁，429）"],
	[/\b(?:(?:HTTP(?:\/\d(?:\.\d)?)?\s+(?:(?:error|status)\s+)?|(?:api\s+error|request\s+failed|upstream\s+error|error\s+code|status(?:\s+code)?|(?<!\/\/\s)code)\s*[:=]?\s*)529\b|overloaded(?:_error)?|at capacity|capacity exceeded)\b/i, "模型服务当前过载或容量已满"],
	[/\b(?:(?:HTTP(?:\/\d(?:\.\d)?)?\s+(?:(?:error|status)\s+)?|(?:api\s+error|request\s+failed|upstream\s+error|error\s+code|status(?:\s+code)?|(?<!\/\/\s)code)\s*[:=]?\s*)503\b|Service [Uu]navailable)\b/i, "服务暂时不可用（503）"],
	[/\b(?:(?:HTTP(?:\/\d(?:\.\d)?)?\s+(?:(?:error|status)\s+)?|(?:api\s+error|request\s+failed|upstream\s+error|error\s+code|status(?:\s+code)?|(?<!\/\/\s)code)\s*[:=]?\s*)502\b|Bad [Gg]ateway)\b/i, "网关错误（502）"],
	[/\b(?:(?:HTTP(?:\/\d(?:\.\d)?)?\s+(?:(?:error|status)\s+)?|(?:api\s+error|request\s+failed|upstream\s+error|error\s+code|status(?:\s+code)?|(?<!\/\/\s)code)\s*[:=]?\s*)500\b|Internal [Ss]erver [Ee]rror)\b/i, "服务端内部错误（500）"],
	[/\b(?:context[_\s-]*(?:length|window)[_\s-]*exceeded|maximum context length|prompt is too long|exceeds the context window|too many tokens)\b/i, "超出上下文窗口上限"],
	[/\b(?:invalid[_\s-]*api[_\s-]*key|incorrect api key|authentication failed)\b/i, "API 密钥无效或鉴权失败"],
	[/\b(?:(?:HTTP(?:\/\d(?:\.\d)?)?\s+(?:(?:error|status)\s+)?|(?:api\s+error|request\s+failed|upstream\s+error|error\s+code|status(?:\s+code)?|(?<!\/\/\s)code)\s*[:=]?\s*)401\b|Unauthorized)\b/i, "鉴权失败 / 未授权（401）"],
	[/\b(?:(?:HTTP(?:\/\d(?:\.\d)?)?\s+(?:(?:error|status)\s+)?|(?:api\s+error|request\s+failed|upstream\s+error|error\s+code|status(?:\s+code)?|(?<!\/\/\s)code)\s*[:=]?\s*)403\b|Forbidden)\b/i, "无权访问（403）"],
	[/\b(?:insufficient[_\s-]*quota|credit balance is too low|billing[_\s-]*hard[_\s-]*limit|quota exceeded)\b/i, "账户额度不足或触发计费上限"],
	[/\b(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|connection error|network error|socket hang up)\b/i, "网络连接异常"],
	[/\b(?:request timed out|command timed out|operation timed out|timed out)\b/i, "请求/命令超时"],
	[/\b(?:stream(?:ing)? (?:ended unexpectedly|interrupted|error|failed)|unexpected EOF)\b/i, "输出流意外中断"],
	[/\bUnknown error\b/g, "未知错误"],
	[/\bDismissed when you send your next message\./g, "发送下一条消息后自动消失。"],
];

/**
 * Translate model/provider error text for `omp.errorBanner` and retry notices while
 * preserving original technical details on the same line (never swallows error codes/URLs).
 */
export function translateErrorText(input: string): string {
	if (!enabled || !input) return input;
	const exact = exactMap.get(input.trim());
	if (exact !== undefined) return exact;

	const lines = input.split("\n");
	let changed = false;
	const nextLines = lines.map(line => {
		const trimmed = line.trim();
		if (!trimmed) return line;
		const lineHit = exactMap.get(trimmed);
		if (lineHit !== undefined) {
			changed = true;
			return line.replace(trimmed, lineHit);
		}
		// Match Retry wrapper first
		const retryMatch = trimmed.match(/^Retrying\s*\((\d+)\/(\d+)\):\s*(.+)$/);
		if (retryMatch) {
			changed = true;
			return `正在重试（${retryMatch[1]}/${retryMatch[2]}）：${translateErrorText(retryMatch[3]!)}`;
		}
		const failMatch = trimmed.match(/^Retry failed after\s+(\d+)\s+attempts?:\s*(.+)$/);
		if (failMatch) {
			changed = true;
			return `重试 ${failMatch[1]} 次后仍失败：${translateErrorText(failMatch[2]!)}`;
		}
		// Check high-signal model error patterns — prepend concise Chinese explanation if English sentence
		let out = line;
		for (const [re, zh] of ERROR_EXPLANATION_RULES.slice(0, -2)) {
			if (re.test(out) && !/[\u4e00-\u9fff]/.test(out)) {
				out = `${zh} — ${out}`;
				changed = true;
				break;
			}
		}
		for (const [re, zh] of ERROR_EXPLANATION_RULES.slice(-2)) {
			if (re.test(out)) {
				out = out.replace(re, zh);
				changed = true;
			}
			re.lastIndex = 0;
		}
		return out;
	});
	return changed ? nextLines.join("\n") : input;
}

/** Strict allowlist of oh-my-pi built-in `omp.working` status labels (never LLM-generated intents). */
const WORKING_EXACT_MAP: Readonly<Record<string, string>> = {
	"Working…": "处理中…",
	"Working...": "处理中…",
	"Working": "处理中",
	"Thinking…": "思考中…",
	"Streaming…": "流式输出中…",
	"Compacting…": "压缩上下文中…",
	"Compacting context…": "正在压缩上下文…",
	"Compacting context in the background": "正在后台压缩上下文",
	"Compacting context in the background…": "正在后台压缩上下文…",
	"Retrying…": "重试中…",
};

/** Exact `/context` category / built-in labels shared between `wrapContextModel` and `postProcessChromeRow`. */
const CONTEXT_LABEL_MAP: Readonly<Record<string, string>> = {
	"System Prompt": "系统提示词",
	"Instruction Files": "指令文件",
	"Skills": "技能",
	"Built-in Tools": "内置工具",
	"Custom Tools": "自定义工具",
	"User / Developer Messages": "用户 / 开发者消息",
	"Assistant Messages": "助手消息",
	"Assistant Thinking": "助手思考",
	"Tool Calls": "工具调用",
	"Tool Output": "工具输出",
	"Auto-Compact Buffer": "自动压缩缓冲",
	"Autocompact buffer": "自动压缩缓冲",
	"Free Space": "剩余空间",
	"Free space": "剩余空间",
	"Context": "上下文",
	"no model": "无模型",
};

const CONTEXT_ROLE_MAP: Readonly<Record<string, string>> = {
	user: "用户",
	developer: "开发者",
	assistant: "助手",
	text: "文本",
	image: "图片",
	audio: "音频",
	video: "视频",
	fallback: "回退",
	custom: "自定义",
	toolResult: "工具结果",
	bashExecution: "Bash 执行",
	pythonExecution: "Python 执行",
};


const CONTEXT_SNAPCOMPACT_REASONS: Readonly<Record<string, string>> = {
	"image budget exhausted": "图像预算已耗尽",
	"nothing to image": "无内容可转图",
	"frames would not save tokens": "转图不会节省 Token",
};

/**
 * Translate `/context` model strings BEFORE `wrap()` / `legendLine()` / `truncate()` run
 * (used by `wrapContextModel` Proxy in `hook.ts` so wrapped notes and aligned legend columns
 * never split English across rows or shift token/share columns).
 */
export function translateContextText(input: string): string {
	if (!enabled || !input) return input;
	const exact = ownValue(CONTEXT_LABEL_MAP, input);
	if (exact !== undefined) return exact;

	if (input === "Category totals split Used by estimated share; the entries inside may not add up to them.") {
		return "分类总计按估算占比拆分“已用”总量；内部条目之和可能与其略有差异。";
	}
	if (input === "Snapcompact: inactive (model has no image input)") {
		return "快照压缩：未启用（当前模型不支持图像输入）";
	}
	if (input === "Snapcompact (estimated wire savings)") {
		return "快照压缩（预估传输节省）";
	}
	if (input === "N/A · Interrupted") return "不适用 · 已中断";

	// `changedPromptNotice()` from `session/context-view.ts`
	const changedNotice = input.match(
		/^((?:\d+\s+instruction files?(?:\s+and\s+\d+\s+skills?)?|\d+\s+skills?))\s+stays?\s+in System Prompt:\s*the system prompt changed after it was built\s*\(e\.g\.\s*by an extension hook or SDK callback\)\.?$/,
	);
	if (changedNotice) {
		const counts = changedNotice[1]!
			.replace(/(\d+)\s+instruction files?/g, "$1 个指令文件")
			.replace(/(\d+)\s+skills?/g, "$1 个技能")
			.replace(/\s+and\s+/g, "和 ");
		return `${counts} 保留在系统提示词中：系统提示词在构建后发生变更（例如被扩展钩子或 SDK 回调修改）。`;
	}

	// Summary lines (`model.summary()`)
	let m = input.match(/^Used\s+([\d,]+)\s+of\s+([\d,]+)\s+tokens\s*·\s*(<?\d+(?:\.\d+)?%)$/);
	if (m) return `已用 ${m[1]} / ${m[2]} Token · ${m[3]}`;
	m = input.match(/^([\d,]+)\s+left before auto-compaction at\s+(<?\d+(?:\.\d+)?%)$/);
	if (m) return `距自动压缩（${m[2]}）还剩 ${m[1]}`;
	m = input.match(/^Past auto-compaction at\s+(<?\d+(?:\.\d+)?%)$/);
	if (m) return `已超过自动压缩阈值（${m[1]}）`;
	m = input.match(/^([\d,]+)\s+free$/);
	if (m) return `剩余 ${m[1]}`;

	// Snapcompact notes (`snapcompactLines()`)
	m = input.match(
		/^(\s*)System prompt\s*\(([^)]+)\):\s*saves ~([\d,]+)\s*\(([\d,]+)\s+text\s*→\s*(\d+)\s+frames?\s*≈\s*([\d,]+)\)$/,
	);
	if (m) return `${m[1]}系统提示词（${m[2]}）：节省约 ${m[3]}（${m[4]} 文本 → ${m[5]} 帧 ≈ ${m[6]}）`;
	m = input.match(/^(\s*)System prompt\s*\(([^)]+)\):\s*stays text\s*\(([^)]+)\)$/);
	if (m) return `${m[1]}系统提示词（${m[2]}）：保持文本（${ownValue(CONTEXT_SNAPCOMPACT_REASONS, m[3]!) ?? m[3]}）`;
	m = input.match(
		/^(\s*)Tool results:\s*saves ~([\d,]+)\s*\((\d+\/\d+)\s+imaged,\s*([\d,]+)\s+text\s*→\s*(\d+)\s+frames?\s*≈\s*([\d,]+)\)$/,
	);
	if (m) return `${m[1]}工具结果：节省约 ${m[2]}（已转图 ${m[3]}，${m[4]} 文本 → ${m[5]} 帧 ≈ ${m[6]}）`;
	m = input.match(/^(\s*)Tool results:\s*none imaged\s*\((\d+)\s+in history\)$/);
	if (m) return `${m[1]}工具结果：未转图（历史共 ${m[2]} 条）`;
	m = input.match(/^(\s*)Next request:\s*~([\d,]+)\s+tokens on the wire$/);
	if (m) return `${m[1]}下次请求：实际传输约 ${m[2]} Token`;

	return input;
}

/**
 * Translate live `omp.working` status line BEFORE `paintWorking` splits it into
 * moving ANSI shimmer runs. Strictly allowlisted to built-in system states
 * (`Working…`, compaction, and retry countdown/reason); free-form LLM/tool
 * intents (`args.i` / `tool.intent`) pass through verbatim to prevent partial
 * Chinglish or alternating Chinese/English labels.
 */
export function translateWorkingMessage(msg: string): string {
	if (!enabled || !msg) return msg;

	// Detach optional maintenance cancel suffix (` (<key> to cancel)`) before matching
	let core = msg;
	let cancelSuffix = "";
	const cancelMatch = core.match(/^(.*?)\s+\(([^)]+?)\s+to cancel\)$/);
	if (cancelMatch) {
		core = cancelMatch[1]!;
		cancelSuffix = `（按 ${cancelMatch[2]} 取消）`;
	}

	const exact = ownValue(WORKING_EXACT_MAP, core.trim());
	if (exact !== undefined) return exact + cancelSuffix;

	// `Retrying (1/3) in 2s[…] [· reason]`
	const retryCd = core.match(/^Retrying\s*\((\d+)\/(\d+)\)\s+in\s+([^\s·…]+)(…)?(?:\s*·\s*(.+))?$/);
	if (retryCd) {
		const ell = retryCd[4] ?? "";
		const reason = retryCd[5] ? ` · ${translateRetryReason(retryCd[5])}` : "";
		return `正在重试（${retryCd[1]}/${retryCd[2]}），${retryCd[3]}后重试${ell}${reason}${cancelSuffix}`;
	}

	// `Retrying (2/5): <error>`
	const retryErr = core.match(/^Retrying\s*\((\d+)\/(\d+)\):\s*(.+)$/);
	if (retryErr) {
		return `正在重试（${retryErr[1]}/${retryErr[2]}）：${translateRetryReason(retryErr[3]!)}${cancelSuffix}`;
	}

	// `Retrying · attempt 2 of 3 [· reason]`
	const retryAttempt = core.match(/^Retrying\s*·\s*attempt\s+(\d+)\s+of\s+(\d+)(?:\s*·\s*(.+))?$/);
	if (retryAttempt) {
		const reason = retryAttempt[3] ? ` · ${translateRetryReason(retryAttempt[3])}` : "";
		return `正在重试 · 第 ${retryAttempt[1]} / ${retryAttempt[2]} 次${reason}${cancelSuffix}`;
	}

	// Do NOT fall back to global dict / TEMPLATE_RULES for free-form tool intents!
	return msg;
}

function translateRetryReason(reason: string): string {
	let out = translateErrorText(reason);
	out = out.replace(/\bresets in ([^;·)]+)/g, "将于 $1 后重置");
	return out;
}

/** Surgical post-pass for `omp.recap`: ONLY rewrites leading `※ recap:` marker, never AI prose. */
export function postProcessRecapRow(row: string): string {
	if (!enabled || !row || !/recap:/i.test(row)) return row;
	return row.replace(ANSI_TOKEN_RE, (m, ansi: string | undefined, text: string | undefined) => {
		if (ansi !== undefined || !text) return m;
		return text.replace(/^(\s*※\s*)recap:\s*/i, "$1回顾：");
	});
}

/** Built-in lowercase tool IDs shown in `concise` rows, subagent live previews, `/jobs`, and tool headers. */
const BUILTIN_TOOL_LABEL_MAP: Readonly<Record<string, string>> = {
	bash: "命令",
	shell: "命令",
	sh: "命令",
	read: "读取",
	"read-group": "批量读取",
	write: "写入",
	edit: "编辑",
	ast_edit: "语法树编辑",
	ast_grep: "语法树搜索",
	grep: "内容搜索",
	find: "语义查找",
	glob: "文件匹配",
	web_search: "网页搜索",
	read_url: "读取网页",
	"read-url": "读取网页",
	fetch: "抓取网页",
	eval: "执行代码",
	task: "子智能体",
	todo: "待办",
	ask: "询问用户",
	wait: "等待",
	yield: "让出控制权",
	lsp: "语言服务",
	mcp: "MCP",
	memory: "记忆",
	debug: "调试",
	goal: "目标",
	github: "GitHub",
	changes: "变更",
	proc_read: "进程查看",
	"proc-read": "进程查看",
	resolve: "处理",
	think: "思考",
	vibe: "Vibe",
	propose: "提议",
	autoresearch: "自动研究",
	init_experiment: "初始化实验",
	log_experiment: "记录实验",
	run_experiment: "运行实验",
	update_notes: "更新笔记",
	recall: "检索记忆",
	reflect: "记忆反思",
	retain: "保存记忆",
	learn: "学习规则",
	browser: "浏览器",
	computer: "桌面操作",
	python: "Python",
	gitlab: "GitLab",
	apply_patch: "应用补丁",
	report_issue: "报告工具问题",
	reject: "拒绝",
	vibe_spawn: "Vibe 启动",
	vibe_send: "Vibe 发送",
	vibe_wait: "Vibe 等待",
	vibe_kill: "Vibe 终止",
	vibe_list: "Vibe 列表",
	"tool-command": "工具命令",
	"write-card": "写入",
};

/** Exact tool titles shown in frame edges & unframed search/file headers (TitleCase so commands aren't touched). */
const TOOL_TITLE_MAP: Readonly<Record<string, string>> = {
	...BUILTIN_TOOL_LABEL_MAP,
	"AST Edit": "语法树编辑",
	"AST Grep": "语法树搜索",
	"Web Search": "网页搜索",
	"Web search": "网页搜索",
	"Read URL": "读取网页",
	"Open its chat": "打开其对话",
	"Content Preview": "内容预览",
	Read: "读取",
	Write: "写入",
	Edit: "编辑",
	Execute: "执行",
	execute: "执行",
	Executing: "执行中",
	Bash: "命令",
	Eval: "执行代码",
	Search: "搜索",
	Grep: "内容搜索",
	Find: "语义查找",
	Glob: "文件匹配",
	Task: "子智能体",
	Todo: "待办",
	Ask: "询问用户",
	Config: "配置",
	Process: "进程",
	Recall: "检索记忆",
	Reflect: "记忆反思",
	Retain: "保存记忆",
	Learn: "学习规则",
	Wait: "等待",
	Yield: "让出控制权",
	Changes: "变更",
	Propose: "提议",
	Resolve: "处理",
	Debug: "调试",
	Message: "消息",
	Output: "输出",
	Details: "详情",
	Metadata: "元数据",
	Answer: "回答",
	Sources: "来源",
	Response: "响应",
	Result: "结果",
	Input: "输入",
	Diff: "差异",
	Code: "代码",
	Args: "参数",
	Command: "命令",
	Diagnostics: "诊断",
	Summary: "摘要",
	Preview: "预览",
	LSP: "LSP",
	Proc: "进程",
	"Proc jobs & services": "进程任务与服务",
	GitLab: "GitLab",
	Create: "创建",
	Delete: "删除",
	Move: "移动",
	"Report Tool Issue": "报告工具问题",
	"Submit Result": "提交结果",
	"Accept:": "接受：",
	"Discard:": "丢弃：",
	"Failed:": "失败：",
	Report: "报告",
	Session: "会话",
	Status: "状态",
	"failed logs": "失败日志",
	Original: "原始",
	Pseudo: "伪代码",
};

const TOOL_TITLE_KEYS = Object.keys(TOOL_TITLE_MAP).sort((a, b) => b.length - a.length);
const TOOL_TITLE_ALT = TOOL_TITLE_KEYS.map(escapeRegexLiteral).join("|");

const TOOL_HEAD_RE = new RegExp(`^(\\s*(?:[^\\w\\s/:-]+\\s+)?)(${TOOL_TITLE_ALT})(?=$|[\\s:：·—(])`);

function translateToolMetaRun(s: string): { out: string; changed: boolean } {
	let cur = s;
	let changed = false;
	const rules: ReadonlyArray<readonly [RegExp, string | ((...args: string[]) => string)]> = [
		[/\belapsed\s+(?=\d)/g, "已用时 "],
		[/\bexit\s+(\d+)\b/g, "退出码 $1"],
		[/\bTimeout:\s*(\d+\S*)/g, "超时：$1"],
		[/\bBackgrounded as job\s+(\S+)/g, "已转入后台任务 $1"],
		[/\bBackgrounded:\s*(\S+)/g, "已转入后台：$1"],
		[/\bFull output:\s*/g, "完整输出："],
		[/\bOutput truncated\s*·\s*/g, "输出已截断 · "],
		[/\bResolved path:\s*/g, "解析路径："],
		[/\bRunning\s+(\S+)(?:…|\.\.\.)/g, "运行中 $1…"],
		[/\bbaseline\s+(?=\d|-)/g, "基线 "],
		[/\bconf\s+(?=\d)/g, "置信度 "],
		[/\bdeviations:(\d+)/g, "偏差：$1"],
		[/^(\s*)(KEEP|DISCARD|CRASH|CHECKS_FAILED|PASS|FAIL|TIMEOUT)(?=\s|$)/g, (_m, pre: string, st: string) => {
			const m: Record<string, string> = { KEEP: "保留", DISCARD: "丢弃", CRASH: "崩溃", CHECKS_FAILED: "校验失败", PASS: "通过", FAIL: "失败", TIMEOUT: "超时" };
			return `${pre}${ownValue(m, st) ?? st}`;
		}],
		[/\bwaiting on\s+(\d+)\s+of\s+(\d+)\s+/g, "等待中 $1 / $2 "],
		[/\bwaiting on\s+(\d+)\s+/g, "等待中 $1 "],
		[/\b(\d+)\s+still running\b/g, "$1 个仍在运行"],
		[/\b(\d+)\s+more active todos?\b/g, "还有 $1 项活跃待办"],
		[/\b(\d+)\s+more todos?\b/g, "还有 $1 项待办"],
		[/\b(\d+)\s+more log lines?\b/g, "还有 $1 行日志"],
		[/\b(\d+)\s+more processes?\b/g, "还有 $1 个进程"],
		[/\b(\d+)\s+more settled\b/g, "还有 $1 项已结束"],
		[/\b(\d+)\s+rewrites?\b/g, "$1 处改写"],
		[/\bsearched\s+(\d+)\b/g, "已搜索 $1 个"],
		[/\b(\d+)\s+lines? judged\b/g, "已评估 $1 行"],
		[/\b(\d+)\s+failed\b/g, "$1 项失败"],
		[/\b(\d+)\s+cancelled\b/g, "$1 项已取消"],
		[/\b(\d+)\s+agents?\b/g, "$1 个智能体"],
		[/\b(\d+)\s+settled\b/g, "$1 项已结束"],
		[/\b(\d+)\s+on air\b/g, "$1 个进行中"],
		[/\b(\d+)\s+killed hidden\b/g, "已隐藏 $1 个已终止"],
		[/\bskipped missing:\s*/g, "跳过缺失项："],
		[/\btruncated:\s*/g, "已截断："],
		[/\blimit reached; narrow path or use skip=(\d+) for the next page/g, "已达上限；请缩小路径或使用 skip=$1 查看下一页"],
		[/\blimit reached; narrow path/g, "已达上限，请缩小路径范围"],
		[/\bNo changes were made/g, "未做任何修改"],
		[/\ballowed to fail/g, "允许失败"],
		[/\bin-flight turn cancelled/g, "进行中的回合已取消"],
		[/\bresult delivered/g, "结果已送达"],
		[/\bturn started/g, "回合已启动"],
		[/\bready timed out/g, "就绪超时"],
		[/\bnot ready/g, "未就绪"],
		[/\bauto-selected after timeout — not a user choice/g, "超时后自动选择 — 非用户手动选择"],
		[/\bNo background jobs or services\./g, "当前无后台任务或服务。"],
		[/\bMatched too often: notify is off for it/g, "匹配过于频繁：已自动关闭通知"],
		[/\bmade executable!/g, "已设为可执行！"],
		[/\b(\d+)\s+more file(s?)\s+pending…/g, "还有 $1 个文件待处理…"],
		[/\b(\d+)\s+more hunks?\b/g, "还有 $1 处改动块"],
		[/(…\s*)\+?(\d+)\s+more lines?\b/g, "$1还有 $2 行"],
		[/\b(\d+)\s+more lines?\b/g, "还有 $1 行"],
		[/\b(\d+)\s+more agents?\b/g, "还有 $1 个智能体"],
		[/\b(\d+)\s+more jobs?\b/g, "还有 $1 个任务"],
		[/\b(\d+)\s+more findings?\b/g, "还有 $1 条发现"],
		[/\b(\d+)\s+more yields?\b/g, "还有 $1 条产出"],
		[/\b(\d+)\s+more diagnostics?\b/g, "还有 $1 条诊断"],
		[/\b(\d+)\s+earlier lines?\b/g, "前 $1 行"],
		[/\b(\d+)\s+earlier\b/g, "前 $1 项"],
		[/\bshowing\s+(\d+)\s+of\s+(\d+)\b/g, "显示 $1 / 共 $2"],
		[/\b(\d+)\s+more matches?\b/g, "还有 $1 处匹配"],
		[/\b(\d+)\s+more hits?\b/g, "还有 $1 条命中"],
		[/\b(\d+)\s+more files?\b/g, "还有 $1 个文件"],
		[/\b(\d+)\s+more items?\b/g, "还有 $1 项"],
		[/\b(\d+)\s+more sources?\b/g, "还有 $1 个来源"],
		[/\b(\d+)\s+more recipients?\b/g, "还有 $1 位接收者"],
		[/(…\s*)(\d+)\s+more(?=\s*(?:·|⟦|│|$))/g, "$1还有 $2 项"],
		[/\b(\d+)\s+parse issues?\b/g, "$1 个解析问题"],
		[/\b(\d+)\s+waits?\b/g, "$1 次等待"],
		[/\b(\d+)\s+jobs? settled\b/g, "$1 个任务已结束"],
		[/\b(\d+)\s+running agents?\s*—\s*no jobs\b/g, "$1 个运行中智能体 — 无任务"],
		[/\b(\d+)\s+lines? judged,\s*partial\b/g, "已评估 $1 行（部分）"],
		[/\b(\d+\/\d+)\s+requests? failed\b/g, "$1 个请求失败"],
		[/\b(\d+\/\d+)\s+requests? ran out of time\b/g, "$1 个请求超时"],
		[/\bbinary matches:\s*(\d+)\s+files?\b/g, "二进制匹配：$1 个文件"],
		[/\bRead local:\/\/(\S+)\.log for full output\b/g, "读取 local://$1.log 查看完整输出"],
		[/\bturn\s+(\S+)\s*—\s*result delivered\b/g, "回合 $1 — 结果已送达"],
		[/\bretrying\s+(\d+\/\d+)\s+([^:]+):\s*/g, "正在重试 $1（$2）："],
		[/\bauto-retry gave up after\s+(\d+)\s+attempts?:\s*/g, "自动重试 $1 次后放弃："],
		[/\bnested task progress already shown\b/g, "嵌套任务进度已显示"],
		[/\bnested task depth limit reached\b/g, "已达嵌套任务深度上限"],
		[/\[(\d+)\s+items\]/g, "[$1 项]"],
		[/\{(\d+)\s+keys\}/g, "{$1 个键}"],
		[/\[Image:\s*\[([^\]]+)\](?:\s+(\S+))?\]/g, (_m, mime: string, dim: string) => `[图片：[${mime}]${dim ? ` ${dim}` : ""}]`],
		[/\b(\d+)\s+matches?\b/g, "$1 处匹配"],
		[/\b(\d+)\s+hits?\b/g, "$1 条命中"],
		[/\b(\d+)\s+files?\s+read\b/g, "已读 $1 个文件"],
		[/\b(\d+)\s+files?\b/g, "$1 个文件"],
		[/\b(\d+)\s+sources?\b/g, "$1 个来源"],
		[/\b(\d+)\s+items?\b/g, "$1 项"],
		[/\b(\d+)\s+lines?\b/g, "$1 行"],
		[/\b(\d+)\s+conflicts?\b/g, "$1 处冲突"],
		[/\b(\d+)\s+elided spans?\b/g, "已省略 $1 段"],
		[/\b0 matches\b/g, "0 处匹配"],
		[/\btruncated\b/g, "已截断"],
		[/\bstreaming\b/g, "流式输出中"],
		[/\bcorrected from\s+/g, "已从此处修正："],
		[/\+\s*(\d+)\s+more\b/g, "另有 $1 项"],
		[/:\s*Expand\b/g, "：展开"],
		[/:\s*Collapse\b/g, "：折叠"],
		[/\bto expand\b/g, "展开"],
		[/\bto collapse\b/g, "折叠"],
		[/\bNo sources returned\b/g, "未返回来源"],
		[/\bNo response data\b/g, "无响应数据"],
		[/\(content above\)/g, "（上方还有内容）"],
		[/\(no output\)/g, "（无输出）"],
		[/\(no answer\)/g, "（无回答）"],
		[/\(image\)/g, "（图片）"],
		[/\b(\d+)\s+tool calls?\s+elided\s*—\s*no result on this branch\b/g, "已省略 $1 次工具调用 — 当前分支无结果"],
	];
	for (const [re, rep] of rules) {
		if (re.test(cur)) {
			cur = typeof rep === "function" ? cur.replace(re, rep) : cur.replace(re, rep);
			changed = true;
		}
		re.lastIndex = 0;
	}
	return { out: cur, changed };
}

/**
 * Surgical ANSI-safe post-processor strictly for `tool` / `omp.tool` / `omp.bash` / `omp.eval`.
 * ONLY transforms:
 *   1. Frame edge rows (`╭─…─╮`, `├─…─┤`, `╰─…─╯`) — titles, section dividers, footer stats
 *   2. Unframed tool header rows (`🔍 Grep: …`, `⏳ Read: …`, `⚠ Response`, `✗ Error: …`, `Edit: N more files pending…`)
 *   3. Strict tool chrome hints (`… N more lines ⟦Ctrl+O: Expand⟧`, `Args`, `Query:`, `Provider:`, `Usage:`, `No sources returned`, etc.)
 * 调用方必须保护原始代码、差异及工具输出子树；混排行中的同文标签仍需宿主提供结构信息才能无歧义区分。
 */
export function postProcessToolRow(row: string, targetWidth?: number): string {
	if (!enabled || !row || !/[a-zA-Z]/.test(row)) return row;
	const { body: workRow, tail: scrollTail } = stripTrailingScrollbar(row);
	const plain = workRow.replace(ANSI_RE, "");

	const isFrameEdge =
		(/^[╭├╰]/.test(plain) && /[╮┤╯]\s*$/.test(plain)) ||
		/^[╭╰]─/.test(plain) ||
		/^───\s+.*───\s*$/.test(plain);
	const isElidedOrPending =
		/tool calls?\s+elided\s*—/.test(plain) ||
		/\bEdit:\s*\d+\s+more files?\s+pending…/.test(plain);
	const isHintRow =
		/^\s*(?:│\s*)?(?:…|\.{3}|[├└]─\s*…|⟦|\[)[^│]*\b(?:more(?:\s+(?:lines?|hunks?|matches?|hits?|files?|items?|sources?|recipients?|log lines?|processes?|active todos?|todos?|settled|agents?|jobs?|findings?|yields?|diagnostics?))?|earlier(?: lines?)?|content above|Expand|Collapse|to expand|to collapse|no output|no answer|image|nested task)\b/i.test(plain) ||
		/^\s*(?:│\s*)?\d+\s+more\s+lines?\s*(?:[│┃║])?\s*$/i.test(plain) ||
		/^\s*(?:│\s*)?(?:Args|No sources returned|No response data|No background jobs or services\.|No changes were made|\(no output\)|\(no answer\)|\(image\)|auto-selected after timeout — not a user choice|Matched too often: notify is off for it)\s*(?:[│┃║])?\s*$/.test(plain) ||
		/^\s*(?:│\s*)?(?:⟦|\[)?(?:Query|Provider|Usage|Timeout|Backgrounded|Full output|Resolved path|Output truncated|skipped missing|truncated)(?::|\s*·)/.test(plain) ||
		/^\s*(?:│\s*)?Backgrounded as job\s+/.test(plain) ||
		/^\s*(?:│\s*)?Read local:\/\/\S+\.log for full output/.test(plain) ||
		/\(corrected from\s+[^)]+\)/.test(plain) ||
		/\b(?:still running|limit reached; narrow path)\b/.test(plain) ||
		/^\s*(?:│\s*)?(?:[^\w\s]+\s+)?Error:\s*/.test(plain) ||
		/^\s*(?:Running\s+\S+(?:…|\.\.\.)|(?:PASS|FAIL|TIMEOUT|CRASH|CHECKS_FAILED|KEEP|DISCARD)(?:\s|$))/.test(plain) ||
		/(?::\s*(?:Expand|Collapse)|\bto (?:expand|collapse))\s*[⟧\])]/i.test(plain);
	const isUnframedHead =
		!isFrameEdge &&
		!isHintRow &&
		!/^\s*│/.test(plain) &&
		TOOL_HEAD_RE.test(plain);
	// `display.toolActivity: concise` rows (`21:59:20 ✓ bash Checking repo states`)
	const conciseMatch = !isFrameEdge
		? plain.match(/^(\s*\d{2}:\d{2}:\d{2}\s+\S+\s+)([a-z][a-z0-9_-]*)(?=\s|$)/)
		: null;
	const isConciseRow = Boolean(conciseMatch && Object.hasOwn(BUILTIN_TOOL_LABEL_MAP, conciseMatch[2]!));

	if (!isFrameEdge && !isHintRow && !isUnframedHead && !isElidedOrPending && !isConciseRow) {
		return row;
	}

	let changed = false;
	let conciseDone = false;
	const out = workRow.replace(ANSI_TOKEN_RE, (match, ansi: string | undefined, text: string | undefined) => {
		if (ansi !== undefined) return ansi;
		if (!text) return match;
		let cur = text;

		// Translate ONLY the tool ID slot on `display.toolActivity: concise` rows (never touch intent/summary!)
		if (isConciseRow && !conciseDone) {
			const tName = conciseMatch![2]!;
			const zhTool = ownValue(BUILTIN_TOOL_LABEL_MAP, tName)!;
			const inlineM = cur.match(/^(\s*\d{2}:\d{2}:\d{2}\s+\S+\s+)([a-z][a-z0-9_-]*)(?=\s|$)/);
			if (inlineM && inlineM[2] === tName) {
				conciseDone = true;
				changed = true;
				return `${inlineM[1]}${zhTool}${cur.slice(inlineM[0].length)}`;
			}
			// Split ANSI run: `theme.fg("muted", line.title)` holds just the tool name
			if (cur.trim() === tName) {
				conciseDone = true;
				changed = true;
				return cur.replace(tName, zhTool);
			}
			return cur;
		}
		if (isConciseRow) {
			return cur;
		}

		// Translate tool title/section label in frame edges & unframed headers (allows leading status/spinner glyph like `✔`, `✗`, `⏳`, `⠋`)
		if (isFrameEdge || isUnframedHead) {
			const m = cur.match(new RegExp(`^([╭├╰─\\s]*(?:[^\\w\\s/:-]+\\s+)?)(${TOOL_TITLE_ALT})(?=$|[\\s:：·—─(])`));
			if (m && ownValue(TOOL_TITLE_MAP, m[2]!)) {
				cur = `${m[1]}${ownValue(TOOL_TITLE_MAP, m[2]!)}${cur.slice(m[0].length)}`;
				changed = true;
			}
			// Standalone section divider label (`Output`, `Details`, `Answer`, `Sources`, `Metadata`, `Code`, `Content Preview`)
			const divM = cur.match(/^(\s*)(Output|Details|Metadata|Content Preview|Code|Args|Answer|Sources|Response|Result|Input|Diff|Diagnostics|Summary|Preview|Command|LSP|Proc|Proc jobs & services|GitLab|Create|Delete|Move|Report Tool Issue|Submit Result|Report|Session|Status|failed logs|Original|Pseudo)(\s*)$/);
			if (divM && ownValue(TOOL_TITLE_MAP, divM[2]!)) {
				cur = `${divM[1]}${ownValue(TOOL_TITLE_MAP, divM[2]!)}${divM[3]}`;
				changed = true;
			}
			// `exec-run` horizontal dividers (`─── Running… (ctrl+c to cancel) ───`, `─── exit 1 ───`, `─── cancelled ───`)
			if (/Running…\s*\(([^)]+)\s+to cancel\)/.test(cur)) {
				cur = cur.replace(/Running…\s*\(([^)]+)\s+to cancel\)/, "运行中…（按 $1 取消）");
				changed = true;
			}
			if (/^(\s*[─\s]*)cancelled([\s─]*)$/.test(cur)) {
				cur = cur.replace("cancelled", "已取消");
				changed = true;
			}
		}

		if (isHintRow) {
			const exactHint: Readonly<Record<string, string>> = {
				Args: "参数",
				"Query:": "查询：",
				"Provider:": "提供商：",
				"Usage:": "用量：",
				"No sources returned": "未返回来源",
				"No response data": "无响应数据",
			};
			const t = cur.trim();
			const hintZh = ownValue(exactHint, t);
			if (hintZh !== undefined) {
				cur = cur.replace(t, hintZh);
				changed = true;
			}
			if (/\bError:\s*/.test(cur)) {
				cur = cur.replace(/\bError:\s*/g, "错误：");
				changed = true;
			}
		}

		const meta = translateToolMetaRun(cur);
		if (meta.changed) {
			cur = meta.out;
			changed = true;
		}
		return cur;
	});

	if (!changed) return row;
	return realignRowBorders(row, out + scrollTail, targetWidth);
}

/**
 * Surgical ANSI-safe post-processor strictly for metadata annotations above/below
 * `omp.assistant` / `omp.assistant.rewound` replies:
 * 明确保留原有混排覆盖；普通正文若与元数据同文，需宿主提供独立元数据节点才能准确区分。
 *   - `omp.turn.usage`: `◷ 1.2k tok · 3.4s this turn`
 *   - `pulseRow`: `✻ Thinking · 120 · 42.3 toks/s`
 *   - `omp.assistant.request`: `⠋ attempt 1 · waiting · retry 1/3 · waited 2s · ping 1s ago · sent 4s ago`
 *   - `omp.assistant.recovered`: `↻ Recovered after 2 retries`
 *   - `omp.error`: `Error: ...`, `… +N more lines (Ctrl+O to expand)`
 *   - `omp.marker.*`: `Served ... · requested ... · via ...`, `Cache miss · N tokens`
 *   - `omp.assistant.abort`: `Request failed`, `Aborted`, `Operation aborted`
 */
export function postProcessAssistantMetaRow(row: string, options?: { structuredRequest?: boolean; structuredUsage?: boolean }, targetWidth?: number): string {
	if (!enabled || !row || !/[a-zA-Z]/.test(row)) return row;
	const { body: workRow, tail: scrollTail } = stripTrailingScrollbar(row);
	const plain = workRow.replace(ANSI_RE, "");

	const isTurnUsage = !options?.structuredUsage && /^\s*(?:◷|Copy answer\s*·|\d+(?:\.\d+)?[kKmM]?\s+tok(?:s)?\b)/.test(plain) && /\b(?:this turn|tok(?:s)?(?:\/s)?)\b/.test(plain);
	const isPulse = /^\s*(?:[✻✼❉❊✺✹✸✶⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+Thinking\b|[▸▾▶▼]\s*Thought\b)/.test(plain);
	const isRequestLine = !options?.structuredRequest &&
		/^\s*(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◷·•]\s*)?(?:attempt\s+\d+\s*·|retry\s+\d+(?:\/\d+)?\b|waiting for (?:a response|the first event)\b|receiving\s*·|no data\s+\d|ended\s+\S+\s+ago|aborting to retry…|headers\s+\+|first event\s+\+|last event\s+\S+\s+ago|request\s+\S+|sent at\s+\d{4}-|\d+\s+provider retr(?:y|ies)|first token after\s+|stream silent\s+|\d+\s*·\s*waiting for the first event\b)/.test(plain);
	const isRecovered = /^\s*↻\s*Recovered after\s+\d+\s+(?:retry|retries)\b/.test(plain);
	const isErrorLine =
		/^\s*(?:[^\w\s]+\s+)?Error:\s*/.test(plain) ||
		/^\s*…\s*\+\d+\s+more lines?\s*\([^)]+to expand\)/.test(plain) ||
		/^\s*Unknown error\s*$/.test(plain) ||
		/\bCopy error\b|↺ rewound\b|\bSVG figure\s*·\s*`\/copy`/.test(plain);
	const isMarkerLine =
		/\bserved\s+\S+\s*·\s*requested\s+\S+\s*·\s*via\s+/i.test(plain) ||
		/\bcache miss\s*·\s*[\d,.kKmM]+\s+tokens?\b/i.test(plain);
	const isAbortLine = /^\s*(?:Request failed(?:\s+\d+)?|Aborted|Operation aborted|Cancelled|Canceled)\s*$/.test(plain);

	if (!isTurnUsage && !isPulse && !isRequestLine && !isRecovered && !isErrorLine && !isMarkerLine && !isAbortLine) {
		return row;
	}

	let changed = false;
	const out = workRow.replace(ANSI_TOKEN_RE, (match, ansi: string | undefined, text: string | undefined) => {
		if (ansi !== undefined) return ansi;
		if (!text) return match;
		let cur = text;

		if (isTurnUsage) {
			const rules: ReadonlyArray<readonly [RegExp, string]> = [
				[/\bCopy answer\b/g, "复制回答"],
				[/\bthis turn\b/g, "本轮"],
				[/\btoks\/s\b/g, "Token/s"],
				[/\btok\/s\b/g, "Token/s"],
				[/\btokens\b/g, "Token"],
				[/\btok\b/g, "Token"],
				[/\breads\b/g, "读取"],
				[/\bwrites\b/g, "写入"],
			];
			for (const [re, rep] of rules) {
				if (re.test(cur)) {
					cur = cur.replace(re, rep);
					changed = true;
				}
				re.lastIndex = 0;
			}
		}

		if (isPulse) {
			if (/\bThinking…/.test(cur)) {
				cur = cur.replace(/\bThinking…/, "思考中…");
				changed = true;
			} else if (/\bThinking\b/.test(cur)) {
				cur = cur.replace(/\bThinking\b/, "思考中");
				changed = true;
			}
			if (/\bThought for\s+/.test(cur)) {
				cur = cur.replace(/\bThought for\s+/, "思考了 ");
				changed = true;
			} else if (/\bThought\b/.test(cur)) {
				cur = cur.replace(/\bThought\b/, "已思考");
				changed = true;
			}
			if (/\btoks?\/s\b/.test(cur)) {
				cur = cur.replace(/\btoks?\/s\b/g, "Token/s");
				changed = true;
			}
		}

		if (isRequestLine) {
			const rules: ReadonlyArray<readonly [RegExp, string]> = [
				[/\baborting to retry…/g, "正在中止以重试…"],
				[/\bwaiting for a response\s+/g, "等待响应 "],
				[/\bwaiting for the first event\s+/g, "等待首个事件 "],
				[/\bno data\s+/g, "无数据 "],
				[/\bended\s+(\S+)\s+ago\b/g, "已于 $1 前结束"],
				[/\bheaders\s+\+/g, "响应头 +"],
				[/\bfirst event\s+\+/g, "首个事件 +"],
				[/\blast event\s+(\S+)\s+ago\b/g, "上次事件 $1 前"],
				[/\brequest\s+(\S+)/g, "请求 $1"],
				[/\bsent at\s+/g, "发送于 "],
				[/\bevents\/s\b/g, "事件/秒"],
				[/\b(\d+)\s+provider retr(?:y|ies)\b/g, "$1 次提供商重试"],
				[/\bfirst token after\s+/g, "首 Token 耗时 "],
				[/\bstream silent\s+/g, "流静默 "],
				[/\battempt\s+(\d+)\s*·/g, "第 $1 次尝试 ·"],
				[/\bretry\s+(\d+)\/(\d+)\b/g, "重试 $1/$2"],
				[/\bretry\s+(\d+)\b/g, "重试 $1"],
				[/\bwaited\s+(\S+)/g, "已等待 $1"],
				[/\btook\s+(\S+)/g, "耗时 $1"],
				[/\bping\s+(\S+)\s+ago\b/g, "距上次心跳 $1 前"],
				[/\bsent\s+(\S+)\s+ago\b/g, "发送于 $1 前"],
				[/\bresponse headers\b/g, "响应头"],
				[/\breceiving\b/g, "接收中"],
				[/\brestarting\b/g, "重启中"],
				[/\bwaiting\b/g, "等待中"],
				[/\bsilent\b/g, "静默"],
				[/\bended\b/g, "已结束"],
			];
			for (const [re, rep] of rules) {
				if (re.test(cur)) {
					cur = cur.replace(re, rep);
					changed = true;
				}
				re.lastIndex = 0;
			}
		}

		if (isRecovered) {
			const m = cur.match(/↻\s*Recovered after\s+(\d+)\s+(?:retry|retries)\b/);
			if (m) {
				cur = cur.replace(m[0], `↻ 重试 ${m[1]} 次后已恢复`);
				changed = true;
			}
		}

		if (isErrorLine) {
			const em = cur.match(/^(\s*(?:[^\w\s]+\s+)?)Error:\s*/);
			if (em) {
				const errBody = cur.slice(em[0].length);
				cur = `${em[1]}错误：${translateErrorText(errBody)}`;
				changed = true;
			}
			if (cur.trim() === "Unknown error") {
				cur = cur.replace("Unknown error", "未知错误");
				changed = true;
			}
			if (/\bCopy error\b/.test(cur)) {
				cur = cur.replace(/\bCopy error\b/g, "复制错误");
				changed = true;
			}
			if (/↺ rewound/.test(cur)) {
				cur = cur.replace(/↺ rewound/g, "↺ 已回溯");
				changed = true;
			}
			if (/SVG figure\s*·\s*`\/copy` for source/.test(cur)) {
				cur = cur.replace(/SVG figure\s*·\s*`\/copy` for source/g, "SVG 图表 · 使用 `/copy` 复制源码");
				changed = true;
			}
			const moreM = cur.match(/…\s*\+(\d+)\s+more lines?\s*\((.+?)\s+to expand\)/);
			if (moreM) {
				cur = cur.replace(moreM[0], `… 还有 ${moreM[1]} 行（${moreM[2]} 展开）`);
				changed = true;
			}
		}

		if (isMarkerLine) {
			const rules: ReadonlyArray<readonly [RegExp, string]> = [
				[/\bserved\s+(\S+)\s*·\s*requested\s+(\S+)\s*·\s*via\s+(\S+)/gi, "实际服务 $1 · 请求 $2 · 经由 $3"],
				[/\bcache miss\s*·\s*([\d,.kKmM]+)\s+tokens?\b/gi, "缓存未命中 · $1 Token"],
			];
			for (const [re, rep] of rules) {
				if (re.test(cur)) {
					cur = cur.replace(re, rep);
					changed = true;
				}
				re.lastIndex = 0;
			}
		}

		if (isAbortLine) {
			const reqM = cur.match(/^(\s*)Request failed(\s+\d+)?(\s*)$/);
			if (reqM) {
				changed = true;
				return `${reqM[1]}请求失败${reqM[2] ?? ""}${reqM[3]}`;
			}
			const map: Readonly<Record<string, string>> = {
				Aborted: "已中止",
				"Operation aborted": "操作已中止",
				Cancelled: "已取消",
				Canceled: "已取消",
			};
			const t = cur.trim();
			const abortZh = ownValue(map, t);
			if (abortZh !== undefined) {
				cur = cur.replace(t, abortZh);
				changed = true;
			}
		}

		return cur;
	});

	return changed ? realignRowBorders(row, out + scrollTail, targetWidth) : row;
}

const MCP_CANVAS_RULES: ReadonlyArray<readonly [RegExp, string]> = [
	// Live connection animation (`mcpConnectingBlock` & `#waitForServerConnectionWithAnimation`)
	[/Connecting to "([^"]+)"\.\.\./g, '正在连接 "$1"…'],
	[/Connected to "([^"]+)", but failed to refresh tools:\s*/g, '已连接至 "$1"，但刷新工具失败：'],
	[/Connected to "([^"]+)"/g, '已连接至 "$1"'],
	[/"([^"]+)" is still connecting\.\.\./g, '"$1" 仍在连接中…'],
	[/Connection check complete for "([^"]+)"/g, '"$1" 连接检查完成'],
	[/Could not connect to "([^"]+)" yet/g, '暂时无法连接到 "$1"'],
	[/Failed to connect to "([^"]+)":/g, '连接 "$1" 失败：'],

	// `/mcp add` wizard complete / cancel
	[/\+\s*Added server "([^"]+)" to (\S+) config/g, '+ 已将服务器 "$1" 添加至 $2 配置'],
	[/-\s*Removed server "([^"]+)" from (\S+) config/g, '- 已从 $2 配置移除服务器 "$1"'],
	[/Successfully connected to server/g, "已成功连接至服务器"],
	[/Successfully connected to "([^"]+)"/g, '已成功连接至 "$1"'],
	[/Server is connecting in background\.\.\./g, "服务器正在后台连接中…"],
	[/Server added but not yet connected/g, "服务器已添加，但尚未连接"],
	[/Server creation cancelled\./g, "已取消创建服务器。"],
	[/Tip: Press (.+?) or (.+?) anytime to cancel/g, "提示：随时按 $1 或 $2 取消"],
	[/in a few seconds\./g, "（几秒后）。"],
	[/to test the connection\./g, "以测试连接。"],
	[/to see all configured servers\./g, "查看所有已配置的服务器。"],

	// `/mcp test` hint block & output
	[/Testing connection to "([^"]+)"\.\.\. \((.+?) to cancel\)/g, '正在测试 "$1" 连接…（按 $2 取消）'],
	[/Testing connection to "([^"]+)"\.\.\./g, '正在测试 "$1" 连接…'],
	[/Tested connection to "([^"]+)"\./g, '已完成 "$1" 连接测试。'],
	[/Cancelled connection test for "([^"]+)"\./g, '已取消 "$1" 连接测试。'],
	[/Connection test for "([^"]+)" failed\./g, '"$1" 连接测试失败。'],
	[/^(\s*)Available tools:\s*$/gm, "$1可用工具："],
	[/^(\s*)Server:\s+/gm, "$1服务器："],
	[/^(\s*)Tools:\s+(\d+)/gm, "$1工具数：$2"],

	// `/mcp enable` / `disable` / `reauth` / `unauth` / `reload` / `reconnect`
	[/Server "([^"]+)" is already enabled\./g, '服务器 "$1" 已处于启用状态。'],
	[/Server "([^"]+)" is already disabled\./g, '服务器 "$1" 已处于禁用状态。'],
	[/Enabled "([^"]+)" \(([^)]+) config\)/g, '已启用 "$1"（$2 配置）'],
	[/Enabled "([^"]+)"/g, '已启用 "$1"'],
	[/Disabled "([^"]+)" \(([^)]+) config\)/g, '已禁用 "$1"（$2 配置）'],
	[/Disabled "([^"]+)"/g, '已禁用 "$1"'],
	[/No stored OAuth auth to remove for "([^"]+)"\./g, '"$1" 没有可移除的已保存 OAuth 授权。'],
	[/Cleared auth for "([^"]+)" \(([^)]+) config\)/g, '已清除 "$1" 的授权（$2 配置）'],
	[/Reauthorizing "([^"]+)"\.\.\./g, '正在重新授权 "$1"…'],
	[/Reauthorized "([^"]+)" \(([^)]+) config\)/g, '已重新授权 "$1"（$2 配置）'],
	[/Reloading MCP servers and runtime tools\.\.\./g, "正在重载 MCP 服务器与运行时工具…"],
	[/MCP reload complete/g, "MCP 重载完成"],
	[/^(\s*)Connected servers:\s+(\d+)/gm, "$1已连接服务器：$2"],
	[/^(\s*)Connecting servers:\s+(\d+)/gm, "$1连接中服务器：$2"],
	[/Reconnecting to "([^"]+)"\.\.\./g, '正在重新连接 "$1"…'],
	[/Reconnected to "([^"]+)"/g, '已重新连接至 "$1"'],
	[/Some servers failed to connect:/g, "部分服务器连接失败："],

	// OAuth flow (`mcpOAuthBlock` & `mcpNoteBlock`)
	[/OAuth Authorization Required/g, "需要 OAuth 授权"],
	[/Preparing browser authorization\.\.\./g, "正在准备浏览器授权…"],
	[/Waiting for authorization\.\.\. \(Press (.+?) to cancel, 5 minute timeout\)/g, "等待授权中…（按 $1 取消，5 分钟超时）"],
	[/Headless\? Paste the redirect URL or code with \/login <value>\./g, "无头环境？请使用 /login <value> 粘贴回调 URL 或授权码。"],
	[/→ Attempting to open browser\.\.\./g, "→ 正在尝试打开浏览器…"],
	[/Alternative if browser did not open:/g, "如果浏览器未自动打开，请手动访问："],
	[/✓ Authorization completed in browser\./g, "✓ 已在浏览器中完成授权。"],

	// `/ssh add` / `remove` (`ssh-command-controller.ts`)
	[/\+\s*Added SSH host "([^"]+)" to (\S+) config/g, '+ 已将 SSH 主机 "$1" 添加至 $2 配置'],
	[/-\s*Removed SSH host "([^"]+)" from (\S+) config/g, '- 已从 $2 配置移除 SSH 主机 "$1"'],
	[/Tip: Use \/ssh remove first, or choose a different name\./g, "提示：请先使用 /ssh remove，或更换主机名称。"],
	[/to see all configured hosts\./g, "查看所有已配置的主机。"],
	[/^(\s*)Host:\s+/gm, "$1主机："],
	[/^(\s*)User:\s+/gm, "$1用户："],
	[/^(\s*)Port:\s+/gm, "$1端口："],
	[/^(\s*)Key:\s+/gm, "$1密钥："],
	[/^(\s*)Desc:\s+/gm, "$1描述："],
	[/^(\s*)Compat:\s+true/gm, "$1兼容模式：是"],

	// `UpdateNotice` (`update-notice.tsx`)
	[/New version (\S+) is available\.\s*Run:\s*/g, "发现新版本 $1，请运行："],
	[/Update Available/g, "有可用更新"],

	// `StartupChangelog` summary (`utils/changelog.ts`)
	[/Updated omp\. Use \/changelog for recent changes\./g, "omp 已更新。输入 /changelog 查看近期变更。"],
	[/Updated to v(\S+) · (\d+) changes? in 1 release/g, "已更新至 v$1 · 1 个版本共 $2 项变更"],
	[/Updated to v(\S+) · (\d+) changes? across (\d+) releases?/g, "已更新至 v$1 · 共 $3 个版本，$2 项变更"],
	[/\+(\d+) earlier releases? · Use \/changelog full for history\./g, "另有 $1 个更早版本 · 输入 /changelog full 查看历史。"],
	[/Use \/changelog for details\./g, "输入 /changelog 查看详情。"],

	// Tips & split `Status:` / `Run ` runs
	[/Tip: Check that the command or URL is correct\./g, "提示：请检查命令或 URL 是否正确。"],
	[/Tip: Check file\/command permissions\./g, "提示：请检查文件/命令权限。"],
	[/Tip: Check that the server is running and the URL\/port is correct\./g, "提示：请确认服务器正在运行且 URL/端口正确。"],
	[/Tip: The server may be slow or unresponsive\. Try increasing the timeout\./g, "提示：服务器响应较慢或无响应，可尝试增大超时时间。"],
	[/Tip: Check your authentication credentials\./g, "提示：请检查你的认证凭据。"],
	[/Tip: Check file permissions for the config directory\./g, "提示：请检查配置目录的文件权限。"],
	[/Tip: Insufficient disk space\./g, "提示：磁盘空间不足。"],
	[/Tip: Run \/mcp list to see available servers\./g, "提示：运行 /mcp list 查看可用服务器。"],
	[/Tip: Use \/mcp list to see existing servers\./g, "提示：使用 /mcp list 查看现有服务器。"],
];

const MCP_CANVAS_FAST_RE =
	/(?:Connecting to "|Connected to "|still connecting|Connection check complete|Could not connect to "|Failed to connect to "|Added server "|Removed server "|Added SSH host "|Removed SSH host "|Successfully connected|Server is connecting|Server added|Server creation cancelled|Testing connection to "|Tested connection to "|Cancelled connection test|Connection test for "|Available tools:|^\s*Tools:\s+\d+|^\s*(?:Host|User|Port|Key|Desc|Status):\s+|^\s*Compat:\s+true|Server "|Enabled "|Disabled "|No stored OAuth auth|Cleared auth for "|Reauthorizing "|Reauthorized "|Reloading MCP|MCP reload complete|Connected servers:|Connecting servers:|Reconnecting to "|Reconnected to "|Some servers failed to connect|OAuth Authorization Required|Preparing browser authorization|Waiting for authorization|Headless\? Paste|Attempting to open browser|Alternative if browser|Authorization completed in browser|Tip: (?:Check|The server|Insufficient|Run \/mcp|Use \/mcp|Use \/ssh|Press )|(?:Run|Use) \/(?:mcp|ssh)\b|\/changelog (?:full|for)\b|Update Available|New version \S+ is available|Updated (?:omp\.|to v))/;

const MCP_STATUS_WORD_MAP: Readonly<Record<string, string>> = {
	Connected: "已连接",
	Connecting: "连接中",
	"Not connected yet": "尚未连接",
	connected: "已连接",
	connecting: "连接中",
	"not connected": "未连接",
};

/**
 * Surgical ANSI-safe post-processor for bare `<canvas>` (`AnsiText`) nodes emitted by `/mcp`
 * action commands (`ruledTextView`, `mcpNoteBlock`, `mcpOAuthBlock`, `mcpConnectingBlock`,
 * `mcpTestHintBlock`). 调用方应提供明确的 MCP 来源；没有角色的混排行存在同文歧义。
 */
export function postProcessMcpCanvasRow(row: string, targetWidth?: number): string {
	if (!enabled || !row || !/[a-zA-Z]/.test(row)) return row;
	const { body: workRow, tail: scrollTail } = stripTrailingScrollbar(row);
	const plain = workRow.replace(ANSI_RE, "");
	if (!MCP_CANVAS_FAST_RE.test(plain)) return row;

	const hasCmdHint = plain.includes("/mcp ") || plain.includes("/ssh ");
	const hasStatusPrefix = /\bStatus:\s*/.test(plain);
	let changed = false;

	const out = workRow.replace(ANSI_TOKEN_RE, (match, ansi: string | undefined, text: string | undefined) => {
		if (ansi !== undefined) return ansi;
		if (!text) return match;
		let cur = text;

		for (const [re, rep] of MCP_CANVAS_RULES) {
			if (re.test(cur)) {
				cur = cur.replace(re, rep);
				changed = true;
			}
			re.lastIndex = 0;
		}
		if (hasCmdHint && /^(\s*)Run\s+$/.test(cur)) {
			cur = cur.replace(/^(\s*)Run(\s+)$/, "$1运行$2");
			changed = true;
		}
		if (hasStatusPrefix) {
			if (/^(\s*)Status:\s*$/.test(cur)) {
				cur = cur.replace(/^(\s*)Status:\s*$/, "$1状态：");
				changed = true;
			} else if (/^(\s*)Status:\s*(Connected|Connecting|Not connected yet|connected|connecting|not connected)(\s*(?:[│┃║])?\s*)$/.test(cur)) {
				cur = cur.replace(
					/^(\s*)Status:\s*(Connected|Connecting|Not connected yet|connected|connecting|not connected)(\s*(?:[│┃║])?\s*)$/,
					(_m, pre: string, st: string, post: string) => `${pre}状态：${ownValue(MCP_STATUS_WORD_MAP, st) ?? st}${post}`,
				);
				changed = true;
			} else {
				const trimmed = cur.trim();
				const mcpStatusZh = ownValue(MCP_STATUS_WORD_MAP, trimmed);
				if (mcpStatusZh !== undefined) {
					cur = cur.replace(trimmed, mcpStatusZh);
					changed = true;
				}
			}
		}
		return cur;
	});

	return changed ? realignRowBorders(row, out + scrollTail, targetWidth) : row;
}
