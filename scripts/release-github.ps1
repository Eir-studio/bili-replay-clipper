param(
    [switch]$Publish,
    [string]$Notes = "体验优化与问题修复"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$confPath = Join-Path $repoRoot "src-tauri\tauri.conf.json"
$conf = Get-Content -LiteralPath $confPath -Raw -Encoding UTF8 | ConvertFrom-Json
$version = [string]$conf.version
$tag = "v$version"

$keyPath = Join-Path $env:USERPROFILE ".tauri\bili-replay-clipper.key"
if (-not (Test-Path -LiteralPath $keyPath)) {
    throw "未找到 Tauri 更新签名私钥：$keyPath"
}

$env:TAURI_SIGNING_PRIVATE_KEY = $keyPath
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""

$running = Get-Process -Name "bili-replay-clipper" -ErrorAction SilentlyContinue
if ($running) {
    Write-Host "==> Closing running bili-replay-clipper.exe..." -ForegroundColor Yellow
    $running | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 600
}

Write-Host "==> Building signed NSIS installer for $tag..." -ForegroundColor Cyan
& npx tauri build --bundles nsis
if ($LASTEXITCODE -ne 0) {
    throw "npx tauri build --bundles nsis failed with exit code $LASTEXITCODE"
}

$nsisDir = Join-Path $repoRoot "src-tauri\target\release\bundle\nsis"
$setupSrc = Get-ChildItem -LiteralPath $nsisDir -Filter "*$version*-setup.exe" | Select-Object -First 1
if (-not $setupSrc) {
    $setupSrc = Get-ChildItem -LiteralPath $nsisDir -Filter "*-setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
}
if (-not $setupSrc) {
    throw "未在 $nsisDir 找到生成的 NSIS 安装包"
}

$sigSrcPath = "$($setupSrc.FullName).sig"
if (-not (Test-Path -LiteralPath $sigSrcPath)) {
    throw "未找到签名文件：$sigSrcPath（请确认 bundle.createUpdaterArtifacts = true）"
}

$relDir = Join-Path $repoRoot "release"
if (-not (Test-Path -LiteralPath $relDir)) {
    New-Item -ItemType Directory -Path $relDir | Out-Null
}

# Use pure ASCII filenames so GitHub Release asset URLs never break on non-ASCII chars
$asciiSetupName = "bili-replay-clipper_${version}_x64-setup.exe"
$asciiSetupPath = Join-Path $relDir $asciiSetupName
$asciiSigPath = "$asciiSetupPath.sig"
Copy-Item -LiteralPath $setupSrc.FullName -Destination $asciiSetupPath -Force
Copy-Item -LiteralPath $sigSrcPath -Destination $asciiSigPath -Force

$portableZipName = "bili-replay-clipper-v${version}-windows-x64-portable.zip"
$portableZipPath = Join-Path $relDir $portableZipName
if (Test-Path -LiteralPath $portableZipPath) {
    Remove-Item -LiteralPath $portableZipPath -Force
}
$exePath = Join-Path $repoRoot "src-tauri\target\release\bili-replay-clipper.exe"
Compress-Archive -Path $exePath, (Join-Path $repoRoot "README.md") -DestinationPath $portableZipPath -Force

$signature = (Get-Content -LiteralPath $asciiSigPath -Raw -Encoding UTF8).Trim()
$pubDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$downloadUrl = "https://github.com/Eir-studio/bili-replay-clipper/releases/download/$tag/$asciiSetupName"

$latestObj = [ordered]@{
    version   = $version
    notes     = $Notes
    pub_date  = $pubDate
    platforms = [ordered]@{
        "windows-x86_64" = [ordered]@{
            signature = $signature
            url       = $downloadUrl
        }
    }
}
$latestPath = Join-Path $relDir "latest.json"
$latestJson = $latestObj | ConvertTo-Json -Depth 6
[System.IO.File]::WriteAllText($latestPath, $latestJson, [System.Text.UTF8Encoding]::new($false))

Write-Host "    [OK] Installer : $asciiSetupPath" -ForegroundColor Green
Write-Host "    [OK] Signature : $asciiSigPath" -ForegroundColor Green
Write-Host "    [OK] Portable  : $portableZipPath" -ForegroundColor Green
Write-Host "    [OK] Manifest  : $latestPath" -ForegroundColor Green

if ($Publish) {
    Write-Host "==> Publishing GitHub Release $tag..." -ForegroundColor Cyan
    $exists = $false
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & gh release view $tag *> $null
    $viewExit = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    if ($viewExit -eq 0) {
        $exists = $true
    }
    if ($exists) {
        & gh release upload $tag $asciiSetupPath $asciiSigPath $portableZipPath $latestPath --clobber
        if ($LASTEXITCODE -ne 0) { throw "gh release upload failed" }
        & gh release edit $tag --title "B站录播智剪 $tag" --notes $Notes --latest
        if ($LASTEXITCODE -ne 0) { throw "gh release edit failed" }
    } else {
        & gh release create $tag $asciiSetupPath $asciiSigPath $portableZipPath $latestPath --title "B站录播智剪 $tag" --notes $Notes --latest
        if ($LASTEXITCODE -ne 0) { throw "gh release create failed" }
    }
    Write-Host "    [OK] Published: https://github.com/Eir-studio/bili-replay-clipper/releases/tag/$tag" -ForegroundColor Green
}
