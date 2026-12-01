param(
  [switch]$Desktop
)

$ErrorActionPreference = "Stop"

$source = Join-Path $PSScriptRoot "..\dist-next"
if (-not (Test-Path (Join-Path $source "BossJobHelper.exe"))) {
  $source = Join-Path $PSScriptRoot "..\dist"
}
if (-not (Test-Path (Join-Path $source "BossJobHelper.exe"))) {
  throw "找不到 BossJobHelper.exe，请先运行 npm run build。"
}

$dest = Join-Path $env:LOCALAPPDATA "Programs\BossJobHelper"
New-Item -ItemType Directory -Path $dest -Force | Out-Null

Copy-Item (Join-Path $source "BossJobHelper.exe") $dest -Force
Copy-Item (Join-Path $source "native") $dest -Recurse -Force
$debugLauncher = Join-Path $source "run-debug.cmd"
if (Test-Path $debugLauncher) {
  Copy-Item $debugLauncher $dest -Force
}
Copy-Item $PSCommandPath (Join-Path $dest "install.ps1") -Force
$uninstaller = Join-Path $PSScriptRoot "uninstall.ps1"
if (Test-Path $uninstaller) {
  Copy-Item $uninstaller (Join-Path $dest "uninstall.ps1") -Force
}

$startMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
New-Item -ItemType Directory -Path $startMenu -Force | Out-Null
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path $startMenu "BOSS 职位整理助手.lnk"))
$shortcut.TargetPath = Join-Path $dest "BossJobHelper.exe"
$shortcut.WorkingDirectory = $dest
$shortcut.Description = "BOSS 职位整理助手"
$shortcut.Save()

if ($Desktop) {
  $desktop = [Environment]::GetFolderPath("Desktop")
  $desktopShortcut = $shell.CreateShortcut((Join-Path $desktop "BOSS 职位整理助手.lnk"))
  $desktopShortcut.TargetPath = $shortcut.TargetPath
  $desktopShortcut.WorkingDirectory = $dest
  $desktopShortcut.Description = $shortcut.Description
  $desktopShortcut.Save()
}

Write-Host ""
Write-Host "安装完成：$dest"
Write-Host "开始菜单已创建：BOSS 职位整理助手"
Write-Host "数据目录（不会删除）：$env:LOCALAPPDATA\BossJobHelper"
