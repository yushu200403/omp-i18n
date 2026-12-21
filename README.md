<div align="center">

# 🌏 omp-i18n-zh-cn

**面向 [oh-my-pi (`omp`)](https://github.com/can1357/oh-my-pi) 官方便携版二进制的零侵入简体中文 TUI 汉化插件**

[![Version](https://img.shields.io/badge/version-v0.6.2-0ea5e9?style=for-the-badge)](https://github.com/yushu200403/omp-i18n/releases)
[![Upstream](https://img.shields.io/badge/oh--my--pi-v19.8.4-6366f1?style=for-the-badge)](https://github.com/can1357/oh-my-pi)
[![Dict](https://img.shields.io/badge/词条-4%2C604%20条%20%2F%2018%20模块-10b981?style=for-the-badge)](#-覆盖范围)
[![Zero Patch](https://img.shields.io/badge/Zero--Patch-保留官方签名-f59e0b?style=for-the-badge)](#-核心亮点)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-64748b?style=for-the-badge)](#-快速开始)

[**效果预览**](#-效果预览) · [**快速开始**](#-快速开始) · [**运行指令**](#-运行时控制-zh) · [**配套插件**](#-配套插件生态) · [**技术细节**](#-技术细节) · [**更新记录**](CHANGELOG.md) · [**常见问题**](#-常见问题)

</div>

---

## ✨ 效果预览

<table>
  <tr>
    <td align="center">
      <img src="img/example1.png" alt="欢迎页提示与斜杠指令弹层汉化效果" width="100%" />
      <br />
      <sub><b>欢迎页与 <code>/</code> 指令弹层</b> — 保留原始指令名，动态展示中文功能说明（如 <code>修改模型。当前模型：…</code>）</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="img/example2.png" alt="settings 设置面板汉化效果" width="100%" />
      <br />
      <sub><b><code>/settings</code> 设置面板</b> — 页签、分组、标签、开关/枚举值、设置说明与底部快捷键提示全中文化</sub>
    </td>
  </tr>
  <tr>
    <td align="center">
      <img src="img/example3.png" alt="MCP 帮助与报告面板汉化效果" width="100%" />
      <br />
      <sub><b><code>/mcp</code> 帮助与报告面板</b> — CJK 双宽边框严格对齐，标题与子命令说明清晰易读</sub>
    </td>
  </tr>
</table>

---

## 💎 核心亮点

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🛡️ 零侵入 · 保留签名</h3>
      <p>完全不修改 <code>omp.exe</code> / <code>omp</code> 二进制，100% 保留官方 Authenticode 数字签名与校验；升级 <code>omp</code> 后无需重打补丁。</p>
    </td>
    <td width="33%" valign="top">
      <h3>📐 边框像素级对齐</h3>
      <p>在 Painter 计算宽度与换行<b>之前</b>完成翻译，复用宿主机原生 <code>visibleWidth()</code>，并对硬编码壳层做 ANSI 安全逐格重对齐。</p>
    </td>
    <td width="33%" valign="top">
      <h3>🔒 结构化内容保护</h3>
      <p>命令标识与原始输入不参与翻译；明确标记的代码、diff、JSON 与正文子树直接透传。混排字符串仍保留现有汉化覆盖，具体保真限制见下方说明。</p>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <h3>⚡ 4,604 条源词条</h3>
      <p>拆分 18 个模块化词典，叠加动态模板与角色级后处理，覆盖弹层、面板、工作态控件、报错与通知。源词条数包含品牌、单位和命令等保留原文项，不等于有效中文译文数或运行期覆盖率。</p>
    </td>
    <td width="33%" valign="top">
      <h3>🎛️ 运行时秒级切换</h3>
      <p>内置 <code>/zh</code> 指令支持实时开关、热重载词典、采集并导出未翻译文案，搭配个人覆盖文件 <code>zh-CN.override.json</code>。</p>
    </td>
    <td width="33%" valign="top">
      <h3>🔄 fail-open 兼容</h3>
      <p>未匹配文案保留原文；词典重载失败时保留旧词典并报告原因，宿主渲染接口不可用时在 <code>/zh status</code> 中显示诊断。上游接口变化仍需兼容性验证。</p>
    </td>
  </tr>
</table>

---

## 🚀 快速开始

### 方式一：一键安装（免装 Git，自动安装 `omp` 与三大插件）

**Windows PowerShell**

```powershell
powershell -Command "irm https://raw.githubusercontent.com/yushu200403/omp-i18n/master/scripts/install.ps1 | iex"
```

**Linux / macOS**

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/yushu200403/omp-i18n/master/scripts/install.sh)
```

> [!IMPORTANT]
> 该脚本托管在本仓库（GitHub Raw），**不包含任何真实密钥或私人 CDN**，且绝不会覆盖你已有的 `models.yml` / `config.yml` / `.env`。
>
> 当 `~/.omp/agent/models.yml` 不存在时，脚本会自动生成一份 **DeepSeek 官方 API 示例配置**（已配好 `baseUrl`、`compat`、上下文窗口、最大输出与价格参数，仅留空密钥占位 `DEEPSEEK_API_KEY`）。安装完成后请**自行打开 `~/.omp/agent/models.yml` 修改**——填入你自己的 API Key（或设置同名环境变量 `DEEPSEEK_API_KEY` / 更换其他提供商与模型），也可直接在 `omp` 中运行 `/login`。
>
> 脚本会通过镜像源故障转移安装最新版 `omp`（若未安装）以及 `omp-i18n-zh-cn`、`omp-hide-update-notice`、`omp-zh-title` 至 `~/.omp/local-plugins/` 并自动挂载；重复运行即可更新插件。如需指定下载镜像，可先设置环境变量 `OMP_GH_MIRROR`。

---

### 方式二：手动安装 / 临时试用

**永久挂载为本地插件**

```powershell
# 1. 克隆仓库
git clone https://github.com/yushu200403/omp-i18n.git

# 2. 挂载到 omp（Windows / Linux / macOS 通用）
omp plugin link ./omp-i18n
```

**免安装临时加载（先体验再决定）**

```powershell
# Windows PowerShell
omp -e C:\path\to\omp-i18n\src\index.ts

# macOS / Linux
omp -e /path/to/omp-i18n/src/index.ts
```

> [!TIP]
> `--plugin-dir` 仅识别 Agent Plugins 格式（skills/MCP/commands），不会加载 `package.json` 中的 `omp.extensions`；请使用 `omp -e` 或 `omp plugin link`。

**卸载 / 停用**

```powershell
omp plugin uninstall omp-i18n-zh-cn
```

---

### 🎛️ 运行时控制 `/zh`

进入 `omp` 后可直接输入以下命令，无需重启：

| 指令 | 功能说明 |
| :--- | :--- |
| `/zh` 或 `/zh status` | 查看汉化开关、词典与拦截数量、加载错误及采集容量诊断 |
| `/zh on` | 开启简体中文汉化（持久化到 `~/.omp/i18n.json`） |
| `/zh off` | 关闭汉化、恢复英文原版界面（持久化） |
| `/zh reload` | 事务式重载词典与用户覆盖；加载失败保留旧词典并提示原因 |
| `/zh record` / `/zh record off` | 开启或关闭运行期未翻译文案采集，最多保留 5,000 条不同文案 |
| `/zh dump` | 原子导出全部已采集文案到 `~/.omp/i18n/untranslated.json`；写入失败保留缓存，无新记录时不覆盖旧文件 |

配置持久化采用同目录临时文件替换。保存失败时会明确提示“仅当前会话生效”，不会静默覆盖损坏的配置。采集容量耗尽时，状态和导出提示会报告未收录次数；采集文件不代表完整运行覆盖率。

### ✍️ 自定义翻译覆盖

创建 `~/.omp/i18n/zh-CN.override.json` 并写入非空字符串键值即可覆盖默认译文，保存后执行 `/zh reload` 生效。含 `{key:...}` / `{tap:...}` 等占位符的 Tip 也按覆盖词典重新编译，请保留原占位符、链接和命令标识：

```json
{
  "Open settings menu": "打开设置面板",
  "New Session": "新会话"
}
```

---

## 🧩 配套插件生态

可与本插件配合使用（一键安装脚本会默认全部安装）：

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🔇 <a href="https://github.com/yushu200403/omp-hide-update-notice">omp-hide-update-notice</a> <code>v0.1.2</code></h3>
      <p><b>仅隐藏更新提示</b>（<code>Update Available</code> 弹窗与欢迎页 <code>→ vX.Y.Z</code> 徽标），<b>不修改</b>官方更新检查、自动更新设置或 <code>omp update</code> 行为。</p>
      <p>控制指令：<code>/hide-update on | off | welcome on | welcome off | status</code></p>
    </td>
    <td width="50%" valign="top">
      <h3>🏷️ <a href="https://github.com/yushu200403/omp-zh-title">omp-zh-title</a> <code>v0.2.1</code></h3>
      <p>微调后台总结提示词，让 <b>AI 生成的会话标题与记忆提取/整理</b>使用简体中文（保留 <code>fork</code> 模式、图标、提示缓存与 <code>evidence</code> 原文约束；<code>recap</code> 输出保持原样）。</p>
      <p>控制指令：<code>/zh-title on | off | status</code></p>
    </td>
  </tr>
</table>

---

## 🔬 技术细节

> 以下内容面向想了解实现原理、覆盖边界或参与词典维护的开发者。

### 零侵入工作原理

插件完全运行在 `oh-my-pi` 官方扩展机制内，在渲染阶段对 `@oh-my-pi/pi-tui/term/paint` 进行轻量拦截：

```mermaid
flowchart LR
    A["UiNode 树"] --> B{"安全过滤<br/>跳过代码 / diff / 正文 / 指令名"}
    B -- "受保护节点" --> C["原样透传渲染"]
    B -- "UI 壳层节点" --> D["前置翻译 props()<br/>词典 + 动态模板"]
    D --> E["宿主机原生 Painter<br/>visibleWidth / wrap / padTo"]
    E --> F["ANSI 安全后处理<br/>硬编码壳层 / 裸 AnsiText / 边框重对齐"]
    F --> G["终端输出"]
```

- 通过 `Proxy` 代理 `props()` / `children()`，节点方法绑定真实对象，并还原焦点、悬停和点击命中的节点身份。
- **指令本体**（如 `/model`、`/copy`、`/undo`）与说明分别处理；控件原始值不替换为中文，显示值单独提供。
- 选项、页签、标题和状态等低风险文案优先保证汉化覆盖率；普通选项标签默认尝试翻译，自动补全中的命令与路径标签保持原样。
- 模型中心的内置侧栏分类在宽度计算前汉化，选中与未选中状态使用同一显示译文；供应商名称、模型 ID 和控件原值不变。
- 硬编码界面后处理发生溢出时，只截断当前单元格并保持边框对齐，不因某格放不下译文而把整行恢复为英文。
- 插件运行时只写入 `~/.omp/i18n.json` 和自身采集导出文件，不修改 `config.yml`、原始消息、工具执行或更新逻辑。安装器另会安装文件并配置 PATH。

### 混排内容的保真限制

优先在拼接前翻译可确认来源的显示字段：助手本轮用量，以及请求状态的状态头、时间线和重试标签。提供商、模型、主机、请求 ID 和重试原因不送入通用词典；原始节点与数据保持不变。普通助手根不再对已迁移的请求与用量类别进行混排行猜测替换；含已结算请求标记的助手根仍保留原请求后处理，避免丢失该标记的汉化覆盖。

工具标题、内部思考/错误提示、已结算请求标记及部分界面仍依赖后处理。宿主已将标签与助手正文、stdout、会话标题等动态数据直接拼成同一字符串时，插件缺少可靠的来源标记；正文恰好类似 `Error:`、`Cancelled` 等状态文案时仍可能被误译。前置代理与结构化节点保护缩小了风险范围，但没有完全消除父级混排后处理的歧义。

彻底消除剩余歧义且不降低覆盖，需要宿主提供内部标签的格式化接口或语言表、分离的标题/状态/正文节点，或带来源类型和范围的渲染片段（如 `界面标签`、`命令输出`、`助手正文`）。在这些接口可用前，不将混排正文保真宣称为已解决；需要绝对原文显示时可用 `/zh off`。

### 覆盖范围

| 模块 | 已汉化内容 |
| :--- | :--- |
| **斜杠指令弹层 (`/`)** | 全部内建指令右侧功能说明、动态状态文案（如 `修改模型。当前模型：…`）、子命令说明与参数提示 |
| **输入框快捷补全 (`#`)** | 7 项快捷动作（复制当前行/整个提示词、撤销、光标跳转等）及 `#N` 的 GitHub PR/Issue 描述（保留 `/copy` 等指令本体） |
| **设置面板 (`/settings`)** | 全部页签、分组标题、设置项标签、说明文本、警告提示、开关/枚举值、空态与底部快捷键指引 |
| **模型中心 (`/model`)** | 侧栏 `全部模型` / `角色` / `最近使用`、`全部可用模型`、顶部 `类型：` / `角色：` 筛选栏、子代理角色标签、思维链层级（`关/最低/低/中/高/超高/最高/Ultra`） |
| **子代理中心 (`Alt+A`)** | 标题（`子代理中心`）、花名册/平铺/按父级视图、用量/已统计/已计时指标、空态说明与操作指引 |
| **会话与报告页** | `/resume` 恢复页、`/memory` 全部面板标题与状态、`/ssh` & `/mcp` 报告与裸 `AnsiText` 操作提示/OAuth 引导、`/advisor` & `/jobs` 报告、`New Session` / `New session` |
| **自动研究 (`autoresearch`)** | 仪表盘小部件、展开卡片与全屏浮层、表格列头与状态（保留固定列宽对齐）、实验工具卡片与 Git/会话通知 |
| **AI 工作态与队列** | `Read`/`Write`/`Edit`/`Execute`/`Bash`/`Grep`/`Find`/`Glob`/`Web Search` 等工具标题与底栏、`Working…`/`Retrying…`、报错说明、`tok this turn`、`※ 回顾：`、终端排队带（`引导`/`返回结果后`/`排队中` 与 `Alt+↑` 编辑提示） |
| **欢迎页与更新通知** | Tip 正文（保留 `{key:...}`、`[NEW]` 与链接）、`Update Available` 与更新进度、`What's New` 更新摘要 |

### 暂不覆盖范围

- 非 TUI 的纯 CLI 输出（如 `omp --help`、`omp config`、进程启动早期报错）
- **Tern 原生桌面窗口中不经 `term/paint` 绘制的少量纯 TSP 原生组件**（例如部分原生胶囊徽章）
- `recap` 的 AI 生成正文（按需保持官方原样，仅汉化界面上的 `※ recap:` 标签）
- 代码块、diff、JSON、Markdown 正文、命令输出与 LLM 回复内容不属于翻译目标；混排渲染结果仍存在上文说明的误判风险

### 目录结构

```text
omp-i18n/
├─ package.json                # OMP 插件清单（omp.extensions -> ./src/index.ts）
├─ AGENTS.md                   # 项目协作约定与验证、发布要求
├─ CHANGELOG.md                # 面向用户的版本变更记录
├─ img/                        # README 预览截图（example1~3.png）
├─ src/
│  ├─ index.ts                 # 插件入口与宿主单例模块注入
│  ├─ runtime.ts               # /zh 指令、诊断、原子配置与完整采集导出
│  ├─ hook.ts                  # @oh-my-pi/pi-tui/term/paint 拦截器与安全白/黑名单
│  └─ translator.ts            # 词典引擎、动态模板、裸 AnsiText 后处理与边框重对齐
├─ dicts/
│  └─ zh-CN/                   # 18 个词典模块（4,604 个源键，含合法保留原文项）
├─ extracted/                  # 从上游源码提取的原始英文词条
└─ scripts/
   ├─ install.ps1              # Windows 一键安装脚本（无密钥；缺失时写入 DeepSeek 示例 models.yml）
   ├─ install.sh               # Linux / macOS 一键安装脚本（无密钥；缺失时写入 DeepSeek 示例 models.yml）
   ├─ check-dictionaries.ts    # 词典结构、重复键、占位符与字面量保真门禁
   └─ extract-strings.ts       # 零依赖上游词条提取脚本
```

### 跟随上游版本更新词典

```powershell
# 1. 拉取新版 oh-my-pi 源码（例如 v19.9.0）
git clone --depth 1 --branch v19.9.0 https://github.com/can1357/oh-my-pi.git oh-my-pi-src

# 2. 重新提取英文词条
bun scripts/extract-strings.ts ./oh-my-pi-src ./extracted

# 3. 补译新增词条后校验结构、重复键、占位符与字面量
bun run check

# 4. 运行翻译、渲染边界、运行控制、安装失败恢复与门禁的定向回归测试
bun run test
```

静态扫描的词典命中率只描述已抽取字符串，不是实际界面覆盖率。动态模板输出不截断；缺少必需上游路径或发现真实缺失时，审计脚本应以非零状态退出。恒等映射和大小写语义歧义分别报告，不把合法品牌、单位或命令当成漏译。

---

## ❓ 常见问题

<details>
<summary><b>1. 使用本插件会修改 omp.exe 或影响官方更新吗？</b></summary>
<p>不会。插件只通过官方扩展 API 与渲染层拦截工作，<code>omp.exe</code> 本体与 Authenticode 数字签名完全不受影响。运行 <code>omp update</code> 后无需重打任何补丁。</p>
</details>

<details>
<summary><b>2. 汉化后边框错位怎么办？</b></summary>
<p>本插件在翻译后由宿主机原生 <code>visibleWidth()</code> 统一计算宽度，并在后处理阶段对 <code>│</code>/<code>┬</code>/<code>┴</code>/<code>┼</code>/<code>╮</code>/<code>╯</code>/<code>┤</code> 执行逐格重对齐。如果个别终端字体存在非标准东亚宽度，建议将终端字体切换为等宽 Nerd Font（或等宽中文编程字体）。</p>
</details>

<details>
<summary><b>3. 如何反馈漏译或自己快速补充翻译？</b></summary>
<p>在 <code>omp</code> 中执行 <code>/zh record</code> 开始采集，逛完界面后执行 <code>/zh dump</code> 导出 <code>~/.omp/i18n/untranslated.json</code>，把想要修改的条目填入 <code>~/.omp/i18n/zh-CN.override.json</code> 后执行 <code>/zh reload</code> 即可立即生效。</p>
</details>

<details>
<summary><b>4. 如何查看当前安装的插件版本与健康状态？</b></summary>
<p>在终端执行 <code>omp plugin list</code> 或 <code>omp plugin doctor</code>，即可查看插件版本、链接路径与加载状态。</p>
</details>

---

<div align="center">
  <sub>基于 <b>oh-my-pi</b> <code>v19.8.4</code> 基准构建与验证 · 如有漏译欢迎提交 Issue / PR</sub>
</div>
