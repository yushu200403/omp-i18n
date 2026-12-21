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
 NOTE: All text is ASCII on purpose so Windows PowerShell 5.1 never misreads
       UTF-8 without BOM when executed via `irm ... | iex`.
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

Write-Info "Oh My Pi public installer starting (omp + companion plugins; writes keyless DeepSeek example models.yml only if missing)..."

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
$Stamp       = Get-Date -Format 'yyyyMMdd-HHmmss'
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
    Write-Err2 "omp is currently RUNNING - the executable may be locked during update:"
    foreach ($p in $ompProcs) {
        $procPath = try { $p.Path } catch { '<path unavailable>' }
        $started  = try { $p.StartTime.ToString('yyyy-MM-dd HH:mm') } catch { '?' }
        Write-Host ("        PID {0,-8} started {1}  {2}" -f $p.Id, $started, $procPath) -ForegroundColor Yellow
    }
    Write-Err2 "Close every running omp (TUI windows / terminals), then re-run this script."
    Write-Err2 "Nothing has been changed."
    exit 1
}

Write-Info "Binary target : $OmpExe"
Write-Info "Plugin target : $PluginBase"
Write-Info "Model config  : write DeepSeek example only if missing (no API key)"

# --------------------------- 1. install omp ----------------------------------
if ($SkipInstall) {
    Write-Warn2 "-SkipInstall given: skipping omp installation"
}
else {
    $tag = $null
    try {
        $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -TimeoutSec 30
        if ($rel.tag_name) { $tag = $rel.tag_name }
    }
    catch {
        Write-Warn2 "GitHub API unreachable ($($_.Exception.Message)). Falling back to $FallbackTag."
    }
    if (-not $tag) { $tag = $FallbackTag }
    $latestVer = $tag.TrimStart('v')

    $ompCmd = Get-Command omp -ErrorAction SilentlyContinue
    $localVer = $null
    if ($ompCmd) {
        $vout = (& $ompCmd.Source --version 2>$null) -join ' '
        if ($vout -match '(\d+\.\d+\.\d+)') { $localVer = $Matches[1] }
    }

    $needInstall = $true
    if (-not $ForceInstall -and $ompCmd) {
        if ($localVer -and $localVer -ne $latestVer) {
            Write-Warn2 "omp $localVer already installed ($($ompCmd.Source)) - latest on GitHub is $latestVer."
            Write-Warn2 "Re-run with -ForceInstall to update. Skipping install (plugins still refreshed below)."
        }
        else {
            Write-Warn2 "omp $localVer already installed ($($ompCmd.Source)). Skipping install."
        }
        $needInstall = $false
    }

    if ($needInstall) {
        $directUrl = "https://github.com/$Repo/releases/download/$tag/$AssetName"
        $candidates = @()
        foreach ($m in $MirrorList) { $candidates += [PSCustomObject]@{ Name = $m; Url = "$m/$directUrl" } }
        $candidates += [PSCustomObject]@{ Name = 'github.com (direct)'; Url = $directUrl }

        New-Item -ItemType Directory -Force -Path $OmpDir | Out-Null
        $tmpFile = "$OmpExe.part"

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
                    if (-not $task.Wait(30000)) { throw "download stalled >30s" }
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
                        Write-Progress -Activity "Downloading omp via $CandName" -Status ("{0}%  {1:N1}/{2:N1} MB  {3:N2} MB/s  ETA {4}s" -f $pct, ($got/1MB), ($totalBytes/1MB), $speed, $eta) -PercentComplete $pct
                    } else {
                        Write-Progress -Activity "Downloading omp via $CandName" -Status ("{0:N1} MB  {1:N2} MB/s" -f ($got/1MB), $speed)
                    }
                }
                $fs.Flush(); $fs.Dispose(); $fs = $null
                if ($totalBytes -and $got -lt $totalBytes) { throw "incomplete: $got / $totalBytes bytes" }
                $size = (Get-Item $tmpFile).Length
                if ($size -lt 10MB) {
                    throw "got only $([math]::Round($size/1MB,1)) MB - likely an error page, not the binary"
                }
                Move-Item -Force $tmpFile $OmpExe
                Write-Ok "Downloaded via ${CandName}: $OmpExe ($([math]::Round($size/1MB,1)) MB)"
                return $true
            }
            catch {
                Write-Warn2 "Failed via ${CandName}: $($_.Exception.Message)"
                Remove-Item $tmpFile -ErrorAction SilentlyContinue
                return $false
            }
            finally {
                if ($fs)   { $fs.Dispose() }
                if ($src)  { $src.Dispose() }
                if ($resp) { $resp.Dispose() }
                if ($http) { $http.Dispose() }
                Write-Progress -Activity "Downloading omp via $CandName" -Completed
            }
        }

        $fastName = if ($Mirror) { $Mirror.TrimEnd('/') } else { 'https://gh-proxy.com' }
        $fastUrl  = "$fastName/$directUrl"
        Write-Info "Fast path: downloading via $fastName (speed race only if this fails)..."
        $downloaded = Invoke-Download -CandName $fastName -CandUrl $fastUrl

        if (-not $downloaded) {
            Write-Warn2 "Fast path failed - racing all $($candidates.Count) candidates for $SpeedTestSec s..."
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
                        if (-not $rtask.Wait(5000)) { $out.Note = 'stalled >5s'; break }
                        $rn = $rtask.Result
                        if ($rn -le 0) { break }
                        $rtotal += $rn
                    }
                    $rsw.Stop()
                    $out.Bytes = $rtotal
                    if ($rsw.Elapsed.TotalSeconds -gt 0) { $out.MBps = [math]::Round(($rtotal / 1MB) / $rsw.Elapsed.TotalSeconds, 2) }
                    $out.OK = ($rtotal -gt 0)
                    if ($out.Note -eq '' -and $rtotal -eq 0) { $out.Note = 'no data in window' }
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

            Write-Info "Speed race: $($candidates.Count) candidate(s) downloading concurrently for $SpeedTestSec s..."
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
                            else         { Write-Host ("  {0,-34} SKIP {1}" -f $res.Mirror, $res.Note) -ForegroundColor Red }
                        }
                        catch {
                            $race += [PSCustomObject]@{ Mirror = $j.Name; OK = $false; MBps = 0; Bytes = [long]0; Note = 'invoke error' }
                            Write-Host ("  {0,-34} SKIP invoke error" -f $j.Name) -ForegroundColor Red
                        }
                        $j.PS.Dispose()
                    }
                }
            }
            foreach ($j in @($raceJobs | Where-Object { -not $_.Done })) {
                try { $j.PS.Stop() } catch {}
                $j.PS.Dispose()
                $race += [PSCustomObject]@{ Mirror = $j.Name; OK = $false; MBps = 0; Bytes = [long]0; Note = 'global deadline' }
            }
            $racePool.Close()
            $survivors = @($race | Where-Object { $_.OK } | Sort-Object MBps -Descending)
            if (-not $survivors) {
                Write-Err2 "No candidate delivered any data within $SpeedTestSec s. Force a working mirror and re-run:"
                Write-Err2 '    $env:OMP_GH_MIRROR = "https://<best-mirror>"'
                Write-Err2 "Manual download URL: $directUrl"
                exit 1
            }
            $byName = @{}
            foreach ($c in $candidates) { $byName[$c.Name] = $c.Url }
            $ordered = @($survivors | ForEach-Object { [PSCustomObject]@{ Name = $_.Mirror; Url = $byName[$_.Mirror] } })
            Write-Info "Download order (fastest first): $(($ordered | ForEach-Object { $_.Name }) -join '  ->  ')"
            foreach ($c in $ordered) {
                if (Invoke-Download -CandName $c.Name -CandUrl $c.Url) { $downloaded = $true; break }
            }
        }

        if (-not $downloaded) {
            Write-Err2 "All download sources failed. Check your network, or force a mirror with:"
            Write-Err2 '    $env:OMP_GH_MIRROR = "https://<best-mirror>"'
            Write-Err2 "Manual download URL: $directUrl"
            exit 1
        }
    }

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $userDirs = if ($userPath) { @($userPath -split ';' | Where-Object { $_ }) } else { @() }
    if ($userDirs -notcontains $OmpDir) {
        $newPath = (@($userDirs) + $OmpDir) -join ';'
        [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
        Write-Ok "Added to user PATH (persisted): $OmpDir"
        try {
            $sig = '[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'
            $wm = Add-Type -MemberDefinition $sig -Name 'Win32EnvBroadcast' -Namespace 'Win32' -PassThru
            [UIntPtr]$out = [UIntPtr]::Zero
            [void]$wm::SendMessageTimeout([IntPtr]0xFFFF, 0x001A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$out)
        }
        catch {
            Write-Warn2 "PATH updated, but the live-refresh broadcast failed ($($_.Exception.Message))."
        }
    }
    if (($env:PATH -split ';') -notcontains $OmpDir) { $env:PATH = "$env:PATH;$OmpDir" }

    try {
        $ver = (& $OmpExe --version 2>$null) -join ' '
        if (-not $ver) { throw "no version output" }
        Write-Ok "omp runs: $ver"
    }
    catch {
        Write-Err2 "omp binary did not answer --version. It may be quarantined or corrupted."
        Write-Err2 "Try running '$OmpExe --version' manually, and check Windows Defender."
        exit 1
    }
}

$ompCmd = Get-Command omp -ErrorAction SilentlyContinue
$ompBin = if ($ompCmd) { $ompCmd.Source } elseif (Test-Path $OmpExe) { $OmpExe } else { $null }

# --------------------------- 2. example models.yml (if missing) --------------
if ((Test-Path $ModelsYml) -or (Test-Path $ModelsYaml)) {
    Write-Ok "Existing models.yml/models.yaml found - left untouched"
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
        Write-Ok "Wrote example models.yml (DeepSeek official API, no key): $ModelsYml"
    }
    catch {
        Write-Warn2 "Could not write example models.yml ($($_.Exception.Message))"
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

function Install-OmpPlugin([string]$PkgName, [string]$OwnerRepo, [string]$Branch, [string]$Desc) {
    $repoName = ($OwnerRepo -split '/')[-1]
    $destDir  = Join-Path $PluginBase $repoName
    $linkPath = Join-Path $PluginLinks $PkgName

    if (Test-Path $linkPath) {
        try {
            $item = Get-Item -LiteralPath $linkPath -Force -ErrorAction Stop
            $target = $null
            if ($item.Target) {
                $target = if ($item.Target -is [array]) { [string]$item.Target[0] } else { [string]$item.Target }
            }
            if ($target -and ($target -notlike "$PluginBase*") -and (Test-Path (Join-Path $target '.git'))) {
                Write-Ok "Plugin $PkgName already linked to local git checkout ($target) - kept untouched"
                return $true
            }
        }
        catch {}
    }

    $tmpZip = Join-Path ([IO.Path]::GetTempPath()) "omp-plugin-$repoName-$Stamp.zip"
    $tmpExt = Join-Path ([IO.Path]::GetTempPath()) "omp-plugin-$repoName-$Stamp"
    $fetched = $false
    $candidates = Get-PluginZipCandidates -OwnerRepo $OwnerRepo -Branch $Branch

    Write-Info "Installing plugin: $PkgName ($Desc)..."
    foreach ($c in $candidates) {
        try {
            Invoke-WebRequest -UseBasicParsing -Uri $c.Url -OutFile $tmpZip -TimeoutSec 60 -Headers @{ 'User-Agent' = 'omp-i18n-installer/1.0' }
            $len = (Get-Item -LiteralPath $tmpZip -ErrorAction Stop).Length
            if ($len -lt 1024) { throw "archive too small ($len bytes)" }
            if (Test-Path $tmpExt) { Remove-Item -Recurse -Force $tmpExt }
            try {
                Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction Stop | Out-Null
                [System.IO.Compression.ZipFile]::ExtractToDirectory($tmpZip, $tmpExt)
            }
            catch {
                Expand-Archive -LiteralPath $tmpZip -DestinationPath $tmpExt -Force
            }
            $inner = Get-ChildItem -LiteralPath $tmpExt -Directory | Select-Object -First 1
            if (-not $inner -or -not (Test-Path (Join-Path $inner.FullName 'package.json'))) {
                throw "unexpected archive structure (missing package.json)"
            }
            New-Item -ItemType Directory -Force -Path $PluginBase | Out-Null
            if (Test-Path $destDir) { Remove-Item -Recurse -Force $destDir }
            Move-Item -LiteralPath $inner.FullName -Destination $destDir -Force
            $fetched = $true
            Write-Ok "Downloaded $PkgName via $($c.Name)"
            break
        }
        catch {
            Write-Warn2 "Plugin $PkgName via $($c.Name) failed: $($_.Exception.Message)"
            Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $tmpExt -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $tmpExt -Recurse -Force -ErrorAction SilentlyContinue

    if (-not $fetched) {
        if (Test-Path (Join-Path $destDir 'package.json')) {
            Write-Warn2 "Plugin ${PkgName}: all mirrors failed - keeping existing copy at $destDir"
        }
        else {
            Write-Warn2 "Plugin ${PkgName}: download failed - skipped (omp still works normally)"
            return $false
        }
    }

    try {
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $linkOut = (& $ompBin plugin link $destDir 2>&1) -join ' '
        $exitCode = $LASTEXITCODE
        $ErrorActionPreference = $prevEap
        if ($exitCode -eq 0) {
            Write-Ok "Linked plugin $PkgName -> $destDir"
            return $true
        }
        else {
            Write-Warn2 "omp plugin link failed for $PkgName (exit $exitCode): $linkOut"
            return $false
        }
    }
    catch {
        Write-Warn2 "omp plugin link threw for ${PkgName}: $($_.Exception.Message)"
        return $false
    }
}

$pluginSpecs = @(
    @{ Name = 'omp-i18n-zh-cn';         Repo = 'yushu200403/omp-i18n';               Branch = 'master'; Desc = 'Simplified Chinese TUI localization' },
    @{ Name = 'omp-hide-update-notice'; Repo = 'yushu200403/omp-hide-update-notice'; Branch = 'main';   Desc = 'Hide Update Available notice only' },
    @{ Name = 'omp-zh-title';           Repo = 'yushu200403/omp-zh-title';           Branch = 'main';   Desc = 'Simplified Chinese session titles' }
)

if ($SkipPlugins) {
    Write-Warn2 "-SkipPlugins given: skipping companion plugin installation"
}
elseif (-not $ompBin) {
    Write-Warn2 "omp binary not found - skipping plugin installation (re-run without -SkipInstall)"
}
else {
    Write-Info "Installing / refreshing companion plugins (Chinese UI, hide update notice, Chinese titles)..."
    $pluginOk = 0
    foreach ($p in $pluginSpecs) {
        if (Install-OmpPlugin -PkgName $p.Name -OwnerRepo $p.Repo -Branch $p.Branch -Desc $p.Desc) {
            $pluginOk++
        }
    }
    Write-Info "Plugins ready: $pluginOk / $($pluginSpecs.Count)"
}

Write-Banner "DONE"
if ($ompBin) { Write-Ok "Binary:      $ompBin" }
if (-not $SkipPlugins) {
    Write-Ok "Plugins:     $PluginBase (omp-i18n-zh-cn / omp-hide-update-notice / omp-zh-title)"
    Write-Ok "Plugin cmds: /zh | /hide-update | /zh-title   (check with: omp plugin list)"
}
Write-Warn2 "Next step:   Open $ModelsYml and fill in your API key (or set DEEPSEEK_API_KEY / run '/login' in omp)."
Write-Info "             (No real API key is included; existing configs are never overwritten.)"
Write-Info "All done. Happy hacking."
