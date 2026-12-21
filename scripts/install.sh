#!/usr/bin/env bash
# ============================================================================
#  Oh My Pi (omp) public one-shot install + plugins script (Linux / macOS)
#  Route: Node.js -> npm install Bun -> `bun install -g @oh-my-pi/pi-coding-agent`
#  No private CDN and NO API keys. If ~/.omp/agent/models.yml does not exist
#  yet, a DeepSeek official API example is written WITHOUT a key (existing
#  models.yml / config.yml / .env are never modified). Open
#  ~/.omp/agent/models.yml to fill in your own API key or switch models
#  (or run `/login` inside omp).
#  Plugins: downloaded from GitHub tarballs via mirror failover (no git required),
#    extracted to ~/.omp/local-plugins/<repo>, and mounted via `omp plugin link`:
#    - yushu200403/omp-i18n               (简体中文 TUI 汉化)
#    - yushu200403/omp-hide-update-notice (仅屏蔽 Update Available 提示)
#    - yushu200403/omp-zh-title           (简体中文会话标题与记忆)
#  Usage:
#    install.sh                 install omp (if needed) + companion plugins
#    install.sh --skip-install  only install/update companion plugins
#    install.sh --skip-plugins  skip installing/updating companion plugins
#    install.sh --force-install reinstall omp even if present
#  Env (optional):
#    OMP_GH_MIRROR   optional preferred GitHub mirror prefix for downloads
#    NPM_REGISTRY    optional npm registry (default: https://registry.npmmirror.com)
# ============================================================================
set -euo pipefail

# ----------------------------- colored output -------------------------------
if [ -t 1 ] && [ "${TERM:-}" != "dumb" ] && command -v tput >/dev/null 2>&1; then
  C_RESET=$(tput sgr0); C_BOLD=$(tput bold)
  C_INFO=$(tput setaf 6); C_OK=$(tput setaf 2); C_WARN=$(tput setaf 3); C_ERR=$(tput setaf 1)
else
  C_RESET=""; C_BOLD=""; C_INFO=""; C_OK=""; C_WARN=""; C_ERR=""
fi
info() { printf "%s%s==>%s %s\n" "$C_BOLD" "$C_INFO" "$C_RESET" "$1"; }
ok()   { printf "%s%s ✔ %s%s\n" "$C_OK" "$C_BOLD" "$1" "$C_RESET"; }
warn() { printf "%s%s ⚠ %s%s\n" "$C_WARN" "$C_BOLD" "$1" "$C_RESET"; }
err()  { printf "%s%s ✘ %s%s\n" "$C_ERR" "$C_BOLD" "$1" "$C_RESET" >&2; }
die()  { err "$1"; exit 1; }

trap 'err "脚本在第 ${LINENO} 行执行失败，请检查上方输出。"' ERR

# ----------------------------- argument parsing ------------------------------
SKIP_INSTALL=0; SKIP_PLUGINS=0; FORCE_INSTALL=0
for arg in "$@"; do
  case "$arg" in
    --skip-install)  SKIP_INSTALL=1 ;;
    --skip-plugins)  SKIP_PLUGINS=1 ;;
    --force-install) FORCE_INSTALL=1 ;;
    -h|--help)
      echo "用法: install.sh [--skip-install] [--skip-plugins] [--force-install]"
      echo "  --skip-install   只安装/更新配套插件，跳过 node/bun/omp 安装"
      echo "  --skip-plugins   跳过配套插件（汉化/屏蔽更新提示/中文标题）安装"
      echo "  --force-install  omp 已安装也强制重装"
      exit 0 ;;
    *) die "未知参数: $arg（用 --help 查看用法）" ;;
  esac
done

info "Oh My Pi 公开一键安装脚本启动（安装 omp 与配套插件；仅在缺失时写入无密钥的 DeepSeek 示例 models.yml）"

# --------------------------- 0. prerequisites -------------------------------
command -v curl >/dev/null 2>&1 || die "缺少 curl，请先安装：apt install curl / brew install curl"
ok "curl 可用"

SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

AGENT_DIR="${HOME}/.omp/agent"
MODELS_YML="${AGENT_DIR}/models.yml"
MODELS_YAML="${AGENT_DIR}/models.yaml"
PLUGIN_BASE="${HOME}/.omp/local-plugins"
PLUGIN_LINKS="${HOME}/.omp/plugins/node_modules"

# --------------------------- 1a. Node.js (optional) --------------------------
install_node() {
  info "未检测到 Node.js，尝试通过系统包管理器安装..."
  if [ "$(uname -s)" = "Darwin" ]; then
    command -v brew >/dev/null 2>&1 || { err "缺少 Node.js 和 Homebrew，请先安装 Node.js（https://nodejs.org）或 Homebrew。"; return 1; }
    brew install node || { err "Homebrew 安装 Node.js 失败"; return 1; }
  elif command -v apt-get >/dev/null 2>&1; then
    $SUDO apt-get install -y nodejs npm || { err "apt 安装 Node.js 失败"; return 1; }
  elif command -v dnf >/dev/null 2>&1; then
    $SUDO dnf install -y nodejs npm || { err "dnf 安装 Node.js 失败"; return 1; }
  elif command -v yum >/dev/null 2>&1; then
    $SUDO yum install -y nodejs npm || { err "yum 安装 Node.js 失败"; return 1; }
  elif command -v pacman >/dev/null 2>&1; then
    $SUDO pacman -Sy --noconfirm nodejs npm || { err "pacman 安装 Node.js 失败"; return 1; }
  elif command -v apk >/dev/null 2>&1; then
    $SUDO apk add --no-progress nodejs npm || { err "apk 安装 Node.js 失败"; return 1; }
  else
    err "未识别的包管理器，请手动安装 Node.js（https://nodejs.org）"
    return 1
  fi
  return 0
}

if [ "$SKIP_INSTALL" -eq 1 ]; then
  warn "按参数要求跳过 omp 安装步骤"
else
  if command -v node >/dev/null 2>&1; then
    ok "Node.js 已安装: $(node --version)"
  else
    install_node && ok "Node.js 安装完成: $(node --version 2>/dev/null || echo '')" \
      || warn "Node.js 未就绪——不阻塞后续步骤（若已安装 Bun 可直接继续）"
  fi
fi

# --------------------------- 1b. Bun (via npm) -------------------------------
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"
if [ "$SKIP_INSTALL" -eq 0 ]; then
  if command -v bun >/dev/null 2>&1; then
    ok "Bun 已安装: $(bun --version)"
  else
    command -v npm >/dev/null 2>&1 \
      || die "未检测到 npm（Bun 由 npm 安装）。请先安装 Node.js 或 Bun 后重跑本脚本"
    info "通过 npm 安装 Bun（registry: $NPM_REGISTRY）..."
    export PATH="$(npm config get prefix)/bin:${PATH}"
    npm install -g bun --registry="$NPM_REGISTRY" \
      || $SUDO npm install -g bun --registry="$NPM_REGISTRY" \
      || die "npm 安装 Bun 失败。可手动执行: npm install -g bun --registry=$NPM_REGISTRY"
    command -v bun >/dev/null 2>&1 || die "Bun 安装后仍不可用，请重开终端后重跑本脚本"
    ok "Bun 就绪: $(bun --version)"
  fi
fi

# --------------------------- 1c. omp via bun ---------------------------------
OMP_PKG="@oh-my-pi/pi-coding-agent"

upgrade_bun_latest() {
  command -v bun >/dev/null 2>&1 || { warn "bun 不可用，跳过 Bun 预升级"; return 0; }
  local before after
  before="$(bun --version 2>/dev/null || echo 0)"
  info "更新 omp 前先升级 Bun（镜像源: $NPM_REGISTRY）..."
  if command -v npm >/dev/null 2>&1; then
    export PATH="$(npm config get prefix)/bin:${PATH}"
    npm install -g bun@latest --registry="$NPM_REGISTRY" \
      || $SUDO npm install -g bun@latest --registry="$NPM_REGISTRY" \
      || warn "npm 升级 Bun 失败，继续用当前 Bun ($before) 更新 omp"
  else
    bun upgrade 2>/dev/null || warn "npm 不可用且 bun upgrade 失败，继续用当前 Bun ($before)"
  fi
  hash -r 2>/dev/null || true
  after="$(bun --version 2>/dev/null || echo 0)"
  if [ "$after" = "$before" ]; then
    ok "Bun 仍为 $after（已是最新或升级失败）"
  else
    ok "Bun 已升级: $before → $after"
  fi
}

ensure_bun_paths() {
  export BUN_INSTALL="${HOME}/.bun"
  case ":${PATH}:" in *":${BUN_INSTALL}/bin:"*) ;; *) export PATH="${BUN_INSTALL}/bin:${PATH}" ;; esac
  local rcfile
  local shell_name="${SHELL:-}"
  case "${shell_name##*/}" in
    zsh) rcfile="${HOME}/.zshrc" ;;
    bash)
      if [ "$(uname -s)" = "Darwin" ]; then rcfile="${HOME}/.bash_profile"; else rcfile="${HOME}/.bashrc"; fi ;;
    *) warn "无法确定当前 shell 的启动文件，请自行将 ~/.bun/bin 加入 PATH"; return 0 ;;
  esac
  if ! grep -qs '/.bun/bin' "$rcfile"; then
    printf '\n# Bun 全局命令目录\nexport PATH="%s/.bun/bin:$PATH"\n' "${HOME}" >> "$rcfile" || return 1
    warn "已将 ~/.bun/bin 写入 ${rcfile}（新终端自动生效）"
  fi
}

if [ "$SKIP_INSTALL" -eq 0 ]; then
  if command -v omp >/dev/null 2>&1; then
    upgrade_bun_latest
  fi
  if command -v omp >/dev/null 2>&1 && [ "$FORCE_INSTALL" -ne 1 ]; then
    LOCAL_VER="$(omp --version 2>/dev/null | grep -oE '[0-9]+(\.[0-9]+)+' | head -n 1 || true)"
    LATEST_VER="$(npm view "$OMP_PKG" version --registry="$NPM_REGISTRY" 2>/dev/null | tr -d '[:space:]' || true)"
    if [ -n "$LATEST_VER" ] && [ -n "$LOCAL_VER" ] && [ "$LOCAL_VER" != "$LATEST_VER" ]; then
      warn "omp 本地版本 $LOCAL_VER，最新版本 $LATEST_VER → 升级"
      if omp update; then
        ok "omp update 执行完成"
      else
        warn "omp update 不可用，改用 bun 重装最新版..."
        NPM_CONFIG_REGISTRY="$NPM_REGISTRY" bun install -g "${OMP_PKG}@latest" \
          || die "升级失败。可手动执行: omp update 或 bun install -g ${OMP_PKG}@latest"
      fi
      NEW_VER="$(omp --version 2>/dev/null | grep -oE '[0-9]+(\.[0-9]+)+' | head -n 1 || true)"
      if [ "$NEW_VER" != "$LATEST_VER" ]; then
        warn "当前 $NEW_VER 仍未达到 $LATEST_VER，改用 bun 重装..."
        NPM_CONFIG_REGISTRY="$NPM_REGISTRY" bun install -g "${OMP_PKG}@latest" \
          || die "升级失败。可手动执行: bun install -g ${OMP_PKG}@latest"
      fi
      command -v omp >/dev/null 2>&1 || die "升级后 omp 仍不可用"
      ok "omp 升级完成: $(omp --version 2>/dev/null || echo '')"
    else
      if [ -z "$LATEST_VER" ]; then
        warn "无法查询最新版本，保留当前 omp：${LOCAL_VER:-未知版本}"
      else
        ok "omp 当前版本: ${LOCAL_VER:-未知版本}（发布版本: $LATEST_VER）"
      fi
    fi
  else
    info "通过 Bun 安装 omp（${OMP_PKG}，registry: $NPM_REGISTRY）..."
    ensure_bun_paths
    NPM_CONFIG_REGISTRY="$NPM_REGISTRY" bun install -g "$OMP_PKG" \
      || die "omp 安装失败。可手动执行: NPM_CONFIG_REGISTRY=$NPM_REGISTRY bun install -g ${OMP_PKG}"
    command -v omp >/dev/null 2>&1 || die "omp 安装后仍不可用，请重开终端后重跑本脚本"
    ok "omp 安装完成: $(omp --version 2>/dev/null || echo '')"
  fi
fi
command -v omp >/dev/null 2>&1 || die "未检测到 omp，请先安装 omp 或去掉 --skip-install。"

# --------------------------- 1d. Bun engine check ----------------------------
version_at_least() {
  local actual="$1" required="$2" a b i
  [[ "$actual" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 2
  [[ "$required" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 2
  for i in 1 2 3; do
    a="${actual%%.*}"; b="${required%%.*}"
    if [ "$((10#$a))" -gt "$((10#$b))" ]; then return 0; fi
    if [ "$((10#$a))" -lt "$((10#$b))" ]; then return 1; fi
    actual="${actual#*.}"; required="${required#*.}"
  done
  return 0
}
ensure_bun_for_omp() {
  command -v bun >/dev/null 2>&1 || { warn "bun 不可用，跳过 Bun 版本校验"; return 0; }
  local req bun_ver
  req="$(npm view "$OMP_PKG" engines.bun --registry="$NPM_REGISTRY" 2>/dev/null | head -n 1 | tr -d '[:space:]' || true)"
  if [ -z "$req" ] || [ "$req" = "undefined" ]; then
    ok "omp 未声明 Bun 版本要求，跳过校验"
    return 0
  fi
  while true; do
    case "$req" in
      ">="*) req="${req#>=}" ;;
      "^"*)  req="${req#^}" ;;
      "~"*)  req="${req#~}" ;;
      "v"*)  req="${req#v}" ;;
      ">"*)  req="${req#>}" ;;
      "="*)  req="${req#=}" ;;
      *) break ;;
    esac
  done
  bun_ver="$(bun --version 2>/dev/null || echo 0)"
  if ! [[ "$req" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$bun_ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    warn "无法可靠比较 Bun 版本要求：$req（当前 $bun_ver）"
    return 1
  fi
  if ! version_at_least "$bun_ver" "$req"; then
    warn "Bun $bun_ver 低于 omp 要求的 >= $req → 升级 Bun..."
    bun upgrade 2>/dev/null || true
    bun_ver="$(bun --version 2>/dev/null || echo 0)"
    if version_at_least "$bun_ver" "$req"; then
      ok "Bun 已升级: $bun_ver"
      return 0
    fi
    info "bun upgrade 未达标，改用 npm 升级 Bun（registry: $NPM_REGISTRY）..."
    export PATH="$(npm config get prefix)/bin:${PATH}"
    npm install -g bun@latest --registry="$NPM_REGISTRY" \
      || $SUDO npm install -g bun@latest --registry="$NPM_REGISTRY" \
      || { warn "npm 升级 Bun 失败。请手动执行: npm install -g bun@latest --registry=$NPM_REGISTRY"; return 1; }
    hash -r 2>/dev/null || true
    bun_ver="$(bun --version)" || return 1
    version_at_least "$bun_ver" "$req" || { warn "Bun 升级后仍不满足要求：$bun_ver < $req"; return 1; }
    ok "Bun 已升级: $bun_ver（omp 要求 >= $req）"
    return 0
  fi
  ok "Bun $bun_ver 满足 omp 要求（>= $req）"
}
ensure_bun_for_omp || warn "Bun 版本校验/升级未完成（不阻塞后续步骤；omp 若提示 Bun 过旧请手动升级）"

# --------------------------- 2. example models.yml (if missing) --------------
if [ -f "$MODELS_YML" ] || [ -f "$MODELS_YAML" ]; then
  ok "检测到已有 models.yml/models.yaml，保持不动"
else
  mkdir -p "$AGENT_DIR"
  cat > "$MODELS_YML" << 'EOF'
# Oh My Pi model configuration example (DeepSeek Official API)
# NO API key is included. Before using it, either:
#   1) Set the DEEPSEEK_API_KEY environment variable, OR
#   2) Replace DEEPSEEK_API_KEY below with your real sk-... API key, OR
#   3) Run /login inside omp.
# Get a key at: https://platform.deepseek.com/api_keys

providers:
  deepseek:
    baseUrl: https://api.deepseek.com
    api: openai-completions
    apiKey: DEEPSEEK_API_KEY
    compat:
      supportsDeveloperRole: false
      supportsReasoningEffort: true
      maxTokensField: max_tokens
      supportsToolChoice: false
      extraBody:
        thinking:
          type: enabled
      reasoningContentField: reasoning_content
      requiresReasoningContentForToolCalls: true
      requiresAssistantContentForToolCalls: true
    models:
      - id: deepseek-flash
        name: DeepSeek-V4.1-Flash (Official)
        reasoning: true
        input: [text, image]
        contextWindow: 1000000
        maxTokens: 384000
        cost:
          input: 0.30
          output: 1.20
          cacheRead: 0.006
          cacheWrite: 0
      - id: deepseek-v4-pro
        name: DeepSeek-V4-Pro (Official)
        reasoning: true
        input: [text]
        contextWindow: 1000000
        maxTokens: 384000
        cost:
          input: 1.32
          output: 3.96
          cacheRead: 0.044
          cacheWrite: 0
EOF
  ok "已写入 DeepSeek 官方 API 示例配置（不含密钥）: ${MODELS_YML}"
fi

# --------------------------- 3. install companion plugins --------------------
validate_plugin_package() {
  local runtime
  if command -v node >/dev/null 2>&1; then runtime=node
  elif command -v bun >/dev/null 2>&1; then runtime=bun
  else err "校验插件 package.json 需要 Node.js 或 Bun"; return 1; fi
  "$runtime" -e 'const fs=require("fs");try{const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));if(p.name!==process.argv[2])process.exit(1)}catch{process.exit(1)}' "$1/package.json" "$2"
}

install_omp_plugin() {
  local pkg="$1" owner_repo="$2" branch="$3" desc="$4"
  local repo_name="${owner_repo##*/}" dest_dir link_path target expected
  dest_dir="${PLUGIN_BASE}/${repo_name}"; link_path="${PLUGIN_LINKS}/${pkg}"
  if [ -L "$link_path" ]; then
    local raw_target
    raw_target="$(readlink "$link_path")" || { err "无法读取插件链接：$link_path"; return 1; }
    if [ -d "$link_path" ]; then
      target="$(cd "$(dirname "$link_path")" && cd "$raw_target" && pwd -P)" || { err "无法解析插件链接：$link_path"; return 1; }
      if [ -e "$target/.git" ]; then ok "插件 ${pkg} 链接到开发仓库，保持不动"; return 0; fi
      expected="$(cd "$dest_dir" 2>/dev/null && pwd -P)" || { err "无法解析插件安装目录：$dest_dir"; return 1; }
      if [ "$target" != "$expected" ]; then err "插件链接指向未知目录，保持不动：$target"; return 1; fi
    else
      warn "检测到悬空插件链接，将在安装后重建：$link_path -> $raw_target"
    fi
  elif [ -e "$link_path" ]; then
    err "插件挂载位置不是符号链接，保持不动：$link_path"; return 1
  fi
  if [ -e "$dest_dir/.git" ]; then ok "插件 ${pkg} 是开发仓库，保持不动"; return 0; fi
  if [ -L "$dest_dir" ] || { [ -e "$dest_dir" ] && ! validate_plugin_package "$dest_dir" "$pkg"; }; then
    err "插件目标不是可识别的已安装插件，保持不动：$dest_dir"; return 1
  fi
  local use_zip=0 ext=tar.gz
  if ! command -v tar >/dev/null 2>&1; then
    command -v unzip >/dev/null 2>&1 || { err "缺少 tar 或 unzip，无法安装 ${pkg}"; return 1; }
    use_zip=1; ext=zip
  fi
  mkdir -p "$PLUGIN_BASE" || return 1
  local work tmp_arc tmp_ext inner d m url name fetched=0 had_old=0 switched=0
  work="$(mktemp -d "${PLUGIN_BASE}/.${repo_name}.XXXXXX")" || return 1
  tmp_arc="${work}/archive.${ext}"; tmp_ext="${work}/extract"
  local direct_url="https://github.com/${owner_repo}/archive/refs/heads/${branch}.${ext}" mirrors=()
  if [ -n "${OMP_GH_MIRROR:-}" ]; then mirrors+=("${OMP_GH_MIRROR%/}"); fi
  mirrors+=("https://gh-proxy.com" "https://gh-proxy.org" "https://v4.gh-proxy.org" "https://cdn.gh-proxy.org" "https://axisnow.gh-proxy.org" "")
  info "安装/更新插件: ${pkg}（${desc}）..."
  for m in "${mirrors[@]}"; do
    name="${m:-GitHub 直连}"; url="${direct_url}"; [ -z "$m" ] || url="${m}/${direct_url}"
    if ! rm -rf "$tmp_ext" || ! mkdir "$tmp_ext"; then rm -rf "$work"; return 1; fi
    if curl -fsSL --connect-timeout 15 --max-time 60 -A "omp-i18n-installer/1.0" "$url" -o "$tmp_arc" 2>/dev/null && [ "$(wc -c < "$tmp_arc")" -ge 1024 ]; then
      if { [ "$use_zip" -eq 1 ] && unzip -qo "$tmp_arc" -d "$tmp_ext" >/dev/null 2>&1; } || { [ "$use_zip" -eq 0 ] && tar -xzf "$tmp_arc" -C "$tmp_ext" 2>/dev/null; }; then
        inner=""
        for d in "$tmp_ext"/*; do
          if [ -n "$inner" ] || [ ! -d "$d" ] || [ -L "$d" ]; then inner=""; break; fi
          inner="$d"
        done
        if [ -n "$inner" ] && validate_plugin_package "$inner" "$pkg"; then fetched=1; break; fi
      fi
    fi
    warn "插件 ${pkg} 经由 ${name} 下载或校验失败，尝试下一镜像"
  done
  if [ "$fetched" -ne 1 ]; then rm -rf "$work"; err "插件 ${pkg} 所有来源均失败，已有目录未修改"; return 1; fi
  if [ -e "$dest_dir" ]; then
    if ! mv "$dest_dir" "$work/previous"; then rm -rf "$work"; err "无法备份插件 ${pkg}"; return 1; fi
    had_old=1
  fi
  if mv "$inner" "$dest_dir"; then
    switched=1
    if omp plugin link "$dest_dir"; then
      rm -rf "$work" || warn "插件已挂载，备份清理未完成：$work"
      ok "已挂载插件 ${pkg} -> ${dest_dir}"; return 0
    fi
  fi
  err "插件 ${pkg} 切换或挂载失败，正在恢复"
  if [ "$switched" -eq 1 ] && ! rm -rf "$dest_dir"; then err "无法清理失败插件，备份保留于 $work/previous"; return 1; fi
  if [ "$had_old" -eq 1 ]; then
    if ! mv "$work/previous" "$dest_dir"; then err "无法恢复插件，备份保留于 $work/previous"; return 1; fi
    omp plugin link "$dest_dir" || err "旧插件目录已恢复，但重新挂载失败：$dest_dir"
  elif [ -L "$link_path" ]; then
    local failed_target failed_expected
    failed_target="$(readlink "$link_path" 2>/dev/null || true)"
    failed_expected="$(cd "$dest_dir" 2>/dev/null && pwd -P || printf '%s' "$dest_dir")"
    if [ "$failed_target" = "$dest_dir" ] || [ "$failed_target" = "$failed_expected" ]; then
      rm "$link_path" || { err "无法清理失败挂载：$link_path"; return 1; }
    fi
  fi
  rm -rf "$work" || return 1
  return 1
}

if [ "$SKIP_PLUGINS" -eq 1 ]; then
  warn "按参数要求跳过配套插件安装"
elif ! command -v tar >/dev/null 2>&1 && ! command -v unzip >/dev/null 2>&1; then
  die "未检测到 tar 或 unzip，无法安装配套插件"
else
  info "安装/更新配套插件（简体中文汉化、屏蔽更新提示、中文会话标题）..."
  PLUGIN_OK=0
  install_omp_plugin "omp-i18n-zh-cn" "yushu200403/omp-i18n" "master" "简体中文 TUI 汉化" && PLUGIN_OK=$((PLUGIN_OK + 1)) || true
  install_omp_plugin "omp-hide-update-notice" "yushu200403/omp-hide-update-notice" "main" "仅屏蔽更新提示" && PLUGIN_OK=$((PLUGIN_OK + 1)) || true
  install_omp_plugin "omp-zh-title" "yushu200403/omp-zh-title" "main" "简体中文会话标题" && PLUGIN_OK=$((PLUGIN_OK + 1)) || true
  info "插件就绪: ${PLUGIN_OK} / 3"
  [ "$PLUGIN_OK" -eq 3 ] || die "配套插件安装失败：成功 ${PLUGIN_OK} / 3，请检查上方错误。"
fi

# --------------------------- 3. done -----------------------------------------
echo ""
printf "%s%s================ 完成 ================%s\n" "$C_BOLD" "$C_OK" "$C_RESET"
if [ "$SKIP_PLUGINS" -eq 0 ]; then
  ok "插件目录: ${PLUGIN_BASE}（omp-i18n-zh-cn / omp-hide-update-notice / omp-zh-title）"
  ok "插件指令: /zh | /hide-update | /zh-title（可通过 omp plugin list 查看状态）"
fi
warn "下一步:   请自行打开 ${MODELS_YML} 填入你的 API Key（或设置环境变量 DEEPSEEK_API_KEY / 在 omp 内运行 /login）"
info "          （示例配置不含任何密钥，且不会覆盖你已有的 models.yml / config.yml / .env）"
echo "提示: 若当前终端提示找不到 omp，执行 'source ~/.bashrc'（zsh 为 'source ~/.zshrc'）或重开终端即可。"
info "全部完成。祝使用顺利。"
