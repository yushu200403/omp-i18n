#Requires -Version 5.1
<#
============================================================================
 Oh My Pi (omp) public one-shot install + plugins script (Windows PowerShell)
 Route: single-file runtime from GitHub Releases (omp-windows-x64.exe)
 No private CDN and NO API keys. If %USERPROFILE%\.omp\agent\models.yml does
 not exist yet, a DeepSeek official API example is written WITHOUT a key
 (existing models.yml / config.yml / .env are never modified). Open
 %USERPROFILE%\.omp\agent\models.yml to fill in your own API key or switch
 models (or run `/login` inside omp).
 Plugins: installed from GitHub archive via mirror failover (no git required),
    extracted to %USERPROFILE%\.omp\local-plugins\<repo>, and mounted via
    `omp plugin link`:
    - yushu200403/omp-i18n               (Simplified Chinese TUI localization)
    - yushu200403/omp-hide-update-notice (hide Update Available notice only)
    - yushu200403/omp-zh-title           (Simplified Chinese session titles)
 Parameters:
   -SkipInstall   only install/update the companion plugins
   -SkipPlugins   skip installing/updating the companion plugins
   -ForceInstall  update/reinstall omp (DEFAULT: an existing omp is left untouched)
   -SpeedTestSec  duration of the post-failure mirror speed race (default: 5)
 Env (optional):
   OMP_GH_MIRROR  optional fast-path mirror prefix (e.g. https://gh-proxy.com)
 注意：文件使用 UTF-8 BOM，以便 Windows PowerShell 5.1 正确读取中文。
============================================================================
#>
[CmdletBinding()]
param(
    [switch]$SkipInstall,
    [switch]$SkipPlugins,
    [switch]$ForceInstall,
    [int]$SpeedTestSec = 5
)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}
try { Add-Type -AssemblyName System.Net.Http | Out-Null } catch {}

function Write-Info([string]$Msg)   { Write-Host "==> " -ForegroundColor Cyan -NoNewline; Write-Host $Msg -ForegroundColor White }
function Write-Ok([string]$Msg)     { Write-Host " [OK] " -ForegroundColor Green -NoNewline; Write-Host $Msg -ForegroundColor White }
function Write-Warn2([string]$Msg)  { Write-Host " [WARN] " -ForegroundColor Yellow -NoNewline; Write-Host $Msg -ForegroundColor White }
function Write-Err2([string]$Msg)   { Write-Host " [ERROR] " -ForegroundColor Red -NoNewline; Write-Host $Msg -ForegroundColor White }
function Write-Banner([string]$Msg) {
    Write-Host ""
    Write-Host "================ $Msg ================" -ForegroundColor Green
}

Write-Info "Oh My Pi 安装脚本启动：安装 omp 与配套插件，仅在缺失时写入不含密钥的 DeepSeek 示例配置。"

# --------------------------- 0. constants ------------------------------------
$Repo        = 'can1357/oh-my-pi'
$AssetName   = 'omp-windows-x64.exe'
$FallbackTag = 'v19.8.4'
$Mirror      = $env:OMP_GH_MIRROR
$OmpDir      = Join-Path $env:LOCALAPPDATA 'Programs\omp'
$OmpExe      = Join-Path $OmpDir 'omp.exe'
$AgentDir    = Join-Path $env:USERPROFILE '.omp\agent'
$ModelsYml   = Join-Path $AgentDir 'models.yml'
$ModelsYaml  = Join-Path $AgentDir 'models.yaml'
$PluginBase  = Join-Path $env:USERPROFILE '.omp\local-plugins'
$PluginLinks = Join-Path $env:USERPROFILE '.omp\plugins\node_modules'
$Utf8NoBom   = New-Object System.Text.UTF8Encoding($false)
$MirrorList  = @(
    'https://gh-proxy.com',
    'https://gh-proxy.org',
    'https://v4.gh-proxy.org',
    'https://cdn.gh-proxy.org',
    'https://axisnow.gh-proxy.org'
)

# --------------------------- process probe -----------------------------------
$ompProcs = Get-Process -Name 'omp' -ErrorAction SilentlyContinue
if ($ompProcs) {
    Write-Err2 "omp 正在运行，更新时二进制可能被锁定："
    foreach ($p in $ompProcs) {
        $procPath = try { $p.Path } catch { '<无法读取路径>' }
        $started  = try { $p.StartTime.ToString('yyyy-MM-dd HH:mm') } catch { '?' }
        Write-Host ("        PID {0,-8} 启动于 {1}  {2}" -f $p.Id, $started, $procPath) -ForegroundColor Yellow
    }
    Write-Err2 "请关闭所有正在运行的 omp 终端，再重新运行脚本。"
    Write-Err2 "尚未进行任何修改。"
    exit 1
}

Write-Info "二进制目标：$OmpExe"
Write-Info "插件目标：$PluginBase"
Write-Info "模型配置：仅在缺失时写入不含密钥的 DeepSeek 示例"

# --------------------------- 1. install omp ----------------------------------
function Get-OmpCommandPath {
    $cmd = Get-Command omp -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    return $null
}

function Get-OmpVersion([string]$Path) {
    if (-not $Path) { throw '未找到可执行的 omp，请先安装或去掉 -SkipInstall。' }
    $global:LASTEXITCODE = 0
    $output = (& $Path --version 2>&1) -join ' '
    if ($LASTEXITCODE -ne 0 -or $output -notmatch '(\d+\.\d+\.\d+)') {
        throw "omp 版本验证失败：$Path（$output）"
    }
    return $Matches[1]
}

function Assert-OmpAsset([string]$Path, [string]$ExpectedHash, [long]$ExpectedSize) {
    $file = Get-Item -LiteralPath $Path -ErrorAction Stop
    if ($file.Length -ne $ExpectedSize -or $file.Length -lt 10MB) { throw '二进制大小与官方发布记录不符。' }
    $actualHash = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
    if ($actualHash -ne $ExpectedHash) { throw '二进制 SHA-256 与官方发布记录不符。' }
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -eq 'NotSigned') {
        Write-Warn2 '此资产没有 Authenticode 签名，已使用官方发布记录中的 SHA-256 验证来源与完整性。'
    }
    elseif ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or
        $signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN=[^,\s][^,]*' -or
        @($signature.SignerCertificate.Extensions | Where-Object { $_ -is [Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension] } | ForEach-Object { $_.EnhancedKeyUsages } | Where-Object { $_.Value -eq '1.3.6.1.5.5.7.3.3' }).Count -eq 0) {
        throw "Authenticode 签名或代码签名发布者无效：$($signature.Status)"
    }
    else {
        Write-Info "Authenticode 发布者：$($signature.SignerCertificate.Subject)（文件摘要已与官方资产核对）"
    }
}

function Switch-OmpBinary([string]$Candidate, [string]$Destination, [string]$ExpectedVersion) {
    $backup = Join-Path (Split-Path -Parent $Candidate) 'previous.exe'
    $hadOld = Test-Path -LiteralPath $Destination
    $switched = $false
    try {
        if ((Get-OmpVersion $Candidate) -ne $ExpectedVersion) { throw '候选二进制版本与目标发布版本不符。' }
        if ($hadOld) { Move-Item -LiteralPath $Destination -Destination $backup -ErrorAction Stop }
        try {
            Move-Item -LiteralPath $Candidate -Destination $Destination -ErrorAction Stop
            $switched = $true
            if ((Get-OmpVersion $Destination) -ne $ExpectedVersion) { throw '切换后二进制版本校验失败。' }
        }
        catch {
            $failure = $_
            if ($switched) { Remove-Item -LiteralPath $Destination -Force -ErrorAction Stop }
            if ($hadOld) { Move-Item -LiteralPath $backup -Destination $Destination -ErrorAction Stop }
            throw $failure
        }
        if ($hadOld) {
            try { Remove-Item -LiteralPath $backup -Force -ErrorAction Stop }
            catch { Write-Warn2 "二进制已切换，旧备份清理未完成：$backup" }
        }
    }
    catch { throw "二进制切换失败：$($_.Exception.Message)；未清理的备份位置：$backup" }
}

$existingOmp = Get-OmpCommandPath
if (-not $existingOmp -and (Test-Path -LiteralPath $OmpExe -PathType Leaf)) { $existingOmp = $OmpExe }
$ompBin = $existingOmp
if ($SkipInstall) {
    Write-Warn2 "已指定 -SkipInstall，跳过 omp 安装"
}
else {
    $needInstall = $ForceInstall -or -not $existingOmp
    if (-not $needInstall) {
        $localVer = Get-OmpVersion $existingOmp
        Write-Warn2 "已有 omp $localVer（$existingOmp），保持不动；更新请使用 -ForceInstall。"
    }

    if ($needInstall) {
        $rel = $null
        try {
            $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -TimeoutSec 30
            if ($rel.tag_name -notmatch '^v\d+\.\d+\.\d+$') { throw '官方版本响应无效。' }
        }
        catch {
            if ($existingOmp -or (Test-Path -LiteralPath $OmpExe)) { throw '无法查询官方最新版本，已保留现有 omp，不使用备用版本覆盖。' }
            $rel = $null
            Write-Warn2 "无法查询官方最新版本，将使用已核对发布摘要的固定备用版本 $FallbackTag；这不代表最新版。"
        }
        if ($rel) {
            $tag = $rel.tag_name
            $asset = @($rel.assets | Where-Object { $_.name -eq $AssetName })
            if ($asset.Count -ne 1 -or $asset[0].digest -notmatch '^sha256:([a-fA-F0-9]{64})$' -or
                $asset[0].browser_download_url -ne "https://github.com/$Repo/releases/download/$tag/$AssetName") { throw '官方资产元数据缺少可信摘要或下载地址。' }
            $expectedHash = $asset[0].digest.Substring(7)
            $expectedSize = [long]$asset[0].size
        }
        else {
            $tag = $FallbackTag
            # 官方 v19.8.4 发布 API 的 Windows x64 资产记录。
            $expectedHash = '67fc76133142962e018352d8f3f0f2453aec74975e9846564944210fb1d95dcf'
            $expectedSize = [long]336740096
        }
        $latestVer = $tag.TrimStart('v')
        $directUrl = "https://github.com/$Repo/releases/download/$tag/$AssetName"
        $candidates = @()
        foreach ($m in $MirrorList) { $candidates += [PSCustomObject]@{ Name = $m; Url = "$m/$directUrl" } }
        $candidates += [PSCustomObject]@{ Name = 'github.com (direct)'; Url = $directUrl }

        New-Item -ItemType Directory -Force -Path $OmpDir | Out-Null
        $binaryWork = Join-Path $OmpDir ('.install-' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $binaryWork -ErrorAction Stop | Out-Null
        $tmpFile = Join-Path $binaryWork 'candidate.exe'

        function Invoke-Download([string]$CandName, [string]$CandUrl) {
            $http = $null; $resp = $null; $src = $null; $fs = $null
            try {
                Add-Type -AssemblyName System.Net.Http | Out-Null
                $handler = New-Object System.Net.Http.HttpClientHandler
                $handler.UseProxy = $true
                $handler.DefaultProxyCredentials = [System.Net.CredentialCache]::DefaultCredentials
                $http = New-Object System.Net.Http.HttpClient($handler)
                $http.Timeout = [TimeSpan]::FromSeconds(1800)
                $http.DefaultRequestHeaders.UserAgent.ParseAdd('omp-i18n-installer/1.0')
                $resp = $http.GetAsync($CandUrl, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
                if (-not $resp.IsSuccessStatusCode) { throw "HTTP $([int]$resp.StatusCode)" }
                $totalBytes = $resp.Content.Headers.ContentLength
                $src = $resp.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
                $fs = [System.IO.File]::Create($tmpFile)
                $buf = New-Object byte[] 1048576
                $sw = [System.Diagnostics.Stopwatch]::StartNew()
                $got = [long]0; $lastMs = [long]0; $lastBytes = [long]0; $speed = 0.0
                while ($true) {
                    $task = $src.ReadAsync($buf, 0, $buf.Length)
                    if (-not $task.Wait(30000)) { throw '下载超过 30 秒没有进展' }
                    $n = $task.Result
                    if ($n -le 0) { break }
                    $fs.Write($buf, 0, $n)
                    $got += $n
                    $ms = $sw.ElapsedMilliseconds
                    if ($ms - $lastMs -ge 300) {
                        $inst  = ($got - $lastBytes) / (($ms - $lastMs) / 1000.0) / 1MB
                        $speed = if ($speed -eq 0) { $inst } else { [math]::Round($speed * 0.6 + $inst * 0.4, 2) }
                        $lastMs = $ms; $lastBytes = $got
                    }
                    if ($totalBytes) {
                        $pct = [math]::Min(100, [int](100 * $got / $totalBytes))
                        $eta = if ($speed -gt 0) { [int](($totalBytes - $got) / 1MB / $speed) } else { -1 }
                        Write-Progress -Activity "通过 $CandName 下载 omp" -Status ("{0}%  {1:N1}/{2:N1} MB  {3:N2} MB/s  剩余约 {4} 秒" -f $pct, ($got/1MB), ($totalBytes/1MB), $speed, $eta) -PercentComplete $pct
                    } else {
                        Write-Progress -Activity "通过 $CandName 下载 omp" -Status ("{0:N1} MB  {1:N2} MB/s" -f ($got/1MB), $speed)
                    }
                }
                $fs.Flush(); $fs.Dispose(); $fs = $null
                if ($totalBytes -and $got -ne $totalBytes) { throw "下载不完整：$got / $totalBytes 字节" }
                $size = (Get-Item $tmpFile).Length
                if ($size -lt 10MB) {
                    throw "仅下载到 $([math]::Round($size/1MB,1)) MB，可能是错误页面而非二进制"
                }
                Assert-OmpAsset -Path $tmpFile -ExpectedHash $expectedHash -ExpectedSize $expectedSize
                Write-Ok "已下载并校验 ${CandName} 的候选二进制（$([math]::Round($size/1MB,1)) MB）"
                return $true
            }
            catch {
                Write-Warn2 "来源 ${CandName} 失败：$($_.Exception.Message)"
                Remove-Item $tmpFile -ErrorAction SilentlyContinue
                return $false
            }
            finally {
                if ($fs)   { $fs.Dispose() }
                if ($src)  { $src.Dispose() }
                if ($resp) { $resp.Dispose() }
                if ($http) { $http.Dispose() }
                Write-Progress -Activity "通过 $CandName 下载 omp" -Completed
            }
        }

        $fastName = if ($Mirror) { $Mirror.TrimEnd('/') } else { 'https://gh-proxy.com' }
        $fastUrl  = "$fastName/$directUrl"
        Write-Info "优先从 $fastName 下载，失败后再进行镜像测速"
        $downloaded = Invoke-Download -CandName $fastName -CandUrl $fastUrl

        if (-not $downloaded) {
            Write-Warn2 "优先来源失败，开始对 $($candidates.Count) 个来源测速 $SpeedTestSec 秒"
            $speedTestScript = {
                param([string]$rName, [string]$rUrl, [int]$rDurationSec)
                $ErrorActionPreference = 'Stop'
                try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}
                Add-Type -AssemblyName System.Net.Http | Out-Null
                $out = [PSCustomObject]@{ Mirror = $rName; OK = $false; MBps = 0.0; Bytes = [long]0; Note = '' }
                $rclient = $null; $rresp = $null; $rstream = $null
                try {
                    $rhandler = New-Object System.Net.Http.HttpClientHandler
                    $rhandler.DefaultProxyCredentials = [System.Net.CredentialCache]::DefaultCredentials
                    $rclient = New-Object System.Net.Http.HttpClient($rhandler)
                    $rclient.Timeout = [TimeSpan]::FromSeconds($rDurationSec + 10)
                    $rclient.DefaultRequestHeaders.UserAgent.ParseAdd('omp-i18n-speedrace/1.0')
                    $rresp = $rclient.GetAsync($rUrl, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
                    if (-not $rresp.IsSuccessStatusCode) { throw "HTTP $([int]$rresp.StatusCode)" }
                    $rstream = $rresp.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
                    $rbuf = New-Object byte[] 262144
                    $rsw = [System.Diagnostics.Stopwatch]::StartNew()
                    $rtotal = [long]0
                    while ($rsw.Elapsed.TotalSeconds -lt $rDurationSec) {
                        $rtask = $rstream.ReadAsync($rbuf, 0, $rbuf.Length)
                        if (-not $rtask.Wait(5000)) { $out.Note = '超过 5 秒无进展'; break }
                        $rn = $rtask.Result
                        if ($rn -le 0) { break }
                        $rtotal += $rn
                    }
                    $rsw.Stop()
                    $out.Bytes = $rtotal
                    if ($rsw.Elapsed.TotalSeconds -gt 0) { $out.MBps = [math]::Round(($rtotal / 1MB) / $rsw.Elapsed.TotalSeconds, 2) }
                    $out.OK = ($rtotal -gt 0)
                    if ($out.Note -eq '' -and $rtotal -eq 0) { $out.Note = '测速期间无数据' }
                }
                catch {
                    $out.Note = $_.Exception.Message
                    if ($out.Note.Length -gt 60) { $out.Note = $out.Note.Substring(0, 60) }
                }
                finally {
                    if ($rstream) { $rstream.Dispose() }
                    if ($rresp)   { $rresp.Dispose() }
                    if ($rclient) { $rclient.Dispose() }
                }
                return $out
            }

            Write-Info "并发镜像测速：$($candidates.Count) 个来源，持续 $SpeedTestSec 秒"
            $racePool = [runspacefactory]::CreateRunspacePool(1, $candidates.Count)
            $racePool.Open()
            $raceJobs = @()
            foreach ($c in $candidates) {
                $rps = [PowerShell]::Create()
                $rps.RunspacePool = $racePool
                [void]$rps.AddScript($speedTestScript).AddArgument($c.Name).AddArgument($c.Url).AddArgument($SpeedTestSec)
                $raceJobs += [PSCustomObject]@{ PS = $rps; Handle = $rps.BeginInvoke(); Name = $c.Name; Done = $false }
            }
            $race = @()
            $remaining = @($raceJobs).Count
            $raceDeadline = [DateTime]::UtcNow.AddSeconds($SpeedTestSec + 30)
            while ($remaining -gt 0 -and [DateTime]::UtcNow -lt $raceDeadline) {
                Start-Sleep -Milliseconds 300
                foreach ($j in @($raceJobs | Where-Object { -not $_.Done })) {
                    if ($j.Handle.IsCompleted) {
                        $j.Done = $true
                        $remaining--
                        try {
                            $res = @($j.PS.EndInvoke($j.Handle))[0]
                            $race += $res
                            if ($res.OK) { Write-Host ("  {0,-34} {1,7} MB/s" -f $res.Mirror, $res.MBps) -ForegroundColor Green }
                            else         { Write-Host ("  {0,-34} 跳过 {1}" -f $res.Mirror, $res.Note) -ForegroundColor Red }
                        }
                        catch {
                            $race += [PSCustomObject]@{ Mirror = $j.Name; OK = $false; MBps = 0; Bytes = [long]0; Note = '调用失败' }
                            Write-Host ("  {0,-34} 跳过：调用失败" -f $j.Name) -ForegroundColor Red
                        }
                        $j.PS.Dispose()
                    }
                }
            }
            foreach ($j in @($raceJobs | Where-Object { -not $_.Done })) {
                try { $j.PS.Stop() } catch {}
                $j.PS.Dispose()
                $race += [PSCustomObject]@{ Mirror = $j.Name; OK = $false; MBps = 0; Bytes = [long]0; Note = '超过总时限' }
            }
            $racePool.Close()
            $survivors = @($race | Where-Object { $_.OK } | Sort-Object MBps -Descending)
            if (-not $survivors) {
                Write-Err2 "所有来源在 $SpeedTestSec 秒内均未返回数据，请指定可用镜像重试："
                Write-Err2 '    $env:OMP_GH_MIRROR = "https://<best-mirror>"'
                Write-Err2 "手动下载地址：$directUrl"
                Remove-Item -LiteralPath $binaryWork -Recurse -Force -ErrorAction Stop
                exit 1
            }
            $byName = @{}
            foreach ($c in $candidates) { $byName[$c.Name] = $c.Url }
            $ordered = @($survivors | ForEach-Object { [PSCustomObject]@{ Name = $_.Mirror; Url = $byName[$_.Mirror] } })
            Write-Info "下载顺序（优先最快来源）：$(($ordered | ForEach-Object { $_.Name }) -join '  ->  ')"
            foreach ($c in $ordered) {
                if (Invoke-Download -CandName $c.Name -CandUrl $c.Url) { $downloaded = $true; break }
            }
        }

        if (-not $downloaded) {
            Write-Err2 "所有下载来源均失败，请检查网络或指定镜像："
            Write-Err2 '    $env:OMP_GH_MIRROR = "https://<best-mirror>"'
            Write-Err2 "手动下载地址：$directUrl"
            Remove-Item -LiteralPath $binaryWork -Recurse -Force -ErrorAction Stop
            exit 1
        }
        try {
            Switch-OmpBinary -Candidate $tmpFile -Destination $OmpExe -ExpectedVersion $latestVer
        }
        finally {
            if (-not (Test-Path -LiteralPath (Join-Path $binaryWork 'previous.exe'))) {
                Remove-Item -LiteralPath $binaryWork -Recurse -Force -ErrorAction Stop
            }
        }
        $ompBin = $OmpExe

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $userDirs = if ($userPath) { @($userPath -split ';' | Where-Object { $_ }) } else { @() }
    if ($userDirs -notcontains $OmpDir) {
        $newPath = (@($userDirs) + $OmpDir) -join ';'
        [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
        Write-Ok "已写入用户 PATH：$OmpDir"
        try {
            $sig = '[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'
            $wm = Add-Type -MemberDefinition $sig -Name 'Win32EnvBroadcast' -Namespace 'Win32' -PassThru
            [UIntPtr]$out = [UIntPtr]::Zero
            [void]$wm::SendMessageTimeout([IntPtr]0xFFFF, 0x001A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$out)
        }
        catch {
            Write-Warn2 "PATH 已更新，但实时刷新通知失败：$($_.Exception.Message)"
        }
    }
    if (($env:PATH -split ';') -notcontains $OmpDir) { $env:PATH = "$env:PATH;$OmpDir" }

    }
}

try {
    $ver = Get-OmpVersion $ompBin
    Write-Ok "omp 可用：$ompBin（$ver）"
}
catch { Write-Err2 $_.Exception.Message; exit 1 }

# --------------------------- 2. example models.yml (if missing) --------------
if ((Test-Path $ModelsYml) -or (Test-Path $ModelsYaml)) {
    Write-Ok "检测到已有 models.yml/models.yaml，保持不动"
}
else {
    try {
        New-Item -ItemType Directory -Force -Path $AgentDir | Out-Null
        $exampleModels = @'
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
'@
        [System.IO.File]::WriteAllText($ModelsYml, $exampleModels, $Utf8NoBom)
        Write-Ok "已写入不含密钥的 DeepSeek 官方 API 示例：$ModelsYml"
    }
    catch {
        Write-Warn2 "无法写入示例 models.yml：$($_.Exception.Message)"
    }
}

# --------------------------- 3. install companion plugins --------------------
function Get-PluginZipCandidates([string]$OwnerRepo, [string]$Branch) {
    $direct = "https://github.com/$OwnerRepo/archive/refs/heads/$Branch.zip"
    $urls = @()
    if ($Mirror) {
        $trimmed = $Mirror.TrimEnd('/')
        $urls += [PSCustomObject]@{ Name = $trimmed; Url = "$trimmed/$direct" }
    }
    foreach ($m in $MirrorList) {
        $trimmed = $m.TrimEnd('/')
        if ($urls.Name -notcontains $trimmed) {
            $urls += [PSCustomObject]@{ Name = $trimmed; Url = "$trimmed/$direct" }
        }
    }
    $urls += [PSCustomObject]@{ Name = 'github.com (direct)'; Url = $direct }
    return $urls
}

function Test-PluginPackage([string]$Directory, [string]$PkgName) {
    try {
        $manifest = Get-Content -LiteralPath (Join-Path $Directory 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        return $manifest.name -ceq $PkgName
    }
    catch { return $false }
}

function Invoke-PluginLink([string]$Directory) {
    $previousPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $global:LASTEXITCODE = 0
        $linkOutput = (& $ompBin plugin link $Directory 2>&1) -join ' '
        if ($LASTEXITCODE -ne 0) { throw "挂载退出码 ${LASTEXITCODE}：$linkOutput" }
    }
    finally { $ErrorActionPreference = $previousPreference }
}

function Install-OmpPlugin([string]$PkgName, [string]$OwnerRepo, [string]$Branch, [string]$Desc) {
    $repoName = ($OwnerRepo -split '/')[-1]
    $destDir = Join-Path $PluginBase $repoName
    $linkPath = Join-Path $PluginLinks $PkgName
    $work = $null
    $backup = $null
    $hadOld = $false
    $switched = $false
    try {
        $linkItem = Get-Item -LiteralPath $linkPath -Force -ErrorAction SilentlyContinue
        if ($linkItem) {
            if (-not $linkItem.Target) { throw "挂载位置不是可识别的链接，保持不动：$linkPath" }
            $target = [string]@($linkItem.Target)[0]
            if (-not [IO.Path]::IsPathRooted($target)) { $target = Join-Path (Split-Path -Parent $linkPath) $target }
            $target = [IO.Path]::GetFullPath($target)
            if (Test-Path -LiteralPath (Join-Path $target '.git')) {
                Write-Ok "插件 $PkgName 链接到开发仓库，保持不动：$target"
                return $true
            }
            if ($target.TrimEnd('\') -ine $destDir.TrimEnd('\')) { throw "插件链接指向未知目录，保持不动：$target" }
        }
        if (Test-Path -LiteralPath (Join-Path $destDir '.git')) { Write-Ok "插件 $PkgName 是开发仓库，保持不动"; return $true }
        $oldItem = Get-Item -LiteralPath $destDir -Force -ErrorAction SilentlyContinue
        if ($oldItem -and (($oldItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not (Test-PluginPackage $destDir $PkgName))) {
            throw "插件目标不是可识别的已安装插件，保持不动：$destDir"
        }
        New-Item -ItemType Directory -Force -Path $PluginBase -ErrorAction Stop | Out-Null
        $work = Join-Path $PluginBase ('.' + $repoName + '-' + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $work -ErrorAction Stop | Out-Null
        $tmpZip = Join-Path $work 'archive.zip'
        $tmpExt = Join-Path $work 'extract'
        $backup = Join-Path $work 'previous'
        $inner = $null
        $failures = New-Object 'System.Collections.Generic.List[string]'
        Write-Info "安装插件：$PkgName（$Desc）"
        foreach ($c in (Get-PluginZipCandidates -OwnerRepo $OwnerRepo -Branch $Branch)) {
            try {
                if (Test-Path -LiteralPath $tmpExt) { Remove-Item -LiteralPath $tmpExt -Recurse -Force -ErrorAction Stop }
                Invoke-WebRequest -UseBasicParsing -Uri $c.Url -OutFile $tmpZip -TimeoutSec 60 -Headers @{ 'User-Agent' = 'omp-i18n-installer/1.0' } | Out-Null
                if ((Get-Item -LiteralPath $tmpZip -ErrorAction Stop).Length -lt 1024) { throw '下载的压缩包过小。' }
                Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction Stop | Out-Null
                [IO.Compression.ZipFile]::ExtractToDirectory($tmpZip, $tmpExt)
                $roots = @(Get-ChildItem -LiteralPath $tmpExt -Force)
                if ($roots.Count -ne 1 -or -not $roots[0].PSIsContainer -or
                    ($roots[0].Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                    -not (Test-PluginPackage $roots[0].FullName $PkgName)) { throw '压缩包结构或 package.json 插件名称无效。' }
                $inner = $roots[0].FullName
                break
            }
            catch {
                $failures.Add("$($c.Name)：$($_.Exception.Message)")
                Write-Warn2 "插件 $PkgName 来源失败：$($failures[$failures.Count - 1])"
            }
        }
        if (-not $inner) { throw "所有插件来源均失败：$($failures -join '；')" }
        if ($oldItem) {
            Move-Item -LiteralPath $destDir -Destination $backup -ErrorAction Stop
            $hadOld = $true
        }
        try {
            Move-Item -LiteralPath $inner -Destination $destDir -ErrorAction Stop
            $switched = $true
            Invoke-PluginLink $destDir
        }
        catch {
            $failure = $_
            if ($switched) { Remove-Item -LiteralPath $destDir -Recurse -Force -ErrorAction Stop }
            if ($hadOld) {
                Move-Item -LiteralPath $backup -Destination $destDir -ErrorAction Stop
                try { Invoke-PluginLink $destDir } catch { Write-Err2 "旧插件目录已恢复，但重新挂载失败：$($_.Exception.Message)" }
            }
            else {
                $failedLink = Get-Item -LiteralPath $linkPath -Force -ErrorAction SilentlyContinue
                if ($failedLink -and $failedLink.Target -and ([string]@($failedLink.Target)[0] -ieq $destDir)) {
                    [IO.Directory]::Delete($linkPath)
                }
            }
            throw $failure
        }
        if ($hadOld) {
            try { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction Stop }
            catch { Write-Warn2 "插件已挂载，旧备份清理未完成：$backup" }
        }
        Write-Ok "已挂载插件 $PkgName -> $destDir"
        return $true
    }
    catch {
        Write-Err2 "插件 $PkgName 安装失败：$($_.Exception.Message)"
        return $false
    }
    finally {
        if ($work -and (Test-Path -LiteralPath $work)) {
            if ($backup -and (Test-Path -LiteralPath $backup)) { Write-Err2 "恢复备份仍保留于：$backup" }
            else {
                try { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction Stop }
                catch { Write-Warn2 "临时安装目录清理未完成：$work（$($_.Exception.Message)）" }
            }
        }
    }
}

$pluginSpecs = @(
    @{ Name = 'omp-i18n-zh-cn';         Repo = 'yushu200403/omp-i18n';               Branch = 'master'; Desc = '简体中文界面汉化' },
    @{ Name = 'omp-hide-update-notice'; Repo = 'yushu200403/omp-hide-update-notice'; Branch = 'main';   Desc = '仅屏蔽更新提示' },
    @{ Name = 'omp-zh-title';           Repo = 'yushu200403/omp-zh-title';           Branch = 'main';   Desc = '简体中文会话标题' }
)

if ($SkipPlugins) {
    Write-Warn2 "已指定 -SkipPlugins，跳过配套插件安装"
}
else {
    Write-Info "安装或更新配套插件：简体中文界面、屏蔽更新提示、中文会话标题"
    $pluginOk = 0
    foreach ($p in $pluginSpecs) {
        if (Install-OmpPlugin -PkgName $p.Name -OwnerRepo $p.Repo -Branch $p.Branch -Desc $p.Desc) {
            $pluginOk++
        }
    }
    if ($pluginOk -ne $pluginSpecs.Count) {
        Write-Err2 "配套插件安装失败：成功 $pluginOk / $($pluginSpecs.Count)，请检查上方错误。"
        exit 1
    }
    Write-Info "插件就绪：$pluginOk / $($pluginSpecs.Count)"
}

Write-Banner "完成"
if ($ompBin) { Write-Ok "二进制：$ompBin" }
if (-not $SkipPlugins) {
    Write-Ok "插件目录：$PluginBase（omp-i18n-zh-cn / omp-hide-update-notice / omp-zh-title）"
    Write-Ok "插件指令：/zh | /hide-update | /zh-title（可用 omp plugin list 查看）"
}
Write-Warn2 "下一步：打开 $ModelsYml 填入 API Key，或设置 DEEPSEEK_API_KEY / 在 omp 中运行 /login。"
Write-Info "示例不含真实密钥，已有配置从不覆盖。"
Write-Info "全部完成。祝使用顺利。"
