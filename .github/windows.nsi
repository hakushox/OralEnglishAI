Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
Name "SpeakNatural ${VERSION}"
OutFile "SpeakNatural-v${VERSION}-Windows-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\SpeakNatural"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "payload\icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION OpenApp
!define MUI_FINISHPAGE_RUN_TEXT "启动 SpeakNatural"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SpeakNatural"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "请使用 Windows x64 或支持 x64 仿真的 Windows 11 ARM64。"
    Abort
  ${EndIf}
FunctionEnd

Function OpenApp
  SetOutPath "$INSTDIR\v${VERSION}"
  Exec '"$OUTDIR\pythonw.exe" -B "$OUTDIR\run_web.py"'
FunctionEnd

Section "安装 SpeakNatural"
  ; 每个版本独立，确认服务能导入后再切换快捷方式。学习档案在安装目录之外。
  SetOutPath "$INSTDIR\v${VERSION}"
  File /r "payload\*"
  ClearErrors
  ExecWait '"$OUTDIR\pythonw.exe" -B -c "from web.server import app"' $0
  IfErrors failed
  IntCmp $0 0 ready
  failed:
    MessageBox MB_ICONSTOP "运行环境检查失败。请确认系统支持 x64 并安装微软 Visual C++ x64 运行库。" /SD IDOK
    IfSilent +2
    ExecShell "open" "https://aka.ms/vs/17/release/vc_redist.x64.exe"
    SetErrorLevel 1
    Abort
  ready:
  CreateShortcut "$SMPROGRAMS\SpeakNatural.lnk" "$OUTDIR\pythonw.exe" '-B "$OUTDIR\run_web.py"' "$OUTDIR\icon.ico"
  CreateShortcut "$DESKTOP\SpeakNatural.lnk" "$OUTDIR\pythonw.exe" '-B "$OUTDIR\run_web.py"' "$OUTDIR\icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "SpeakNatural"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$OUTDIR\icon.ico"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\SpeakNatural.lnk"
  Delete "$DESKTOP\SpeakNatural.lnk"
  DeleteRegKey HKCU "${UNKEY}"
  RMDir /r "$INSTDIR\v${VERSION}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
