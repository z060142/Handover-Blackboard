; Installer of the server edition for Windows: the tray launcher, a bundled Node and the service files.
; Built by scripts/pack-server-exe.mjs, which passes VERSION, STAGE (the files to install), ICON and OUTFILE.
; Per-user install, no admin rights. The boards live in %APPDATA%\handover-blackboard\data (shared with the
; desktop app) and are kept on uninstall.
Unicode true
SetCompressor /SOLID lzma

!include "MUI2.nsh"

!define APPNAME "Handover Blackboard Server"
!define EXE "Handover Blackboard Server.exe"
!define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\HandoverBlackboardServer"

Name "${APPNAME} ${VERSION}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "Software\${APPNAME}" "InstallDir"
RequestExecutionLevel user
BrandingText "${APPNAME} ${VERSION}"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"

!insertmacro MUI_PAGE_LICENSE "${STAGE}\LICENSE"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

; The first is the default; otherwise the one matching the system language is used.
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "TradChinese"
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "Japanese"
!insertmacro MUI_LANGUAGE "Korean"
!insertmacro MUI_LANGUAGE "German"
!insertmacro MUI_LANGUAGE "French"
!insertmacro MUI_LANGUAGE "Spanish"
!insertmacro MUI_LANGUAGE "Italian"
!insertmacro MUI_LANGUAGE "Polish"
!insertmacro MUI_LANGUAGE "Czech"
!insertmacro MUI_LANGUAGE "Arabic"
!insertmacro MUI_LANGUAGE "Hebrew"

; Our own folders and files only: the install folder may be one the user picked that holds other things.
!macro RemoveAppFiles
  RMDir /r "$INSTDIR\server"
  RMDir /r "$INSTDIR\public"
  RMDir /r "$INSTDIR\skill"
  RMDir /r "$INSTDIR\node"
  RMDir /r "$INSTDIR\icons"
  Delete "$INSTDIR\${EXE}"
  Delete "$INSTDIR\package.json"
  Delete "$INSTDIR\AGENT_GUIDE.md"
  Delete "$INSTDIR\README.md"
  Delete "$INSTDIR\README.zh-TW.md"
  Delete "$INSTDIR\LICENSE"
!macroend

Section "Install"
  ; Stop a running copy (it saves the boards first) so its files can be replaced.
  IfFileExists "$INSTDIR\${EXE}" 0 +2
    ExecWait '"$INSTDIR\${EXE}" --quit'
  !insertmacro RemoveAppFiles
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateShortcut "$SMPROGRAMS\${APPNAME}.lnk" "$INSTDIR\${EXE}"
  CreateShortcut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${EXE}"

  WriteRegStr HKCU "Software\${APPNAME}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST}" "DisplayIcon" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  IfFileExists "$INSTDIR\${EXE}" 0 +2
    ExecWait '"$INSTDIR\${EXE}" --quit'
  !insertmacro RemoveAppFiles
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  Delete "$SMPROGRAMS\${APPNAME}.lnk"
  Delete "$DESKTOP\${APPNAME}.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Handover Blackboard Server"
  DeleteRegKey HKCU "${UNINST}"
  DeleteRegKey HKCU "Software\${APPNAME}"
  Delete "$APPDATA\handover-blackboard\server-edition.json"
SectionEnd
