param(
    [switch]$Launch
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$cargoToml = Get-Content -LiteralPath (Join-Path $repoRoot "src-tauri\Cargo.toml") -Raw
$pkgName = "desktop-workbench-template"
if ($cargoToml -match '(?m)^name\s*=\s*"([^"]+)"') {
    $pkgName = $Matches[1]
}

$exePath = Join-Path $repoRoot "src-tauri\target\release\$pkgName.exe"

$running = Get-Process -Name $pkgName -ErrorAction SilentlyContinue
if ($running) {
    Write-Host "==> Closing existing $pkgName.exe..." -ForegroundColor Yellow
    $running | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 350
}

$preBuildTime = (Get-Date).AddSeconds(-2)

Write-Host "==> Building Tauri release executable (with embedded frontend assets)..." -ForegroundColor Cyan
& npx tauri build --no-bundle
if ($LASTEXITCODE -ne 0) {
    throw "npx tauri build --no-bundle failed with exit code $LASTEXITCODE"
}

if (-not (Test-Path -LiteralPath $exePath)) {
    throw "Release executable not found at $exePath"
}

$item = Get-Item -LiteralPath $exePath
if ($item.LastWriteTime -lt $preBuildTime) {
    throw "Release executable timestamp ($($item.LastWriteTime)) was not updated by this build!"
}

Write-Host "    [OK] Built: $($item.FullName) ($($item.Length) bytes, $($item.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss')))" -ForegroundColor Green

if ($Launch) {
    Write-Host "==> Launching $pkgName..." -ForegroundColor Cyan
    Start-Process -FilePath $exePath -WorkingDirectory $repoRoot
    Start-Sleep -Milliseconds 1200
    $proc = Get-Process -Name $pkgName -ErrorAction SilentlyContinue
    if ($proc) {
        Write-Host "    [OK] Launched (PID $($proc.Id))." -ForegroundColor Green
    } else {
        Write-Host "    [WARN] Process not detected after launch." -ForegroundColor Yellow
    }
}
