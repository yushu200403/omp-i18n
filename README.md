# omp-i18n-zh-cn

面向 [oh-my-pi (`omp`)](https://github.com/can1357/oh-my-pi) 官方**便携版可执行文件**（`omp.exe`、`omp`）的**零侵入简体中文 TUI 汉化插件**。

- **不修改官方二进制**：完全保留 `omp.exe` 的 Stencil Labs Authenticode 数字签名与官方校验。
- **不破坏功能与数据**：仅在 `UiNode` 渲染前汉化 UI 壳层文案；命令名、参数、快捷键、代码、diff、JSON、用户输入与 AI 回复均原样保留。
- **无双宽字符排版错位**：汉化发生在 `@oh-my-pi/pi-tui/term/paint` Painter 执行**之前**，由宿主机自身的 `visibleWidth()` / `wrap()` / `truncate()` / `padTo()` 计算中文宽度与边框对齐；对 Painter 内部硬编码的少量壳层文本也做了 ANSI 安全回填与边框重对齐。
- **随官方更新自动保留**：使用 `omp -e` 临时加载或 `omp plugin link` 永久挂载，`omp update` 后无需重打二进制补丁。

## 效果预览

**欢迎页提示与 `/` 斜杠指令弹层**（保留指令本体，右侧动态显示当前模型等中文说明）

![欢迎页提示与斜杠指令弹层](img/example1.png)

**`/settings` 设置面板**（页签、分组、设置项标签、枚举/开关值、说明与底部操作指引）

![设置面板汉化效果](img/example2.png)

**`/mcp` 帮助与报告面板**（边框对齐、标题与子命令中文说明）

![MCP 帮助与报告面板](img/example3.png)

## 适用版本与覆盖范围

- 当前词典提取基准：`can1357/oh-my-pi` **`v19.8.4`**（**4,234 条原始词条 / 4,029 条去重生效**，分 17 个 JSON 模块存放在 `dicts/zh-CN/`）。
- 覆盖内容：
  - 内建斜杠指令（`/` 弹层）右侧功能说明（含动态状态 `<功能>。当前状态：<动态值>`，保留原始命令名）、子命令说明、参数提示
  - `/settings` 设置面板页签、分组标题、设置项标签、设置说明、警告提示、开关/枚举值、空态与底部快捷键提示
  - `/model` 模型选择页（`全部可用模型`、顶部 `类型：` / `角色：` 筛选栏 `全部/对话/微型/图像/语音合成/语音识别/搜索/评审/嵌入向量/重排/视频`、角色标签/芯片、精准思维链等级 `关/最低/低/中/高/超高/最高/Ultra`）、`Alt+A` 子代理中心（含用量统计/已统计/空态说明/活动流）、`/resume` 会话恢复页、`/ssh` & `/mcp` 报告与帮助
  - 输入框右侧提示、灰字状态提示（如 `默认模型：`）、欢迎页 Tip 提示与更新状态文案（完整保留 `{key:...}`、`[NEW]` 与链接）
  - 通用 TUI 壳层（菜单、选择器、卡片、弹窗、按钮、Toast、状态栏、标签页等）
  - AI 工作态控件与报错：`Read`/`Write`/`Edit`/`Execute`/`Bash`/`Grep`/`Find`/`Glob`/`Web Search` 等工具标题、分隔栏（`输出`/`详情`/`参数`/`回答`/`来源`/`元数据`）、底栏（`已用时`/`退出码`/`流式输出中`）、折叠/展开提示、实时 `Working…`/`Retrying…`（保留原生流光动画）、`F5 重试`、错误横幅及常见模型/API 报错中文说明（代码、diff、命令输出原样保留）
  - 正文上下元信息注释：`tok this turn`（`Token 本轮`）、`Thinking · toks/s`、请求重试状态行、恢复提示、`Cache miss`、`Served …` 与中止状态（回复正文原样保留）
  - 单框与分栏边框 ANSI 安全逐格重对齐与超长截断
  - 动态数字/版本/状态模板（如 `→ v19.8.5 updating…`、`3 matching settings`、`Loading models…`）
- 暂不覆盖范围：
  - 非 TUI 的 CLI 输出（如 `omp --help`、`omp config`、启动早期报错）
  - Tern 原生终端协议（TSP）直连渲染模式（仅终端后端走 `term/paint`）
  - 上游后续新版本新增或改动文案会安全回退为英文，不会报错

## 安装与使用

### 方式一：临时加载（推荐先试）

```powershell
# Windows PowerShell
omp -e C:\Users\yushu\Documents\FullRepo\omp-i18n\src\index.ts
```

```bash
# macOS / Linux
omp -e /path/to/omp-i18n/src/index.ts
```

### 方式二：永久挂载为本地插件

```powershell
omp plugin link C:\Users\yushu\Documents\FullRepo\omp-i18n
```

> 说明：`--plugin-dir` 仅用于 Agent Plugins 格式（skills/MCP/commands），不会加载 `package.json` 中的 `omp.extensions`；请使用 `omp -e` 或 `omp plugin link`。

如需卸载/停用：

```powershell
omp plugin uninstall omp-i18n-zh-cn
```

### 运行时指令 `/zh`

进入 `omp` 后可直接控制汉化插件：

| 指令 | 作用 |
| :--- | :--- |
| `/zh` 或 `/zh status` | 查看汉化开关状态、词典条数、已拦截 kind/role 数量 |
| `/zh on` | 开启简体中文汉化（持久化到 `~/.omp/i18n.json`） |
| `/zh off` | 关闭汉化、恢复英文原版界面（持久化） |
| `/zh reload` | 热重载 `dicts/zh-CN/*.json` 与用户覆盖词典 |
| `/zh record` / `/zh record off` | 开启/关闭未翻译文案采集 |
| `/zh dump` | 将运行期间采集到的未翻译文案导出到 `~/.omp/i18n/untranslated.json` |

### 自定义翻译覆盖

可以在 `~/.omp/i18n/zh-CN.override.json` 中写入任意键值覆盖默认翻译（保存后执行 `/zh reload` 生效）：

```json
{
  "Open settings menu": "打开设置面板"
}
```

## 目录结构

```text
omp-i18n/
├─ package.json                # OMP 插件清单（omp.extensions -> ./src/index.ts）
├─ src/
│  ├─ index.ts                 # 插件入口与 /zh 控制指令
│  ├─ hook.ts                  # 运行时 pi-tui/term/paint Painter 劫持器与安全白/黑名单
│  └─ translator.ts            # 词典加载、精确匹配、动态模板与 ANSI 安全边框对齐
├─ dicts/
│  └─ zh-CN/                   # 简体中文模块化词典
├─ extracted/                  # 从上游源码提取的原始英文词条（用于对比与更新）
└─ scripts/
   └─ extract-strings.ts       # 零依赖上游词条提取脚本
```

## 跟随上游版本更新词典

```powershell
# 1. 拉取新版 oh-my-pi 源码（例如 v19.9.0）
git clone --depth 1 --branch v19.9.0 https://github.com/can1357/oh-my-pi.git oh-my-pi-src

# 2. 重新提取英文词条
bun scripts/extract-strings.ts ./oh-my-pi-src ./extracted

# 3. 补译新增词条到 dicts/zh-CN/*.json 后校验 JSON
bun run check
```
