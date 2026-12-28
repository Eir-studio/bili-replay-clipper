param(
    [Parameter(Mandatory = $true)]
    [string]$Name,
    [Parameter(Mandatory = $true)]
    [string]$Title,
    [int]$Port = 1431,
    [string]$DestRoot = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ($Name -notmatch '^[a-z0-9][a-z0-9-]*$') {
    throw "Name 只能包含小写字母、数字和连字符 (-)，且不能以连字符开头，例如：my-new-tool"
}

$templateRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($DestRoot)) {
    $DestRoot = Split-Path -Parent $templateRoot
}

$targetDir = Join-Path $DestRoot $Name
if (Test-Path -LiteralPath $targetDir) {
    throw "目标目录已存在：$targetDir"
}

$libName = ($Name -replace '-', '_') + "_lib"
$identifier = "com.workbench." + ($Name -replace '-', '')

Write-Host "==> Creating new app '$Title' ($Name) at $targetDir..." -ForegroundColor Cyan
New-Item -ItemType Directory -Path $targetDir | Out-Null

$excludeDirs = @("node_modules", "dist", "target", ".git")
$items = Get-ChildItem -LiteralPath $templateRoot -Force
foreach ($item in $items) {
    if ($excludeDirs -contains $item.Name) { continue }
    $destItem = Join-Path $targetDir $item.Name
    if ($item.PSIsContainer) {
        if ($item.Name -eq "src-tauri") {
            New-Item -ItemType Directory -Path $destItem | Out-Null
            Get-ChildItem -LiteralPath $item.FullName -Force | ForEach-Object {
                if ($_.Name -eq "target") { return }
                Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $destItem $_.Name) -Recurse -Force
            }
        } else {
            Copy-Item -LiteralPath $item.FullName -Destination $destItem -Recurse -Force
        }
    } else {
        Copy-Item -LiteralPath $item.FullName -Destination $destItem -Force
    }
}

function Replace-InFile([string]$Path, [hashtable]$Replacements) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $content = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
    foreach ($key in $Replacements.Keys) {
        $content = $content.Replace($key, $Replacements[$key])
    }
    [System.IO.File]::WriteAllText($Path, $content, [System.Text.UTF8Encoding]::new($false))
}

Replace-InFile (Join-Path $targetDir "package.json") @{
    '"desktop-workbench-template"' = "`"$Name`""
}

Replace-InFile (Join-Path $targetDir "vite.config.ts") @{
    "port: 1430" = "port: $Port"
}

Replace-InFile (Join-Path $targetDir "index.html") @{
    "<title>Desktop Workbench</title>" = "<title>$Title</title>"
}

Replace-InFile (Join-Path $targetDir "src-tauri\Cargo.toml") @{
    'name = "desktop-workbench-template"' = "name = `"$Name`""
    'name = "desktop_workbench_template_lib"' = "name = `"$libName`""
}

Replace-InFile (Join-Path $targetDir "src-tauri\src\main.rs") @{
    "desktop_workbench_template_lib::run()" = "${libName}::run()"
}

Replace-InFile (Join-Path $targetDir "src-tauri\src\lib.rs") @{
    "Desktop Workbench" = $Title
}

Replace-InFile (Join-Path $targetDir "src-tauri\tauri.conf.json") @{
    '"productName": "Desktop Workbench"' = "`"productName`": `"$Title`""
    '"title": "Desktop Workbench"' = "`"title`": `"$Title`""
    '"identifier": "com.workbench.template"' = "`"identifier`": `"$identifier`""
    "http://localhost:1430" = "http://localhost:$Port"
}

Replace-InFile (Join-Path $targetDir "src-tauri\capabilities\default.json") @{
    "Desktop Workbench" = $Title
}

Replace-InFile (Join-Path $targetDir "src\config\workbenchConfig.ts") @{
    'name: "Desktop Workbench"' = "name: `"$Title`""
    'storagePrefix: "desktop-workbench-tpl"' = "storagePrefix: `"$Name`""
}

Write-Host "    [OK] Created: $targetDir" -ForegroundColor Green
Write-Host ""
Write-Host "下一步：" -ForegroundColor Yellow
Write-Host "  cd `"$targetDir`""
Write-Host "  npm install"
Write-Host "  npm run dev        # 前端预览 (http://localhost:$Port)"
Write-Host "  npm run app:update # 编译并启动桌面端 .exe"
