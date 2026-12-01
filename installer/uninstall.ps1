$ErrorActionPreference = "Stop"

$dest = Join-Path $env:LOCALAPPDATA "Programs\BossJobHelper"
$shortcut = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\BOSS 职位整理助手.lnk"
$desktopShortcut = Join-Path ([Environment]::GetFolderPath("Desktop")) "BOSS 职位整理助手.lnk"

foreach ($file in @($shortcut, $desktopShortcut)) {
  if (Test-Path $file) { Remove-Item $file -Force }
}

if (Test-Path $dest) {
  Remove-Item $dest -Recurse -Force
}

Write-Host ""
Write-Host "已移除程序文件。"
Write-Host "数据仍保留在：$env:LOCALAPPDATA\BossJobHelper"
Write-Host "如需彻底删除，请手动删除该目录。"
