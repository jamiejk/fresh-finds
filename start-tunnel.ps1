# Fresh Finds: local HTTP addon + Cloudflare quick tunnel
# Usage: powershell -ExecutionPolicy Bypass -File .\start-tunnel.ps1
#
# Error 1033 = tunnel process died or you're using an OLD trycloudflare URL.
# Quick tunnels get a NEW hostname every start — always use the URL printed below.

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$Port = 7000
$Cf = Join-Path $env:USERPROFILE 'cloudflared.exe'
$Log = Join-Path $PSScriptRoot '.tunnel.log'
$Out = Join-Path $PSScriptRoot '.tunnel-out.log'
$UrlFile = Join-Path $PSScriptRoot '.tunnel-url.txt'

if (Test-Path .env) {
    foreach ($line in Get-Content .env) {
        if ($line -match '^\s*#' -or $line -notmatch '=') { continue }
        $parts = $line.Split('=', 2)
        $k = $parts[0].Trim()
        $v = $parts[1].Trim().Trim('"').Trim("'")
        if ($k) { Set-Item -Path "Env:$k" -Value $v }
    }
}

if (-not $env:TMDB_API_KEY) { Write-Error 'TMDB_API_KEY missing in .env' }

if (-not (Test-Path $Cf)) {
    Write-Host 'Downloading cloudflared...'
    Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile $Cf
}

# Stop previous
Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 1

$env:USE_HTTPS = 'false'
$env:PORT = "$Port"
# Don't set PUBLIC_BASE_URL — /configure uses Host / .tunnel-url.txt dynamically
Remove-Item Env:PUBLIC_BASE_URL -ErrorAction SilentlyContinue

Write-Host "Starting addon on http://127.0.0.1:$Port ..."
$addon = Start-Process -FilePath 'node' -ArgumentList 'src/index.js' -WorkingDirectory $PSScriptRoot -PassThru -WindowStyle Minimized

$ready = $false
for ($i = 1; $i -le 20; $i++) {
    Start-Sleep -Seconds 1
    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/manifest.json" -TimeoutSec 2 -UseBasicParsing
        if ($r.StatusCode -eq 200) { $ready = $true; break }
    } catch {}
}
if (-not $ready) { Write-Error "Addon failed to start (PID $($addon.Id))" }
Write-Host "Addon OK (PID $($addon.Id))"

Remove-Item $Log, $Out -ErrorAction SilentlyContinue
Write-Host 'Starting Cloudflare quick tunnel (leave this running)...'
$tunnel = Start-Process -FilePath $Cf -ArgumentList @('tunnel', '--url', "http://127.0.0.1:$Port") `
    -RedirectStandardError $Log -RedirectStandardOutput $Out -PassThru -WindowStyle Minimized

$url = $null
for ($i = 1; $i -le 45; $i++) {
    Start-Sleep -Seconds 1
    if (Test-Path $Log) {
        $content = Get-Content $Log -Raw -ErrorAction SilentlyContinue
        if ($content -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
            $url = $Matches[0]
            break
        }
    }
}
if (-not $url) {
    if (Test-Path $Log) { Get-Content $Log -Tail 40 }
    Write-Error 'Could not parse trycloudflare URL'
}

Set-Content -Path $UrlFile -Value $url -NoNewline
Write-Host "Tunnel hostname: $url"

# Health check via Cloudflare IPv4 edge (router DNS sometimes only returns broken AAAA)
$edgeIps = @('104.16.231.132', '104.16.230.132', '104.16.232.132')
$ok = $false
foreach ($ip in $edgeIps) {
    for ($i = 1; $i -le 8; $i++) {
        $code = & curl.exe -sS -o NUL -w '%{http_code}' --max-time 12 `
            --resolve "$($url -replace 'https://',''):443:$ip" "$url/manifest.json" 2>$null
        if ($code -eq '200') {
            Write-Host "Public manifest OK via $ip"
            $ok = $true
            break
        }
        Start-Sleep -Seconds 1
    }
    if ($ok) { break }
}

Write-Host ''
Write-Host '========================================'
Write-Host '  Fresh Finds — Cloudflare tunnel'
Write-Host '========================================'
Write-Host "  Configure:  $url/configure"
Write-Host "  Manifest:   $url/manifest.json"
Write-Host "  Addon PID:  $($addon.Id)"
Write-Host "  Tunnel PID: $($tunnel.Id)"
Write-Host '========================================'
if (-not $ok) {
    Write-Host 'WARNING: could not verify public URL from this machine.'
    Write-Host 'If browser shows Error 1033: tunnel died or DNS issue.'
    Write-Host 'Fix DNS: set adapter DNS to 1.1.1.1 (Cloudflare) then retry.'
} else {
    Write-Host 'If browser Error 1033 or "cant resolve":'
    Write-Host '  Your router DNS may only return IPv6 for trycloudflare.com.'
    Write-Host '  Set DNS to 1.1.1.1 / 1.0.0.1, flushdns, reopen the URL.'
}
Write-Host ''
Write-Host 'Do NOT close cloudflared. Old trycloudflare links NEVER work after restart.'
Write-Host 'Press Ctrl+C does nothing here (backgrounded). Stop with Task Manager if needed.'
