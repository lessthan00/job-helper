; BOSS 职位整理助手 · NSIS 安装包
; 构建：node scripts/build.js --nsis
; 设计：
;   - 按用户安装（无需管理员），默认 %LOCALAPPDATA%\Programs\BossJobHelper
;   - 只安装程序文件；数据目录 %LOCALAPPDATA%\BossJobHelper 永不删除
;   - LZMA solid 压缩，安装包体积优先
;   - 复用系统 WebView2 Runtime，不打包 Chromium

Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 64

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "0.5.11"
!endif
!ifndef SRCDIR
  !define SRCDIR "..\dist"
!endif
!ifndef OUTFILE
  !define OUTFILE "..\dist\BossJobHelper-Setup-${APP_VERSION}.exe"
!endif

!define APP_NAME "BOSS 职位整理助手"
!define APP_EXE "BossJobHelper.exe"
!define APP_PUBLISHER "BossJobHelper"
!define APP_REGKEY "Software\BossJobHelper"
!define UNINST_REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\BossJobHelper"

Name "${APP_NAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\BossJobHelper"
InstallDirRegKey HKCU "${APP_REGKEY}" "InstallDir"
RequestExecutionLevel user
BrandingText "${APP_NAME} ${APP_VERSION}"
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME} 安装程序"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "Local use only"

!define MUI_ABORTWARNING
!define MUI_ICON "${NSISDIR}\Contrib\Graphics\Icons\modern-install.ico"
!define MUI_UNICON "${NSISDIR}\Contrib\Graphics\Icons\modern-uninstall.ico"

!define MUI_WELCOMEPAGE_TITLE "${APP_NAME}"
!define MUI_WELCOMEPAGE_TEXT "本程序在本机运行，复用系统 WebView2 Runtime，不需要云 API。$\r$\n$\r$\n安装到当前用户目录，无需管理员权限。支持覆盖安装：会自动关闭旧版本并保留数据。登录态与采集数据保存在 %LOCALAPPDATA%\BossJobHelper，卸载不会删除。$\r$\n$\r$\n只读采集，不自动打招呼/投递/发消息。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES

; 注意：不要在这里用 MUI_FINISHPAGE_RUN / SHOWREADME。
; 实测 NSIS 3.12 静默安装 (/S) 时这两个宏会让安装器返回退出码 2。
; 启动入口保留在开始菜单与桌面快捷方式。
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "主程序（必需）" SecMain
  SectionIn RO

  ; 覆盖安装：先结束正在运行的旧版本，避免 exe/原生 host 被占用。
  nsExec::Exec 'taskkill /IM ${APP_EXE} /F'
  Pop $0
  nsExec::Exec 'taskkill /IM webview2-host.exe /F'
  Pop $0
  Sleep 700

  Delete "$INSTDIR\${APP_EXE}"
  RMDir /r "$INSTDIR\native"

  ; WebView2 Runtime 检查：Win11 通常自带；静默安装不弹窗。
  IfSilent webview2_ok
    ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    StrCmp $0 "" 0 webview2_ok
    ReadRegStr $0 HKCU "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    StrCmp $0 "" 0 webview2_ok
    MessageBox MB_ICONINFORMATION|MB_OK "未检测到 Microsoft Edge WebView2 Runtime。$\r$\n$\r$\nWindows 11 通常自带；若被精简或卸载，请先安装 Evergreen Runtime：$\r$\nhttps://developer.microsoft.com/microsoft-edge/webview2/$\r$\n$\r$\n仍可继续安装，程序启动时会再次提示。"
  webview2_ok:

  SetOutPath "$INSTDIR"
  SetOverwrite on

  File "${SRCDIR}\${APP_EXE}"
  File "${SRCDIR}\run-debug.cmd"
  File /r "${SRCDIR}\native"

  ; 安装说明：告诉用户 native/ 不能拆开、数据在哪、如何卸载。
  FileOpen $0 "$INSTDIR\README.txt" w
  FileWrite $0 "${APP_NAME} ${APP_VERSION}$\r$\n"
  FileWrite $0 "========================================$\r$\n"
  FileWrite $0 "1. 直接双击 ${APP_EXE} 启动；不要只复制 exe，native\\ 目录必须同层。$\r$\n"
  FileWrite $0 "2. 首次启动创建独立 WebView2 配置目录：%LOCALAPPDATA%\\BossJobHelper\\WebView2$\r$\n"
  FileWrite $0 "3. 在 BOSS 窗口里扫码登录；未登录时接口返回 code=37 属正常。$\r$\n"
  FileWrite $0 "4. 数据目录：%LOCALAPPDATA%\\BossJobHelper（卸载不会删除）。$\r$\n"
  FileWrite $0 "5. 卸载：设置 → 应用 → 已安装的应用 → ${APP_NAME}，或运行 Uninstall.exe。$\r$\n"
  FileWrite $0 "6. 双击无反应时运行 run-debug.cmd 查看退出码与日志路径。$\r$\n"
  FileClose $0

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\卸载 ${APP_NAME}.lnk" "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "${APP_REGKEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${APP_REGKEY}" "Version" "${APP_VERSION}"
  ; 安装即默认开机自启；用户可在软件里关闭（写 opt_out）。
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "BossJobHelper" '"$INSTDIR\${APP_EXE}" --autostart'

  WriteRegStr HKCU "${UNINST_REGKEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_REGKEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_REGKEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_REGKEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${UNINST_REGKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_REGKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST_REGKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST_REGKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_REGKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINST_REGKEY}" "EstimatedSize" 0

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINST_REGKEY}" "EstimatedSize" "$0"
SectionEnd

Section "桌面快捷方式" SecDesktop
  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
SectionEnd

Section "Uninstall"
  ; 先把当前目录移出安装目录，否则 Windows 会因 cwd 占用而拒绝删除空目录。
  SetOutPath "$TEMP"

  ; 先尝试结束正在运行的程序，避免文件占用导致卸载残留。
  nsExec::Exec 'taskkill /IM ${APP_EXE} /F'
  Pop $0
  Sleep 400

  Delete "$DESKTOP\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APP_NAME}"

  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\run-debug.cmd"
  Delete "$INSTDIR\README.txt"
  RMDir /r "$INSTDIR\native"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "BossJobHelper"
  DeleteRegKey HKCU "${UNINST_REGKEY}"
  DeleteRegKey HKCU "${APP_REGKEY}"

  ; 明确保留用户数据：登录态、SQLite、导出文件。
  IfFileExists "$LOCALAPPDATA\BossJobHelper\*.*" 0 dataKept
    DetailPrint "已保留数据目录：$LOCALAPPDATA\BossJobHelper（如需彻底清除请手动删除）"
  dataKept:
SectionEnd
