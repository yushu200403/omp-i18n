import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";

const fixtureBase = join(import.meta.dir, "fixtures", "installers");
mkdirSync(fixtureBase, { recursive: true });
const workspace = mkdtempSync(join(fixtureBase, "离线安装-"));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));
const shellSource = readFileSync(join(import.meta.dir, "..", "scripts", "install.sh"), "utf8");
const powershellSource = readFileSync(join(import.meta.dir, "..", "scripts", "install.ps1"), "utf8");
function locateBash(): string {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const git = spawnSync("git", ["--exec-path"], { encoding: "utf8", timeout: 5000 });
    if (git.status === 0) {
      const root = join(git.stdout.trim(), "..", "..", "..");
      for (const path of [join(root, "bin", "bash.exe"), join(root, "usr", "bin", "bash.exe")]) {
        if (existsSync(path)) candidates.push(path);
      }
    }
    candidates.push("C:/Windows/system32/bash");
  } else candidates.push("bash");
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["-c", 'test -n "$BASH_VERSION" && command -v mktemp >/dev/null && printf omp-bash'], {
      encoding: "utf8", timeout: 5000,
    });
    if (probe.status === 0 && probe.stdout === "omp-bash") return candidate;
  }
  throw new Error("未找到可运行的 Bash 与 mktemp，Shell 离线事务测试未覆盖，不能视为通过。");
}
let bash: string | undefined;
const powershell = process.platform === "win32" ? "powershell.exe" : "pwsh";
let sequence = 0;

function directory(): string {
  const result = join(workspace, String(sequence++));
  mkdirSync(result);
  return result;
}

function section(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw new Error(`找不到安装脚本片段：${start}`);
  return source.slice(from, to);
}

function runShell(body: string, prepare?: (root: string) => void) {
  bash ??= locateBash();
  const root = directory();
  prepare?.(root);
  const result = spawnSync(bash, ["-c", body], { cwd: root, encoding: "utf8", timeout: 15000 });
  if (result.error) throw result.error;
  return result;
}

function runPowerShell(body: string) {
  const root = directory();
  const path = join(root, "离线验证.ps1");
  writeFileSync(path, `\ufeff$ErrorActionPreference = 'Stop'\n${body}`, "utf8");
  const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path], {
    cwd: root, encoding: "utf8", timeout: 15000,
  });
  if (result.error) throw result.error;
  return result;
}

const shellLogging = `info() { :; }; ok() { :; }; warn() { :; }; err() { printf '%s\\n' "$1" >&2; }; die() { err "$1"; exit 1; }`;
const pluginShell = section(shellSource, "validate_plugin_package() {", '\nif [ "$SKIP_PLUGINS" -eq 1 ]; then\n  warn "按参数要求跳过配套插件安装"');
const shellHarness = `set -u
${shellLogging}
${pluginShell}
PLUGIN_BASE="$PWD/plugins"; PLUGIN_LINKS="$PWD/links"
mkdir -p "$PLUGIN_BASE" "$PLUGIN_LINKS"
validate_plugin_package() { [ -f "$1/package.json" ] && [ "$(< "$1/package.json")" = "{\\"name\\":\\"$2\\"}" ]; }
curl() {
  [ "\${MODE:-}" != download ] || return 9
  local out=""; while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then shift; out="$1"; fi; shift; done
  printf '%2048s' '' > "$out"
}
tar() {
  [ "\${MODE:-}" != extract ] || return 8
  local out=""; while [ "$#" -gt 0 ]; do if [ "$1" = -C ]; then shift; out="$1"; fi; shift; done
  mkdir "$out/repository" || return 1
  printf '{"name":"%s"}' "\${PACKAGE:-omp-i18n-zh-cn}" > "$out/repository/package.json"
  printf new > "$out/repository/state"
}
mv() {
  if [ "\${MODE:-}" = move ] && [[ "$1" = */extract/repository ]]; then return 7; fi
  if [ "\${MODE:-}" = backup ] && [ "$1" = "$PLUGIN_BASE/omp-i18n" ]; then return 7; fi
  if [ "\${MODE:-}" = rollback ] && [[ "$1" = */previous ]]; then return 7; fi
  command mv "$@"
}
omp() {
  if { [ "\${MODE:-}" = link ] || [ "\${MODE:-}" = rollback ]; } && [ "$(cat "$3/state")" = new ]; then
    ln -s "$3" "$PLUGIN_LINKS/omp-i18n-zh-cn" 2>/dev/null || true
    return 6
  fi
  return 0
}
install_one() { install_omp_plugin omp-i18n-zh-cn owner/omp-i18n master 中文插件; }
old_copy() { mkdir "$PLUGIN_BASE/omp-i18n"; printf '{"name":"omp-i18n-zh-cn"}' > "$PLUGIN_BASE/omp-i18n/package.json"; printf old > "$PLUGIN_BASE/omp-i18n/state"; }
assert_clean() { [ "$(find "$PLUGIN_BASE" -mindepth 1 -maxdepth 1 -name '.*' | wc -l)" -eq 0 ]; }
`;

const psLogging = `function Write-Info([string]$Msg) {}; function Write-Ok([string]$Msg) {}; function Write-Warn2([string]$Msg) {}; function Write-Err2([string]$Msg) { [Console]::Error.WriteLine($Msg) }; function Write-Banner([string]$Msg) { Write-Output $Msg }`;
const psFunctions = section(powershellSource, "function Get-OmpCommandPath {", "\n$existingOmp = Get-OmpCommandPath");
const psPluginFunctions = section(powershellSource, "function Get-PluginZipCandidates", "\n$pluginSpecs = @(");
const psPluginHarness = `${psLogging}
${psFunctions}
${psPluginFunctions}
$PluginBase = Join-Path $PWD 'plugins'; $PluginLinks = Join-Path $PWD 'links'
$Mirror = ''; $MirrorList = @('https://offline.invalid'); $ompBin = 'fixture'
New-Item -ItemType Directory -Path $PluginBase, $PluginLinks | Out-Null
$script:mode = ''; $script:package = 'omp-i18n-zh-cn'
function Get-PluginZipCandidates { return @([pscustomobject]@{ Name = '离线'; Url = 'https://offline.invalid/archive.zip' }) }
function Invoke-WebRequest {
  param($Uri, $OutFile, $TimeoutSec, $Headers, [switch]$UseBasicParsing)
  if ($script:mode -eq 'download') { throw '离线下载失败' }
  $source = Join-Path $PWD 'archive-source'
  if (Test-Path $source) { Remove-Item $source -Recurse -Force }
  $inner = Join-Path $source 'repository'; New-Item -ItemType Directory -Path $inner -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path $inner 'package.json'), ('{"name":"' + $script:package + '"}'))
  [IO.File]::WriteAllText((Join-Path $inner 'state'), 'new')
  [IO.File]::WriteAllBytes((Join-Path $inner 'padding'), (New-Object byte[] 4096))
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  if (Test-Path $OutFile) { Remove-Item $OutFile -Force }
  [IO.Compression.ZipFile]::CreateFromDirectory($source, $OutFile, [IO.Compression.CompressionLevel]::NoCompression, $false)
  if ($script:mode -eq 'extract') { [IO.File]::WriteAllBytes($OutFile, (New-Object byte[] 2048)) }
}
function Move-Item {
  [CmdletBinding()]param([string]$LiteralPath, [string]$Destination)
  if ($script:mode -eq 'move' -and $LiteralPath -match '[\\\\/]extract[\\\\/]repository$') { throw '离线移动失败' }
  Microsoft.PowerShell.Management\\Move-Item -LiteralPath $LiteralPath -Destination $Destination -ErrorAction Stop
}
function Invoke-PluginLink([string]$Directory) {
  if ($script:mode -eq 'link' -and (Get-Content (Join-Path $Directory 'state') -Raw) -eq 'new') { throw '离线挂载失败' }
}
function New-OldCopy {
  $old = Join-Path $PluginBase 'omp-i18n'; New-Item -ItemType Directory -Path $old | Out-Null
  [IO.File]::WriteAllText((Join-Path $old 'package.json'), '{"name":"omp-i18n-zh-cn"}')
  [IO.File]::WriteAllText((Join-Path $old 'state'), 'old')
}
function Install-One { return Install-OmpPlugin 'omp-i18n-zh-cn' 'owner/omp-i18n' 'master' '中文插件' }
function Assert-Clean { if (@(Get-ChildItem $PluginBase -Force | Where-Object { $_.Name.StartsWith('.') }).Count -ne 0) { throw '存在事务残留' } }
`;

function expectSuccess(result: SpawnSyncReturns<string>): void {
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
}

describe("Shell 离线安装事务", () => {
  for (const mode of ["download", "extract", "move", "link"]) {
    test(`${mode}失败恢复已有目录并返回失败`, () => {
      expectSuccess(runShell(`${shellHarness}\nold_copy\nMODE=${mode}\nif install_one && :; then exit 21; fi\n[ "$(cat "$PLUGIN_BASE/omp-i18n/state")" = old ] || exit 22\nassert_clean`));
    });
    test(`${mode}首次失败不遗留插件或事务目录`, () => {
      expectSuccess(runShell(`${shellHarness}\nMODE=${mode}\nif install_one && :; then exit 21; fi\n[ ! -e "$PLUGIN_BASE/omp-i18n" ] && [ ! -L "$PLUGIN_LINKS/omp-i18n-zh-cn" ] || exit 22\nassert_clean`));
    });
  }
  test("备份移动失败保留原目录", () => {
    expectSuccess(runShell(`${shellHarness}\nold_copy\nMODE=backup\nif install_one; then exit 21; fi\n[ "$(cat "$PLUGIN_BASE/omp-i18n/state")" = old ] || exit 22\nassert_clean`));
  });
  test("恢复移动失败保留可人工恢复的备份", () => {
    expectSuccess(runShell(`${shellHarness}\nold_copy\nMODE=rollback\nif install_one; then exit 21; fi\nbackups=("$PLUGIN_BASE"/.omp-i18n.*/previous/state)\n[ "$(cat "\${backups[0]}")" = old ]`));
  });
  test("新包名称不匹配时不替换旧插件", () => {
    expectSuccess(runShell(`${shellHarness}\nold_copy\nPACKAGE=unknown\nif install_one; then exit 21; fi\n[ "$(cat "$PLUGIN_BASE/omp-i18n/state")" = old ] || exit 22\nassert_clean`));
  }, 15000);
  test("成功挂载后才清理旧版", () => {
    expectSuccess(runShell(`${shellHarness}\nold_copy\ninstall_one || exit 21\n[ "$(cat "$PLUGIN_BASE/omp-i18n/state")" = new ] || exit 22\nassert_clean`));
  });
  test("安装目录的祖先是链接时仍能更新已有插件", () => {
    expectSuccess(runShell(`${shellHarness}\nPLUGIN_BASE="$PWD/alias/plugins"\ninstall_one || exit 21\n[ "$(cat "$PLUGIN_BASE/omp-i18n/state")" = new ] || exit 22\nassert_clean`, root => {
      const physical = join(root, "physical");
      const installed = join(physical, "plugins", "omp-i18n");
      mkdirSync(installed, { recursive: true });
      mkdirSync(join(root, "links"));
      writeFileSync(join(installed, "package.json"), '{"name":"omp-i18n-zh-cn"}');
      writeFileSync(join(installed, "state"), "old");
      const linkType = process.platform === "win32" ? "junction" : "dir";
      symlinkSync(physical, join(root, "alias"), linkType);
      symlinkSync(installed, join(root, "links", "omp-i18n-zh-cn"), linkType);
    }));
  });
  test("未知目录与开发仓库保持不动", () => {
    expectSuccess(runShell(`${shellHarness}\nmkdir "$PLUGIN_BASE/omp-i18n"\nprintf important > "$PLUGIN_BASE/omp-i18n/notes"\nif install_one; then exit 21; fi\n[ "$(cat "$PLUGIN_BASE/omp-i18n/notes")" = important ] || exit 22\nmkdir "$PLUGIN_BASE/omp-i18n/.git"\ninstall_one || exit 23\n[ "$(cat "$PLUGIN_BASE/omp-i18n/notes")" = important ]`));
  });
  test("插件失败汇总以非零退出且无完成摘要", () => {
    const ending = shellSource.slice(shellSource.lastIndexOf('\nif [ "$SKIP_PLUGINS" -eq 1 ]; then'));
    const result = runShell(`${shellLogging}\nSKIP_PLUGINS=0; C_BOLD=''; C_OK=''; C_RESET=''; PLUGIN_BASE=x; MODELS_YML=x\ninstall_omp_plugin() { return 1; }\n${ending}`);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("================ 完成");
  });
  test("仿真 macOS 使用 Homebrew 且按实际 shell 写启动文件", () => {
    const installNode = section(shellSource, "install_node() {", '\nif [ "$SKIP_INSTALL" -eq 1 ]; then');
    const ensurePaths = section(shellSource, "ensure_bun_paths() {", '\nif [ "$SKIP_INSTALL" -eq 0 ]; then');
    expectSuccess(runShell(`${shellLogging}\n${installNode}\n${ensurePaths}\nHOME="$PWD/home"; mkdir "$HOME"; TMPDIR="$PWD"; SUDO=''; SHELL=/bin/zsh\nuname() { printf Darwin; }\nbrew() { [ "$*" = 'install node' ] && printf installed > "$PWD/brew-used"; }\ninstall_node || exit 21\n[ -f "$PWD/brew-used" ] || exit 22\nensure_bun_paths || exit 23\n[ -f "$HOME/.zshrc" ] && [ ! -e "$HOME/.bashrc" ] || exit 24\nSHELL=/bin/bash\nensure_bun_paths || exit 25\n[ -f "$HOME/.bash_profile" ]`));
  });
  test("仿真 macOS 缺少 Homebrew 时明确失败且不执行远程脚本", () => {
    const installNode = section(shellSource, "install_node() {", '\nif [ "$SKIP_INSTALL" -eq 1 ]; then');
    expectSuccess(runShell(`${shellLogging}\n${installNode}\nuname() { printf Darwin; }\ncommand() { if [ "$1" = -v ] && [ "$2" = brew ]; then return 1; fi; builtin command "$@"; }\ncurl() { exit 24; }\nif install_node; then exit 21; fi`));
  });
  test("便携版本比较不依赖 GNU sort", () => {
    const compare = section(shellSource, "version_at_least() {", "\nensure_bun_for_omp() {");
    expectSuccess(runShell(`${compare}\nversion_at_least 1.10.0 1.9.9 || exit 21\nif version_at_least 1.2.9 1.3.0; then exit 22; fi\nversion_at_least 1.3.0 1.3.0 || exit 23\nif version_at_least invalid 1.3.0; then exit 24; fi`));
  });
});

describe.skipIf(process.platform !== "win32")("Windows PowerShell 离线安装事务", () => {
  for (const mode of ["download", "extract", "move", "link"]) {
    test(`${mode}失败恢复已有目录并返回失败`, () => {
      expectSuccess(runPowerShell(`${psPluginHarness}\nNew-OldCopy\n$script:mode = '${mode}'\nif (Install-One) { throw '失败被报告为成功' }\nif ((Get-Content (Join-Path $PluginBase 'omp-i18n/state') -Raw) -ne 'old') { throw '旧版未恢复' }\nAssert-Clean`));
    });
    test(`${mode}首次失败不遗留插件`, () => {
      expectSuccess(runPowerShell(`${psPluginHarness}\n$script:mode = '${mode}'\nif (Install-One) { throw '失败被报告为成功' }\nif (Test-Path (Join-Path $PluginBase 'omp-i18n')) { throw '失败插件未清理' }\nAssert-Clean`));
    });
  }
  test("成功安装保留新版并清理备份", () => {
    expectSuccess(runPowerShell(`${psPluginHarness}\nNew-OldCopy\nif (-not (Install-One)) { throw '安装未完成' }\nif ((Get-Content (Join-Path $PluginBase 'omp-i18n/state') -Raw) -ne 'new') { throw '新版不可用' }\nAssert-Clean`));
  });
  test("开发仓库不下载也不修改", () => {
    expectSuccess(runPowerShell(`${psPluginHarness}\nNew-OldCopy\nNew-Item -ItemType Directory (Join-Path $PluginBase 'omp-i18n/.git') | Out-Null\n$script:mode = 'download'\nif (-not (Install-One)) { throw '开发仓库应保持可用' }\nif ((Get-Content (Join-Path $PluginBase 'omp-i18n/state') -Raw) -ne 'old') { throw '开发仓库被修改' }`));
  });
  test("未知目录不会被删除", () => {
    expectSuccess(runPowerShell(`${psPluginHarness}\n$old = Join-Path $PluginBase 'omp-i18n'; New-Item -ItemType Directory $old | Out-Null\n[IO.File]::WriteAllText((Join-Path $old 'notes'), 'important')\nif (Install-One) { throw '未知目录被当作插件' }\nif ((Get-Content (Join-Path $old 'notes') -Raw) -ne 'important') { throw '未知目录内容丢失' }`));
  });
  test("二进制候选移动失败恢复旧文件", () => {
    expectSuccess(runPowerShell(`${psLogging}\n${psFunctions}\n$destination = Join-Path $PWD 'omp.exe'; $candidate = Join-Path $PWD 'candidate.exe'\n[IO.File]::WriteAllText($destination, 'old'); [IO.File]::WriteAllText($candidate, 'new')\nfunction Get-OmpVersion { return '19.8.4' }\nfunction Move-Item { [CmdletBinding()]param($LiteralPath, $Destination)\nif ($LiteralPath -eq $candidate) { throw '离线移动失败' }\nMicrosoft.PowerShell.Management\\Move-Item -LiteralPath $LiteralPath -Destination $Destination -ErrorAction Stop }\ntry { Switch-OmpBinary $candidate $destination '19.8.4'; throw '移动失败未报告' } catch { if ($_.Exception.Message -eq '移动失败未报告') { throw } }\nif ([IO.File]::ReadAllText($destination) -ne 'old') { throw '旧二进制未恢复' }`));
  });
  test("二进制切换失败恢复旧文件", () => {
    expectSuccess(runPowerShell(`${psLogging}\n${psFunctions}\n$destination = Join-Path $PWD 'omp.exe'; $candidate = Join-Path $PWD 'candidate.exe'\n[IO.File]::WriteAllText($destination, 'old'); [IO.File]::WriteAllText($candidate, 'new')\nfunction Get-OmpVersion([string]$Path) { if ($Path -eq $destination) { throw '离线启动失败' }; return '19.8.4' }\ntry { Switch-OmpBinary $candidate $destination '19.8.4'; throw '未报告失败' } catch { if ($_.Exception.Message -eq '未报告失败') { throw } }\nif ([IO.File]::ReadAllText($destination) -ne 'old') { throw '旧二进制未恢复' }\nif (Test-Path (Join-Path $PWD 'previous.exe')) { throw '备份未还原' }`));
  });
  test("已有外部命令不查询版本服务或修改默认 PATH", () => {
    const entry = section(powershellSource, "$existingOmp = Get-OmpCommandPath", "\n# --------------------------- 2. example models.yml");
    expectSuccess(runPowerShell(`${psLogging}\n${psFunctions}\n$SkipInstall = $false; $ForceInstall = $false; $OmpExe = Join-Path $PWD 'missing/omp.exe'; $OmpDir = Split-Path $OmpExe\n$external = Join-Path $PWD 'external'; New-Item -ItemType Directory $external | Out-Null\n$externalCommand = Join-Path $external 'omp.cmd'\n[IO.File]::WriteAllText($externalCommand, "@echo off\u0060r\u0060necho 19.8.4\u0060r\u0060nexit /b 0\u0060r\u0060n")\n$env:PATH = "$external;$env:PATH"\nfunction Invoke-RestMethod { throw '不应联网' }\n$before = $env:PATH\n${entry}\nif ($ompBin -ne $externalCommand -or $before -ne $env:PATH -or (Test-Path $OmpDir)) { throw '外部安装受到修改' }`));
  });
  test("跳过安装且没有 omp 时非零退出", () => {
    const entry = section(powershellSource, "$existingOmp = Get-OmpCommandPath", "\n# --------------------------- 2. example models.yml");
    const result = runPowerShell(`${psLogging}\n${psFunctions}\n$SkipInstall = $true; $OmpExe = Join-Path $PWD 'missing.exe'\nfunction Get-OmpCommandPath { return $null }\n${entry}`);
    expect(result.status).not.toBe(0);
  });
  test("查询版本失败不会将已有安装降级为备用版本", () => {
    const entry = section(powershellSource, "$existingOmp = Get-OmpCommandPath", "\n# --------------------------- 2. example models.yml");
    const result = runPowerShell(`${psLogging}\n${psFunctions}\n$SkipInstall = $false; $ForceInstall = $true; $OmpExe = Join-Path $PWD 'missing.exe'\nfunction Get-OmpCommandPath { return 'external' }\nfunction Invoke-RestMethod { throw '离线 API 失败' }\n${entry}`);
    expect(result.status).not.toBe(0);
  });
  test("官方摘要不符或签名不可信时拒绝候选文件", () => {
    expectSuccess(runPowerShell(`${psLogging}\n${psFunctions}\n$candidate = Join-Path $PWD 'candidate.exe'\n$stream = [IO.File]::Create($candidate); $stream.SetLength(10485761); $stream.Dispose()\nfunction Get-FileHash { return [pscustomobject]@{ Hash = 'actual' } }\nfunction Get-AuthenticodeSignature { return [pscustomobject]@{ Status = 'HashMismatch'; SignerCertificate = $null } }\ntry { Assert-OmpAsset $candidate 'wrong' 10485761; throw '摘要校验被绕过' } catch { if ($_.Exception.Message -eq '摘要校验被绕过') { throw } }\ntry { Assert-OmpAsset $candidate 'actual' 10485761; throw '签名校验被绕过' } catch { if ($_.Exception.Message -eq '签名校验被绕过') { throw } }\nfunction Get-AuthenticodeSignature { return [pscustomobject]@{ Status = 'NotSigned'; SignerCertificate = $null } }\nAssert-OmpAsset $candidate 'actual' 10485761`));
  });
  test("二进制首次切换启动失败不残留目标文件", () => {
    expectSuccess(runPowerShell(`${psLogging}\n${psFunctions}\n$destination = Join-Path $PWD 'omp.exe'; $candidate = Join-Path $PWD 'candidate.exe'\n[IO.File]::WriteAllText($candidate, 'new')\nfunction Get-OmpVersion([string]$Path) { if ($Path -eq $destination) { throw '离线启动失败' }; return '19.8.4' }\ntry { Switch-OmpBinary $candidate $destination '19.8.4'; throw '失败未报告' } catch { if ($_.Exception.Message -eq '失败未报告') { throw } }\nif (Test-Path $destination) { throw '失败安装未清理' }`));
  });
  test("插件失败汇总不输出完成摘要", () => {
    const ending = powershellSource.slice(powershellSource.indexOf("$pluginSpecs = @("));
    const result = runPowerShell(`${psLogging}\n$SkipPlugins = $false\nfunction Install-OmpPlugin { return $false }\n${ending}`);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("完成");
  });
});
