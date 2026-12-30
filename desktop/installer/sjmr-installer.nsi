; SJMR Accounting — Windows 10/11 NSIS installer
; One offline Setup.exe (Community edition). Every PC installs the same way; an office client PC is switched to client mode
; inside SJMR afterwards (Network > This PC). Browsers and the Android app need no install.
; books\pgdata is NEVER packed, NEVER overwritten, NEVER deleted.

Unicode true
CRCCheck on
SetCompressor /SOLID lzma
SetCompressorDictSize 32
ManifestDPIAware true
RequestExecutionLevel admin
AllowRootDirInstall false
ShowInstDetails nevershow
ShowUninstDetails nevershow
AutoCloseWindow true

!ifndef APP_SOURCE
  !error "Pass -DAPP_SOURCE=... (packed Windows app folder)"
!endif
!ifndef OUT_EXE
  !define OUT_EXE "SJMR-Accounting-Setup.exe"
!endif
!ifndef PRODUCT_VERSION
  !define PRODUCT_VERSION "2026.9.19.0"
!endif
!ifndef DISPLAY_VERSION
  !define DISPLAY_VERSION "2026.09.19"
!endif
; Fix 827: build number setup compares with the installed copy (UTC, plain integers: YYYYMMDD and HHMM). pack-windows.mjs passes them.
!ifndef BUILD_DATE
  !define BUILD_DATE "20260919"
!endif
!ifndef BUILD_TIME
  !define BUILD_TIME "0"
!endif
!ifndef BUILD_LABEL
  !define BUILD_LABEL "${DISPLAY_VERSION}"
!endif
!ifndef ICON_FILE
  !define ICON_FILE "..\SJMR.ico"
!endif
!ifndef ASSETS
  !define ASSETS "."
!endif
!ifndef PLAN_FILE
  !error "Pass -DPLAN_FILE=... (install plan written by scripts/installer-parts.mjs)"
!endif
!ifndef LOCK_LIST_FILE
  !error "Pass -DLOCK_LIST_FILE=... (list of replacement files from the install plan)"
!endif
!ifndef ESTIMATED_SIZE
  !define ESTIMATED_SIZE "180000"
!endif

!define PRODUCT_NAME "SJMR Accounting"
!define COMPANY_NAME "sonyrpm"
!define REG_APP "Software\SJMR Accounting"
!define REG_SERVER "Software\SJMR Accounting\Server"
!define REG_UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\SJMRAccounting"
!define APP_EXE "sjmracc.exe"
!define OLD_APP_EXE "electron.exe"
!define FIREWALL_RULE "SJMR Accounting LAN"
!define BOOKS_KEEP_TXT "YOUR-BOOKS-WERE-KEPT.txt"

Name "${PRODUCT_NAME}"
BrandingText "${PRODUCT_NAME} — books stay on this PC"
Caption "${PRODUCT_NAME} Setup"
OutFile "${OUT_EXE}"
; Default folders (owner decision 2026-11-02): a folder at the root of the system drive, outside the user profile. A previous
; install keeps the folder it already uses (registry), and the old per-user default is still found for installs made before.
!define DEFAULT_SERVER_DIR "C:\SJMR Accounting"
InstallDir "${DEFAULT_SERVER_DIR}"
InstallDirRegKey HKCU "${REG_APP}" "InstallDir"
Icon "${ICON_FILE}"
UninstallIcon "${ICON_FILE}"

VIProductVersion "${PRODUCT_VERSION}"
VIAddVersionKey "ProductName" "${PRODUCT_NAME}"
VIAddVersionKey "FileDescription" "${PRODUCT_NAME} installer"
VIAddVersionKey "CompanyName" "${COMPANY_NAME}"
VIAddVersionKey "FileVersion" "${DISPLAY_VERSION}"
VIAddVersionKey "ProductVersion" "${DISPLAY_VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright (C) 2026 ${COMPANY_NAME}, GPL-3.0-only"
VIAddVersionKey "Comments" "One offline installer for one PC. Updates never delete books\pgdata."

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"
!include "nsDialogs.nsh"

!insertmacro GetParameters
!insertmacro GetOptions
!insertmacro un.GetParameters
!insertmacro un.GetOptions

!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "${ASSETS}/header.bmp"
!define MUI_HEADERIMAGE_BITMAP_NOSTRETCH
!define MUI_HEADERIMAGE_RIGHT
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ASSETS}/wizard.bmp"
!define MUI_WELCOMEFINISHPAGE_BITMAP_NOSTRETCH
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ASSETS}/wizard.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP_NOSTRETCH
!define MUI_ABORTWARNING
!define MUI_CUSTOMFUNCTION_ABORT AbortSetup
!define MUI_UNABORTWARNING
!define MUI_BGCOLOR 0B1F33
!define MUI_TEXTCOLOR F4FFFE
!define MUI_HEADER_TRANSPARENT_TEXT
; Windows draws the text of a themed checkbox always black, which cannot be read on the dark page: the two boxes of the last page are drawn without the theme.
!define MUI_FORCECLASSICCONTROLS

!define MUI_WELCOMEPAGE_TITLE "SJMR Accounting"
!define MUI_WELCOMEPAGE_TEXT "This is the offline installer for SJMR Accounting Community. No internet is needed after setup.$\r$\n$\r$\nThis computer holds the books.$\r$\n$\r$\nClick Next to continue."

!define MUI_DIRECTORYPAGE_TEXT_TOP "Choose the folder for SJMR Accounting.$\r$\n$\r$\nKeep the same folder as last time so your books stay connected. A different folder starts empty books (the old invoices stay in the previous folder, unused)."
!define MUI_DIRECTORYPAGE_TEXT_DESTINATION "Install folder"

!define MUI_FINISHPAGE_TITLE "SJMR Accounting is installed"
!define MUI_FINISHPAGE_TEXT "Your books stay in $DataDir\books. In a new company you choose the password for the user admin.$\r$\n$\r$\nThe optional install statistics hold a random number and the version, no name and nothing from your books."
; room for a long data folder and the second paragraph; each box has one line (195 dialog units)
!define MUI_FINISHPAGE_TEXT_LARGE
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open SJMR Accounting now"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchApp
; Community Edition: anonymous install count, off by default. Leaving the page saves the choice (install-consent.txt).
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Share install statistics (optional)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION InstallCountTicked

!define MUI_TEXT_INSTALLING_TITLE "Installing SJMR Accounting"
!define MUI_TEXT_INSTALLING_SUBTITLE "Please wait. Your books are not touched."
!define MUI_TEXT_FINISH_TITLE "Installation complete"
!define MUI_TEXT_FINISH_SUBTITLE "SJMR Accounting is ready."
!define MUI_UNCONFIRMPAGE_TEXT_TOP "This removes the program and its shortcuts from this PC.$\r$\n$\r$\nYour books folder is NEVER deleted. Invoices, journals and payroll stay on disk in books\pgdata. Reinstall to the same folder to continue.$\r$\n$\r$\nThe Windows lock on the books folder is taken off, so you can delete or move the folder yourself."

; Data folder (Server only): books, backups and PDFs. Default = program folder.
Var DataDir
Var DataDialog
Var DataText
Var DataBrowse

!define MUI_PAGE_CUSTOMFUNCTION_PRE UpdatePagePre
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_PRE DirectoryPre
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE DirectoryLeave
!insertmacro MUI_PAGE_DIRECTORY
Page custom DataPage DataPageLeave
Page custom DbFoundPage DbFoundPageLeave
Page custom EnginePage EnginePageLeave
!define MUI_PAGE_CUSTOMFUNCTION_SHOW InstShow
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_SHOW UpdateFinishShow
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE InstallCountFinishLeave
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_WELCOME
!insertmacro MUI_UNPAGE_CONFIRM
UninstPage custom un.RemoveAllPage un.RemoveAllPageLeave
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Var PrevInstallDir
Var BooksKeepTemp
Var LegacyDir
Var Migrated
Var Mode
Var OptSilent
; PSQL Phase 6: database engine chosen at install (Server only). "pglite" = Standard (default), "native" = PostgreSQL.
Var Engine
Var NativeFailed
Var NativeKeep
Var OptEngine
Var EngineDialog
Var PcText
; "Compatibility check" (Owner 2026-11-04): optional, started by a button on the database page; progress is read from files the script writes.
Var MainLbl
Var MainNote
Var MainBtn
Var MainHint
Var ChkTitle
Var ChkBar
Var ChkPctLbl
Var ChkStepLbl
Var ChkResult
Var ChkClose
Var ChkTicks
Var ChkShown
Var ChkTarget
Var ChkRunning
Var RadioStandard
Var RadioNative
Var EngineResolved
Var EngineExisting
; Owner 2026-11-03: the setup never acts on a database without asking. PgData = PostgreSQL books exist in the SELECTED data folder;
; PgFilesOk = the PostgreSQL program files in the install folder are complete; DbAction = keep (default) or attach; DbKeep = leave the database alone.
Var PgData
Var PgFilesOk
Var DbAction
Var DbKeep
Var DbDialog
Var RadioKeep
Var RadioAttach
Var OptUpdate
Var OptCloseApproved
Var UpdateResult
Var UpdateDir
Var UpdateOk
Var UpdateCode
Var UpdateMessage
Var UpdateTicks
Var UpdateOpened
Var UpdateStarted
; Owner 2026-11-04: the uninstaller can also remove the books, databases and settings (unchecked by default; /REMOVEALL for a silent uninstall)
Var RemoveAll
Var RemoveAllDialog
Var RemoveAllCheck
Var CmdDir
Var SetupTempDir
; Fix 827: installed-version check. VerChecked = "mode|folder" already asked about; VerAnswer = yes (go on) or no (stop).
Var OptAllowOlder
Var OptInstallCount
Var VerChecked
Var VerAnswer

; ---- Progress bar (Fix 91) -------------------------------------------------------------------------
; Our own bar replaces the stock one (its position follows NSIS's file counter, which is not the real time).
; Overall scale is 0..1000: 0-30 stop and check, 30-920 program files (plan), 920-1000 shortcuts and settings.
Var Bar
Var BarPct
Var BarLast

; One line in %TEMP%\SJMR-Setup.log (the CI smoke step prints it when setup fails).
!macro SetupLog TEXT
  Push $9
  ClearErrors
  FileOpen $9 "$TEMP\SJMR-Setup.log" a
  ${IfNot} ${Errors}
    FileSeek $9 0 END
    FileWrite $9 "${TEXT}$\r$\n"
    FileClose $9
  ${EndIf}
  ClearErrors
  Pop $9
!macroend

!macro Phase PERMILLE TEXT
  !insertmacro SetupLog "Phase ${PERMILLE}: ${TEXT}"
  StrCpy $0 "${PERMILLE}"
  StrCpy $1 "${TEXT}"
  Call SetPhase
!macroend

!macro Progress N
  IntOp $0 ${N} * 890
  IntOp $0 $0 / 1000
  IntOp $0 $0 + 30
  Call SetBar
!macroend

; Automatic updates keep their own window alive after the old app closes.
Function UpdatePagePre
  ${If} $OptUpdate == "1"
    Abort
  ${EndIf}
FunctionEnd

Function WriteUpdateResult
  ${If} $OptUpdate != "1"
    Return
  ${EndIf}
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  ${GetTime} "" "LS" $0 $1 $2 $3 $4 $5 $6
  ClearErrors
  FileOpen $7 $UpdateResult w
  ${IfNot} ${Errors}
    FileWrite $7 '{"ok":$UpdateOk,"code":$UpdateCode,"message":"$UpdateMessage","at":"$2-$1-$0T$4:$5:$6.000Z"}'
    FileClose $7
  ${EndIf}
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function UpdateRestartFailed
  ${NSD_KillTimer} UpdateRestartTick
  StrCpy $UpdateOk "false"
  StrCpy $UpdateCode "5"
  SetErrorLevel 5
  StrCpy $UpdateMessage "Update installed, but SJMR did not reopen. Open SJMR manually."
  Call WriteUpdateResult
  SendMessage $mui.FinishPage.Title ${WM_SETTEXT} 0 "STR:Update needs attention"
  SendMessage $mui.FinishPage.Text ${WM_SETTEXT} 0 "STR:$UpdateMessage"
  EnableWindow $mui.Button.Next 1
  !insertmacro SetupLog "Automatic update: app restart failed"
FunctionEnd

Function UpdateRestartTick
  ${If} $UpdateOpened == "1"
    IntOp $UpdateTicks $UpdateTicks + 1
    ${If} $UpdateTicks >= 3
      ${NSD_KillTimer} UpdateRestartTick
      EnableWindow $mui.Button.Next 1
      SendMessage $HWNDPARENT ${WM_COMMAND} 1 0
    ${EndIf}
    Return
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\server.ready"
    StrCpy $UpdateOpened "1"
    StrCpy $UpdateTicks "0"
    StrCpy $UpdateOk "true"
    StrCpy $UpdateCode "0"
    StrCpy $UpdateMessage "Update installed. SJMR Accounting opened successfully."
    Call WriteUpdateResult
    SendMessage $mui.FinishPage.Title ${WM_SETTEXT} 0 "STR:Update complete"
    SendMessage $mui.FinishPage.Text ${WM_SETTEXT} 0 "STR:100% complete. SJMR is open.$\r$\nThis window will close automatically."
    !insertmacro SetupLog "Automatic update: SJMR reopened"
    Return
  ${EndIf}
  IntOp $UpdateTicks $UpdateTicks + 1
  ${If} $UpdateTicks >= 90
    Call UpdateRestartFailed
  ${EndIf}
FunctionEnd

; ---- Community Edition: anonymous install count (install-consent.txt holds "on" or "off"; the program reads it) ----
; Setup writes it in the install folder and in the data folder. Settings in the program writes the data folder copy
; (a normal user cannot write under Program Files), so the data folder copy is read first.
Function ReadInstallCount
  StrCpy $0 "off"
  ClearErrors
  StrCpy $3 "$INSTDIR\install-consent.txt"
  ${If} $DataDir != ""
  ${AndIf} ${FileExists} "$DataDir\install-consent.txt"
    StrCpy $3 "$DataDir\install-consent.txt"
  ${EndIf}
  FileOpen $1 "$3" r
  IfErrors read_count_done
  FileRead $1 $2
  FileClose $1
  StrCpy $2 $2 2
  ${If} $2 == "on"
    StrCpy $0 "on"
  ${EndIf}
  read_count_done:
FunctionEnd

Function WriteInstallCount
  Exch $1
  Push $0
  ClearErrors
  FileOpen $0 "$INSTDIR\install-consent.txt" w
  ${IfNot} ${Errors}
    FileWrite $0 "$1$\r$\n"
    FileClose $0
  ${EndIf}
  ${If} $DataDir != ""
  ${AndIf} $DataDir != $INSTDIR
    CreateDirectory "$DataDir"
    ClearErrors
    FileOpen $0 "$DataDir\install-consent.txt" w
    ${IfNot} ${Errors}
      FileWrite $0 "$1$\r$\n"
      FileClose $0
    ${EndIf}
  ${EndIf}
  !insertmacro SetupLog "Install count: $1"
  Pop $0
  Pop $1
FunctionEnd

Function InstallCountTicked
  ; Saved in InstallCountFinishLeave, which runs whether the box is ticked or not.
FunctionEnd

Function InstallCountFinishLeave
  ${NSD_GetState} $mui.FinishPage.ShowReadme $0
  ${If} $0 == ${BST_CHECKED}
    Push "on"
  ${Else}
    Push "off"
  ${EndIf}
  Call WriteInstallCount
FunctionEnd

Function UpdateFinishShow
  ; Community Edition: the install count tick shows the saved choice (off by default).
  Call ReadInstallCount
  ${If} $0 == "off"
    SendMessage $mui.FinishPage.ShowReadme ${BM_SETCHECK} ${BST_UNCHECKED} 0
  ${Else}
    SendMessage $mui.FinishPage.ShowReadme ${BM_SETCHECK} ${BST_CHECKED} 0
  ${EndIf}
  ${If} $OptUpdate != "1"
    Return
  ${EndIf}
  ; The normal Finish checkbox must not launch a second copy when the window closes.
  SendMessage $mui.FinishPage.Run ${BM_SETCHECK} ${BST_UNCHECKED} 0
  ShowWindow $mui.FinishPage.Run ${SW_HIDE}
  EnableWindow $mui.Button.Next 0
  SendMessage $mui.FinishPage.Title ${WM_SETTEXT} 0 "STR:Update installed"
  SendMessage $mui.FinishPage.Text ${WM_SETTEXT} 0 "STR:100% installed. Opening SJMR Accounting...$\r$\nYour books have been kept."
  StrCpy $UpdateTicks "0"
  StrCpy $UpdateOpened ""
  ; StopApp has finished; only a new server can now create this readiness marker.
  Delete "$INSTDIR\server.ready"
  ${If} ${FileExists} "$INSTDIR\server.ready"
    Call UpdateRestartFailed
    Return
  ${EndIf}
  ClearErrors
  SetOutPath $INSTDIR
  Call LaunchUserApp
  ${If} ${Errors}
    Call UpdateRestartFailed
    Return
  ${EndIf}
  ${NSD_CreateTimer} UpdateRestartTick 1000
FunctionEnd

Function .onGUIEnd
  ${If} $SetupTempDir != ""
  ${AndIf} $SetupTempDir != $INSTDIR
    ; The running installer cannot remove its own mapped EXE. A hidden helper retries after it exits.
    ${If} ${FileExists} "$INSTDIR\node.exe"
    ${AndIf} ${FileExists} "$INSTDIR\update-client.mjs"
      ClearErrors
      ExecShell "open" "$INSTDIR\node.exe" '"$INSTDIR\update-client.mjs" --cleanup-stage "$SetupTempDir" --install-dir "$INSTDIR"' SW_HIDE
      ${If} ${Errors}
        !insertmacro SetupLog "The updater staging cleanup helper could not start."
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $OptUpdate == "1"
    ${NSD_KillTimer} UpdateRestartTick
    ${If} $UpdateMessage == ""
      StrCpy $UpdateOk "false"
      StrCpy $UpdateCode "1"
      StrCpy $UpdateMessage "The update did not complete. See SJMR-Setup.log in the Windows temporary folder."
      Call WriteUpdateResult
    ${EndIf}
  ${EndIf}
FunctionEnd

Function InstShow
  System::Call '*(i 0,i 0,i 0,i 0) p .r1'
  System::Call 'user32::GetWindowRect(p $mui.InstFilesPage.ProgressBar, p r1)'
  System::Call 'user32::MapWindowPoints(p 0, p $mui.InstFilesPage, p r1, i 2)'
  System::Call '*$1(i .r2, i .r3, i .r4, i .r5)'
  System::Free $1
  IntOp $4 $4 - $2
  IntOp $5 $5 - $3
  ShowWindow $mui.InstFilesPage.ProgressBar 0
  System::Call 'user32::CreateWindowEx(i 0, t "msctls_progress32", t "", i 0x50000001, i r2, i r3, i r4, i r5, p $mui.InstFilesPage, p 0, p 0, p 0) p .r6'
  StrCpy $Bar $6
  System::Call 'uxtheme::SetWindowTheme(p $Bar, w "", w "")'
  SendMessage $Bar 0x406 0 1000
  SendMessage $Bar 0x2001 0 0x331F0B
  SendMessage $Bar 0x409 0 0xB4C82A
  StrCpy $BarPct "-1"
  StrCpy $BarLast ""
FunctionEnd

; $0 = permille 0..1000
Function SetBar
  SendMessage $Bar 0x402 $0 0
  IntOp $2 $0 / 10
  ${If} $2 != $BarPct
    StrCpy $BarPct $2
    ${If} $OptUpdate == "1"
      SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:SJMR Accounting Update - $2%"
    ${EndIf}
    SetDetailsPrint textonly
    DetailPrint "$BarLast  $2%"
    SetDetailsPrint none
  ${EndIf}
FunctionEnd

; $0 = permille, $1 = text
Function SetPhase
  StrCpy $BarLast $1
  StrCpy $BarPct "-1"
  SetDetailsPrint both
  Call SetBar
FunctionEnd

Function .onInit
  StrCpy $UpdateDir $INSTDIR
  ; $PLUGINSDIR is empty until a plugin runs or InitPluginsDir is called. A silent setup shows no page (no plugin) before the main
  ; section copies Stop-SJMR.ps1 / Stop-All.ps1 into $PLUGINSDIR, so without this the scripts were not where the commands look.
  InitPluginsDir
  ; A setup started from PowerShell 7 passes on PS7's PSModulePath, and Windows PowerShell 5.1 then cannot load parts of its own
  ; modules (Get-FileHash "not recognized"). Remove it for the scripts setup runs: Windows PowerShell rebuilds its default.
  System::Call 'kernel32::SetEnvironmentVariable(t "PSModulePath", p 0)'
  ; $INSTDIR here is /D= if given, else the saved InstallDir, else the default.
  ; Keep it only when it differs from both, so a saved folder never overrides the
  ; legacy-move logic below.
  StrCpy $CmdDir $INSTDIR
  ReadRegStr $R6 HKCU "${REG_APP}" "InstallDir"
  ${If} $R6 == ""
    StrCpy $R6 "${DEFAULT_SERVER_DIR}"
  ${EndIf}
  ${If} $CmdDir == $R6
  ${OrIf} $CmdDir == "${DEFAULT_SERVER_DIR}"
  ${OrIf} $CmdDir == "$LOCALAPPDATA\SJMRAccounting"
    StrCpy $CmdDir ""
  ${EndIf}
  SetShellVarContext current
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}
  StrCpy $PrevInstallDir ""
  StrCpy $LegacyDir ""
  StrCpy $Migrated "0"
  StrCpy $Mode ""
  StrCpy $OptSilent ""
  StrCpy $SetupTempDir ""
  StrCpy $UpdateStarted ""
  StrCpy $OptAllowOlder ""
  StrCpy $OptInstallCount ""
  StrCpy $VerChecked ""

  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/SJMRUPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $OptUpdate "1"
    SetSilent normal
    ${GetOptions} $R0 "/UPDATERESULT=" $UpdateResult
    ${If} $UpdateResult == ""
      MessageBox MB_OK|MB_ICONSTOP "The automatic update result path is missing. Open the normal installer instead." /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/ALLOWOLDER" $R1
  ${IfNot} ${Errors}
    StrCpy $OptAllowOlder "1"
  ${EndIf}
  ; Community Edition: /INSTALLCOUNT=0 turns the anonymous install count off, /INSTALLCOUNT=1 turns it on.
  ClearErrors
  ${GetOptions} $R0 "/INSTALLCOUNT=" $R1
  ${If} $R1 == "0"
    StrCpy $OptInstallCount "0"
  ${ElseIf} $R1 == "1"
    StrCpy $OptInstallCount "1"
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/SJMRAPPROVED" $R1
  ${IfNot} ${Errors}
    StrCpy $OptCloseApproved "1"
  ${EndIf}
  ; /silent skips the wizard. An explicitly supplied /silent keeps the close confirmation.
  ; Optional isolated staging directory from update-run.ps1. Setup owns only a matching
  ; GUID folder in system temp, and removes its files after the executable can release them.
  ${GetOptions} $R0 "/SETUPTEMP=" $R1
  ${IfNot} ${Errors}
    ${GetFileName} "$EXEDIR" $R2
    StrLen $R3 $R2
    StrCmp $R3 "45" 0 setup_temp_bad
    StrCpy $R4 $R2 13
    StrCmp $R4 "SJMR-Updater-" 0 setup_temp_bad
    StrCmp "$EXEDIR" $R1 0 setup_temp_bad
    StrCmp "$EXEFILE" "SJMR-Accounting-Updater.exe" 0 setup_temp_bad
    StrCpy $SetupTempDir $R1
    Goto setup_temp_done
    setup_temp_bad:
    StrCpy $SetupTempDir ""
    setup_temp_done:
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/silent" $R1
  ${IfNot} ${Errors}
    StrCpy $OptSilent "1"
    SetSilent silent
  ${EndIf}
  ; /ENGINE=standard|postgresql (silent installs and the test kit). Without it: earlier choice on this PC, else Standard.
  ClearErrors
  StrCpy $OptEngine ""
  ${GetOptions} $R0 "/ENGINE=" $R1
  ${If} $R1 == "postgresql"
    StrCpy $OptEngine "native"
  ${ElseIf} $R1 == "standard"
    StrCpy $OptEngine "pglite"
  ${EndIf}
  ; Community edition: this setup always installs a full program. A client PC is switched to client mode inside SJMR afterwards.
  ClearErrors
  ${GetOptions} $R0 "/CLIENT" $R1
  ${IfNot} ${Errors}
    StrCpy $R1 "client"
  ${Else}
    ${GetOptions} $R0 "/MODE=" $R1
  ${EndIf}
  ${If} $R1 == "client"
    MessageBox MB_OK|MB_ICONSTOP "SJMR Accounting Community has no separate Office PC (client) setup.$\r$\n$\r$\nRun setup without /CLIENT, then open SJMR and choose Network > This PC > Use this PC as an office client PC. Setup stopped. Books were not changed." /SD IDOK
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    SetErrorLevel 2
    Abort
  ${EndIf}
  StrCpy $Mode "server"

  ReadRegStr $INSTDIR HKCU "${REG_SERVER}" "InstallDir"
  ReadRegStr $PrevInstallDir HKCU "${REG_SERVER}" "InstallDir"
  ${If} $INSTDIR == ""
    ReadRegStr $R9 HKCU "${REG_APP}" "InstallMode"
    ReadRegStr $PrevInstallDir HKCU "${REG_APP}" "InstallDir"
    ${If} $R9 == "client"
      StrCpy $PrevInstallDir ""
    ${EndIf}
    ${If} $PrevInstallDir == ""
      ReadRegStr $PrevInstallDir HKCU "${REG_UNINST}" "InstallLocation"
    ${EndIf}
    ${If} $PrevInstallDir == ""
      ReadRegStr $PrevInstallDir HKLM "${REG_UNINST}" "InstallLocation"
    ${EndIf}
    Push $PrevInstallDir
    Call TrimSlash
    Pop $PrevInstallDir
    ; $R8 = the new default folder, $R5 = the per-user folder older setups used as their default
    StrCpy $R8 "${DEFAULT_SERVER_DIR}"
    Push $R8
    Call TrimSlash
    Pop $R8
    StrCpy $R5 "$LOCALAPPDATA\SJMRAccounting"
    ${If} $PrevInstallDir == ""
      ${If} ${FileExists} "$R8\books\pgdata"
      ${OrIf} ${FileExists} "$R8\node.exe"
        StrCpy $INSTDIR $R8
        StrCpy $PrevInstallDir $R8
      ${ElseIf} ${FileExists} "$R5\books\pgdata"
      ${OrIf} ${FileExists} "$R5\node.exe"
        StrCpy $INSTDIR $R5
        StrCpy $PrevInstallDir $R5
      ${Else}
        StrCpy $INSTDIR $R8
      ${EndIf}
    ${Else}
      StrCpy $INSTDIR $PrevInstallDir
    ${EndIf}
  ${EndIf}
  ${If} $CmdDir != ""
    StrCpy $INSTDIR $CmdDir
  ${EndIf}
  ${If} $OptUpdate == "1"
    StrCpy $INSTDIR $UpdateDir
    StrCpy $LegacyDir ""
    ${IfNot} ${FileExists} "$INSTDIR\run.mjs"
      MessageBox MB_OK|MB_ICONSTOP "The existing SJMR installation was not found. Update stopped." /SD IDOK
      Abort
    ${EndIf}
    SetSilent normal
  ${EndIf}
  ; Fix 827: same or newer SJMR already installed here -> warn and ask before any page (silent setup uses the /SD answers).
  Call CheckInstalledVersion
  ${If} $VerAnswer == "no"
    !insertmacro SetupLog "Setup aborted (line ${__LINE__}): same or newer version already installed"
    Abort
  ${EndIf}
FunctionEnd

Function TrimSlash
  Exch $0
  Push $1
  StrCpy $1 $0 1 -1
  ${If} $1 == "\"
    StrCpy $0 $0 -1
  ${EndIf}
  Pop $1
  Exch $0
FunctionEnd

; Fix 827: compare this setup with the SJMR already installed in the chosen role and folder.
; Source: the Windows Uninstall key setup writes for that role (HKCU, else HKLM): BuildDate/BuildTime/BuildLabel
; from Fix 827 on; older setups only wrote DisplayVersion (YYYY.MM.DD), so their time of day is unknown and the
; same date counts as the same version. Another folder, or no Uninstall.exe there, counts as not installed.
; Older installed -> no question (normal update). Same -> Yes/No (silent: go on). Newer installed -> Yes/No
; (silent: stop, unless /ALLOWOLDER). Automatic updates started by SJMR itself are never asked.
; Result in $VerAnswer: "yes" = go on, "no" = stop. Each role + folder is asked once.
Function CheckInstalledVersion
  StrCpy $VerAnswer "yes"
  ${If} $OptUpdate == "1"
  ${OrIf} $SetupTempDir != ""
    Return
  ${EndIf}
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $INSTDIR
  Call TrimSlash
  Pop $4
  ${If} $VerChecked == "$Mode|$4"
    Goto ver_check_done
  ${EndIf}
  StrCpy $VerChecked "$Mode|$4"
  StrCpy $6 "${REG_UNINST}"
  ; A missing value sets the error flag: then it is "" (unknown), never 0.
  ReadRegStr $0 HKCU $6 "InstallLocation"
  ${If} $0 != ""
    ReadRegStr $2 HKCU $6 "DisplayVersion"
    ReadRegStr $1 HKCU $6 "BuildLabel"
    ClearErrors
    ReadRegDWORD $3 HKCU $6 "BuildTime"
    ${If} ${Errors}
      StrCpy $3 ""
    ${EndIf}
    ClearErrors
    ReadRegDWORD $5 HKCU $6 "BuildDate"
    ${If} ${Errors}
      StrCpy $5 ""
    ${EndIf}
  ${Else}
    ReadRegStr $0 HKLM $6 "InstallLocation"
    ReadRegStr $2 HKLM $6 "DisplayVersion"
    ReadRegStr $1 HKLM $6 "BuildLabel"
    ClearErrors
    ReadRegDWORD $3 HKLM $6 "BuildTime"
    ${If} ${Errors}
      StrCpy $3 ""
    ${EndIf}
    ClearErrors
    ReadRegDWORD $5 HKLM $6 "BuildDate"
    ${If} ${Errors}
      StrCpy $5 ""
    ${EndIf}
  ${EndIf}
  ClearErrors
  Push $0
  Call TrimSlash
  Pop $0
  ${If} $0 == ""
  ${OrIf} $0 != $4
    Goto ver_check_done
  ${EndIf}
  ${IfNot} ${FileExists} "$4\Uninstall.exe"
    Goto ver_check_done
  ${EndIf}
  ${If} $1 != ""
    StrCpy $2 $1
  ${EndIf}
  ; $5 = installed date (YYYYMMDD), $3 = installed time (HHMM, "" = unknown), $2 = installed version text
  ${If} $5 == ""
    ; Older setup: date from DisplayVersion "YYYY.MM.DD" (anything after it, such as a build suffix, is ignored)
    StrCpy $3 ""
    StrCpy $0 $2 1 4
    StrCpy $1 $2 1 7
    ${If} $0 != "."
    ${OrIf} $1 != "."
      Goto ver_check_done
    ${EndIf}
    StrCpy $0 $2 4
    StrCpy $1 $2 2 5
    StrCpy $5 "$0$1"
    StrCpy $1 $2 2 8
    StrCpy $5 "$5$1"
  ${EndIf}
  StrLen $0 $5
  ${If} $0 != 8
    Goto ver_check_done
  ${EndIf}
  IntOp $0 $5 + 0
  ${If} $0 < 20000000
    Goto ver_check_done
  ${EndIf}
  StrCpy $1 "older"
  ${If} $0 > ${BUILD_DATE}
    StrCpy $1 "newer"
  ${ElseIf} $0 = ${BUILD_DATE}
    ${If} $3 == ""
      StrCpy $1 "same"
    ${ElseIf} $3 > ${BUILD_TIME}
      StrCpy $1 "newer"
    ${ElseIf} $3 = ${BUILD_TIME}
      StrCpy $1 "same"
    ${EndIf}
  ${EndIf}
  !insertmacro SetupLog "Installed version check: $1 (installed $2 in $4, this setup ${BUILD_LABEL})"
  ${If} $1 == "same"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 \
      "This version of SJMR Accounting is already installed.$\r$\n$\r$\nInstalled:  $2$\r$\nThis setup:  ${BUILD_LABEL}$\r$\nFolder:  $4$\r$\n$\r$\nInstall it again (repair)? Your books and settings are kept.$\r$\n$\r$\nYes = install again$\r$\nNo = close setup" \
      /SD IDYES IDYES ver_check_done
    StrCpy $VerAnswer "no"
  ${ElseIf} $1 == "newer"
    ${If} $OptAllowOlder == "1"
      !insertmacro SetupLog "Older version allowed by /ALLOWOLDER"
      Goto ver_check_done
    ${EndIf}
    MessageBox MB_YESNO|MB_ICONSTOP|MB_DEFBUTTON2 \
      "A NEWER version of SJMR Accounting is already installed.$\r$\n$\r$\nInstalled:  $2$\r$\nThis setup:  ${BUILD_LABEL} (older)$\r$\nFolder:  $4$\r$\n$\r$\nInstalling an older version is not recommended. Books saved by the newer version may not open in the older one.$\r$\n$\r$\nInstall the older version anyway?$\r$\n$\r$\nYes = install older version$\r$\nNo = close setup (recommended)" \
      /SD IDNO IDYES ver_check_done
    StrCpy $VerAnswer "no"
  ${EndIf}
  ver_check_done:
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function DirectoryPre
  Call UpdatePagePre
  !insertmacro MUI_HEADER_TEXT "Choose Install Location" "Keep the same folder as last time so your books stay connected."
FunctionEnd

Function PeekInstallRole
  StrCpy $R9 ""
  ClearErrors
  FileOpen $0 "$INSTDIR\installation-role.json" r
  IfErrors peek_role_done
  FileRead $0 $1
  FileClose $0
  StrCpy $2 $1 6 20
  ${If} $2 == "server"
    StrCpy $R9 "server"
  ${ElseIf} $2 == "client"
    StrCpy $R9 "client"
  ${EndIf}
  peek_role_done:
FunctionEnd

Function DirectoryLeave
  Push $INSTDIR
  Call TrimSlash
  Pop $INSTDIR
  Push $PrevInstallDir
  Call TrimSlash
  Pop $R9
  StrCpy $PrevInstallDir $R9

  Call PeekInstallRole
  ${If} $R9 == "client"
    MessageBox MB_OK|MB_ICONSTOP "This folder holds an Office PC (client) install of the paid edition.$\r$\n$\r$\nChoose your main PC folder, or a new folder. Books were not changed."
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    Abort
  ${EndIf}

  IfSilent skip_folder_warn

  Push $LegacyDir
  Call TrimSlash
  Pop $R8
  StrCpy $R7 "${DEFAULT_SERVER_DIR}"
  Push $R7
  Call TrimSlash
  Pop $R7
  ${If} $R8 != ""
  ${AndIf} $INSTDIR == $R7
    Goto skip_folder_warn
  ${EndIf}

  ${If} $PrevInstallDir != ""
  ${AndIf} $PrevInstallDir != $INSTDIR
    ${If} ${FileExists} "$PrevInstallDir\books\pgdata"
    ${AndIfNot} ${FileExists} "$INSTDIR\books\pgdata"
      MessageBox MB_YESNO|MB_ICONEXCLAMATION \
        "You chose a different folder than last time.$\r$\n$\r$\nExisting books are at:$\r$\n$PrevInstallDir\books\pgdata$\r$\n$\r$\nInstalling to:$\r$\n$INSTDIR$\r$\n$\r$\nThis will start a NEW empty database. Your invoices will not appear here. They stay in the previous folder.$\r$\n$\r$\nTo keep using your books, click No and choose:$\r$\n$PrevInstallDir$\r$\n$\r$\nContinue with this new folder?" \
        IDYES skip_folder_warn
      !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
      Abort
    ${ElseIf} ${FileExists} "$PrevInstallDir\books\pgdata"
    ${AndIf} ${FileExists} "$INSTDIR\books\pgdata"
      MessageBox MB_YESNO|MB_ICONEXCLAMATION \
        "Two books folders exist.$\r$\n$\r$\nPrevious:$\r$\n$PrevInstallDir\books\pgdata$\r$\n$\r$\nThis folder:$\r$\n$INSTDIR\books\pgdata$\r$\n$\r$\nThe program will use the books in the folder you selected. The other copy will not open.$\r$\n$\r$\nContinue?" \
        IDYES skip_folder_warn
      !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
      Abort
    ${EndIf}
  ${EndIf}

  skip_folder_warn:
  ; Fix 827: the role or folder changed after setup opened -> check that installation too. No closes setup
  ; (nothing has been stopped or copied yet at this page).
  Call CheckInstalledVersion
  ${If} $VerAnswer == "no"
    !insertmacro SetupLog "Setup closed (line ${__LINE__}): same or newer version already installed"
    Quit
  ${EndIf}
FunctionEnd

Function DefaultDataDir
  ${If} $DataDir == ""
    ReadRegStr $DataDir HKCU "${REG_APP}" "DataDir"
  ${EndIf}
  ${If} $DataDir == ""
    StrCpy $DataDir $INSTDIR
  ${EndIf}
  Push $DataDir
  Call TrimSlash
  Pop $DataDir
FunctionEnd

Function DataPage
  Call UpdatePagePre
  ; Recompute each time so a changed install folder gives the right default.
  StrCpy $DataDir ""
  Call DefaultDataDir
  !insertmacro MUI_HEADER_TEXT "Data folder" "Books, backups and PDFs are kept here."
  nsDialogs::Create 1018
  Pop $DataDialog
  ${If} $DataDialog == error
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0u 100% 44u "Books, backups and PDFs are kept here. Use another drive (for example D:\SJMR-Data) so your books stay safe if Windows is reinstalled.$\r$\n$\r$\nDefault: the program folder."
  Pop $0
  ${NSD_CreateText} 0 52u 76% 13u "$DataDir"
  Pop $DataText
  ${NSD_CreateBrowseButton} 78% 51u 22% 15u "Browse..."
  Pop $DataBrowse
  ${NSD_OnClick} $DataBrowse DataBrowseClick
  ${NSD_CreateLabel} 0 74u 100% 30u "Setup never moves books. To keep the books you already have, leave this as the program folder or choose the folder that already holds them."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function DataBrowseClick
  ${NSD_GetText} $DataText $0
  nsDialogs::SelectFolderDialog "Choose the data folder for SJMR Accounting" "$0"
  Pop $0
  ${If} $0 != error
  ${AndIf} $0 != ""
    ${NSD_SetText} $DataText $0
  ${EndIf}
FunctionEnd

Function DataPageLeave
  ; A changed data folder means the database check must be made again.
  StrCpy $EngineResolved "0"
  ${NSD_GetText} $DataText $DataDir
  Push $DataDir
  Call TrimSlash
  Pop $DataDir
  ${If} $DataDir == ""
    StrCpy $DataDir $INSTDIR
  ${EndIf}
  ${If} $DataDir == $INSTDIR
    Return
  ${EndIf}

  ; Fixed drive of this PC only (no \\server\share, USB stick or mapped network drive).
  StrCpy $0 $DataDir 2
  StrCpy $1 $DataDir 1 1
  StrLen $2 $DataDir
  ${If} $0 == "\\"
  ${OrIf} $1 != ":"
  ${OrIf} $2 < 4
    MessageBox MB_OK|MB_ICONEXCLAMATION "Choose a folder on a fixed drive of this PC (for example D:\SJMR-Data). Network and USB drives are slow and can lose books."
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    Abort
  ${EndIf}
  System::Call 'kernel32::GetDriveType(t "$0\") i .r3'
  ${If} $3 != 3
    MessageBox MB_OK|MB_ICONEXCLAMATION "Choose a folder on a fixed drive of this PC (for example D:\SJMR-Data). Network and USB drives are slow and can lose books."
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    Abort
  ${EndIf}

  ; Not inside the program folder: uninstall removes the program folder.
  StrLen $2 "$INSTDIR\"
  StrCpy $0 $DataDir $2
  ${If} $0 == "$INSTDIR\"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Choose the program folder itself or a folder outside it (for example D:\SJMR-Data)."
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    Abort
  ${EndIf}

  ; Existing books are never moved or split by setup.
  ${If} ${FileExists} "$INSTDIR\books\pgdata"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "Your books are in:$\r$\n$INSTDIR\books$\r$\n$\r$\nMoving books is not done by setup. Keep the program folder as data folder?" IDYES data_keep_program
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    Abort
    data_keep_program:
    StrCpy $DataDir $INSTDIR
    ${NSD_SetText} $DataText $DataDir
    Return
  ${EndIf}

  CreateDirectory "$DataDir"
  ClearErrors
  FileOpen $0 "$DataDir\.sjmr-write-test" w
  IfErrors data_nowrite
  FileWrite $0 "ok"
  FileClose $0
  ClearErrors
  Delete "$DataDir\.sjmr-write-test"
  IfErrors data_nowrite
  Goto data_canwrite
  data_nowrite:
    MessageBox MB_OK|MB_ICONEXCLAMATION "SJMR Accounting cannot write to this folder. Choose another folder."
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    Abort
  data_canwrite:

  ${If} ${FileExists} "$DataDir\books\pgdata"
    IfSilent data_found_done
    MessageBox MB_OK|MB_ICONINFORMATION "Books found in this folder. SJMR Accounting will open these books."
    data_found_done:
  ${EndIf}
FunctionEnd

; JSON string: every \ becomes \\ .
Function JsonPath
  Exch $0
  Push $1
  Push $2
  Push $3
  StrCpy $1 ""
  StrCpy $3 0
  json_path_loop:
    StrCpy $2 $0 1 $3
    StrCmp $2 "" json_path_done
    ${If} $2 == "\"
      StrCpy $1 "$1\"
    ${EndIf}
    StrCpy $1 "$1$2"
    IntOp $3 $3 + 1
    Goto json_path_loop
  json_path_done:
  StrCpy $0 $1
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

Function WriteDataLocation
  ${If} $OptUpdate == "1"
    ; Automatic updates keep the existing data-location file and registry value exactly as they are.
    Return
  ${EndIf}
  Call DefaultDataDir
  ${If} $DataDir == $INSTDIR
    DeleteRegValue HKCU "${REG_APP}" "DataDir"
    Delete "$INSTDIR\data-location.json"
    Return
  ${EndIf}
  CreateDirectory "$DataDir"
  WriteRegStr HKCU "${REG_APP}" "DataDir" "$DataDir"
  Push $DataDir
  Call JsonPath
  Pop $R5
  ClearErrors
  FileOpen $0 "$INSTDIR\data-location.json" w
  IfErrors data_loc_fail
  FileWriteWord $0 0xFEFF
  FileWriteUTF16LE $0 '{"dataDir":"$R5"}'
  FileClose $0
  Goto data_loc_ok
  data_loc_fail:
    MessageBox MB_OK|MB_ICONSTOP "Could not save the data folder setting. Setup stopped. Books were not changed." /SD IDOK
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    Abort
  data_loc_ok:
FunctionEnd

Function LaunchApp
  Call LaunchUserApp
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONINFORMATION "SJMR could not open in your Windows user profile. Close setup and open SJMR Accounting from the Start menu. Your settings and books are kept." /SD IDOK
  ${EndIf}
FunctionEnd

Function LaunchUserApp
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "/oname=launch-user-app.ps1" "${ASSETS}\launch-user-app.ps1"
  SetOutPath $INSTDIR
  nsExec::ExecToStack /TIMEOUT=30000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -STA -File "$PLUGINSDIR\launch-user-app.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  Pop $1
  ${If} $0 != 0
    !insertmacro SetupLog "App launch in the signed-in user profile failed: $0"
    SetErrors
  ${Else}
    ClearErrors
  ${EndIf}
FunctionEnd


Function StopApp
  ; Windows PowerShell 5.1 drops an empty "" argument after -File, so "-AlsoDir """ left -AlsoDir without a value: a parameter
  ; error (exit 1) on every PC without an old install folder. Pass -AlsoDir only when there is one.
  StrCpy $R8 ""
  ${If} $LegacyDir != ""
    StrCpy $R8 '-AlsoDir "$LegacyDir"'
  ${EndIf}
  ${IfNot} ${FileExists} "$PLUGINSDIR\Stop-SJMR.ps1"
    !insertmacro SetupLog "StopApp: $PLUGINSDIR\Stop-SJMR.ps1 is missing; nothing to close, continuing."
    Return
  ${EndIf}
  ${If} ${Silent}
  ${AndIf} $OptSilent != "1"
  ${OrIf} $OptUpdate == "1"
  ${OrIf} $OptCloseApproved == "1"
    nsExec::ExecToStack /TIMEOUT=120000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -STA -File "$PLUGINSDIR\Stop-SJMR.ps1" -Mode Stop -InstallDir "$INSTDIR" $R8'
  ${Else}
    nsExec::ExecToStack /TIMEOUT=120000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -STA -File "$PLUGINSDIR\Stop-SJMR.ps1" -Mode Stop -Prompt -InstallDir "$INSTDIR" $R8'
  ${EndIf}
  Pop $0
  Pop $1
  DetailPrint "Close SJMR Accounting: result $0"
  !insertmacro SetupLog "StopApp: result $0 (InstallDir $INSTDIR, $R8)$\r$\n$1"
  StrCpy $UpdateStarted "1"
  ${If} $0 == "2"
    MessageBox MB_OK "Setup was cancelled. SJMR Accounting is still running." /SD IDOK
    !insertmacro SetupLog "Setup stops with exit code 2 (line ${__LINE__})"
    SetErrorLevel 2
    Abort
  ${EndIf}
  ; Only 3 means the program is verifiably still running after the close: stop before any file is replaced.
  ; Anything else (0, a PowerShell error, "error", "timeout") is logged and setup goes on: nothing of SJMR was found running.
  ${If} $0 == "3"
    ${If} ${Silent}
      !insertmacro SetupLog "Setup stops with exit code 4 (line ${__LINE__})"
      SetErrorLevel 4
      Abort
    ${EndIf}
    MessageBox MB_OK|MB_ICONSTOP "SJMR could not close safely (it is still running). Setup has stopped before replacing files." /SD IDOK
    !insertmacro SetupLog "Setup stops with exit code 4 (line ${__LINE__})"
    SetErrorLevel 4
    Abort
  ${EndIf}
  Sleep 400
FunctionEnd

; Stops every SJMR process before files are replaced (stop-all.ps1). A message only when something truly cannot be stopped,
; naming the program and its PID. Silent setups never show it: they stop with exit code 3 and the reason in SJMR-Setup.log.
Function StopAllSjmr
  StrCpy $R8 ""
  ${If} $LegacyDir != ""
    StrCpy $R8 '-AlsoDir "$LegacyDir"'
  ${EndIf}
  ; Protect this exact setup process only. Its elevated temp copy is outside the install root,
  ; and the PID check also protects a legacy one under <install>\updates.
  System::Call 'kernel32::GetCurrentProcessId() i .r0'
  StrCpy $R9 $0
  stop_all_retry:
  nsExec::ExecToStack /TIMEOUT=300000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Stop-All.ps1" -Action Stop -InstallDir "$INSTDIR" -StateFile "$PLUGINSDIR\stop-all-state.json" -BlockedFile "$PLUGINSDIR\stop-all-blocked.txt" -SkipProcessId $R9 -SetupPath "$EXEPATH" -LockList "$PLUGINSDIR\install-locks.txt" $R8'
  Pop $0
  Pop $1
  !insertmacro SetupLog "StopAllSjmr: result $0$\r$\n$1"
  ${If} $0 == 0
    Return
  ${EndIf}
  StrCpy $2 "The setup preparation helper failed (code $0).$\r$\n$1"
  ClearErrors
  FileOpen $3 "$PLUGINSDIR\stop-all-blocked.txt" r
  ${IfNot} ${Errors}
    FileRead $3 $2
    FileClose $3
  ${EndIf}
  ${If} ${Silent}
    !insertmacro SetupLog "Setup stops with exit code 3 (line ${__LINE__}): $2"
    Call RestoreSjmrServices
    SetErrorLevel 3
    Abort
  ${EndIf}
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION|MB_DEFBUTTON1 "Setup could not prepare the program files:$\r$\n$\r$\n$2$\r$\n$\r$\nRetry after resolving the reason above. Cancel stops setup; nothing was replaced." /SD IDCANCEL IDRETRY stop_all_retry
  !insertmacro SetupLog "Setup stops with exit code 3 (line ${__LINE__}): $2"
  Call RestoreSjmrServices
  SetErrorLevel 3
  Abort
FunctionEnd

; Puts the SJMR service start types back and starts them again when they were running before setup.
Function RestoreSjmrServices
  ${If} ${FileExists} "$PLUGINSDIR\stop-all-state.json"
    nsExec::ExecToStack /TIMEOUT=180000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Stop-All.ps1" -Action Finish -InstallDir "$INSTDIR" -StateFile "$PLUGINSDIR\stop-all-state.json"'
    Pop $0
    Pop $1
    !insertmacro SetupLog "RestoreSjmrServices: result $0$\r$\n$1"
  ${Else}
    StrCpy $0 0
  ${EndIf}
FunctionEnd

Function AbortSetup
  Call RestoreSjmrServices
  StrCpy $R1 $0
  ${If} $UpdateStarted == "1"
    StrCpy $UpdateOk "false"
    StrCpy $UpdateCode "2"
    StrCpy $UpdateMessage "The update was cancelled. Services that setup stopped have been restored."
    ${If} $R1 != 0
      StrCpy $UpdateCode "3"
      StrCpy $UpdateMessage "The update was cancelled, but a service could not be restored. See SJMR-Setup.log and use Restart database service if needed."
    ${EndIf}
    Call WriteUpdateResult
    ${If} $R1 != 0
      SetErrorLevel 3
    ${Else}
      SetErrorLevel 2
    ${EndIf}
  ${EndIf}
  !insertmacro SetupLog "Setup cancelled: service restore result $R1"
FunctionEnd

Function .onInstFailed
  Call RestoreSjmrServices
  !insertmacro SetupLog "Setup failed (.onInstFailed)"
  StrCpy $UpdateOk "false"
  StrCpy $UpdateCode "1"
  StrCpy $UpdateMessage "The update failed. See SJMR-Setup.log in the Windows temporary folder."
  Call WriteUpdateResult
FunctionEnd

Function MigrateLegacyBooks
  ${If} $LegacyDir == ""
    Return
  ${EndIf}
  Push $INSTDIR
  Call TrimSlash
  Pop $INSTDIR
  Push $LegacyDir
  Call TrimSlash
  Pop $LegacyDir
  ${If} $LegacyDir == $INSTDIR
    Return
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\books\pgdata"
    Return
  ${EndIf}
  ${If} ${FileExists} "$LegacyDir\books\pgdata"
    CreateDirectory "$INSTDIR"
    ClearErrors
    Rename "$LegacyDir\books" "$INSTDIR\books"
    ${If} ${Errors}
      CreateDirectory "$INSTDIR\books"
      ClearErrors
      CopyFiles /SILENT "$LegacyDir\books\*.*" "$INSTDIR\books"
      ${If} ${Errors}
        MessageBox MB_OK|MB_ICONSTOP "Could not move your books to the SJMR Accounting folder.$\r$\n$\r$\nThey are still here:$\r$\n$LegacyDir\books\pgdata$\r$\n$\r$\nSetup stopped so nothing is lost." /SD IDOK
        !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
        Abort
      ${EndIf}
      ${If} ${FileExists} "$INSTDIR\books\pgdata"
        RMDir /r "$LegacyDir\books"
      ${Else}
        MessageBox MB_OK|MB_ICONSTOP "Books copy did not complete. Original books are still at:$\r$\n$LegacyDir\books\pgdata" /SD IDOK
        !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
        Abort
      ${EndIf}
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\books\pgdata"
      MessageBox MB_OK|MB_ICONSTOP "Books move did not complete. Original books are still at:$\r$\n$LegacyDir\books\pgdata" /SD IDOK
      !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
      Abort
    ${EndIf}
    StrCpy $Migrated "1"
  ${EndIf}
FunctionEnd

; PSQL Phase 6 slice 2b: database engine. The choice sets the default for NEW companies only; each company keeps storage.json.
!define ENGINE_JSON_NATIVE '{"schema":1,"defaultEngine":"native","preview":true}'
!define ENGINE_JSON_PGLITE '{"schema":1,"defaultEngine":"pglite","preview":false}'
!define ENGINE_GUIDE "PostgreSQL - recommended for every business$\r$\nGood: a full database server; stays fast with large books; handles several office PCs working together; very robust and safe after a power cut.$\r$\nDrawbacks: installs a Windows service that always runs and uses more memory; needs administrator approval.$\r$\nBest for: every office, and the choice for growing books, many users or several companies.$\r$\nRecommended PC: 16 GB RAM recommended, 5 GB free disk plus room for books and safety copies; SSD recommended.$\r$\n$\r$\nStandard (PGlite) - optional$\r$\nGood: nothing extra to install, no admin rights needed, uses little memory.$\r$\nDrawbacks: slows down with a lot of data; best when one or a few people use the books at the same time; smaller limits (6 users, 5 companies).$\r$\nBest for: a very small shop on one PC, or a PC where administrator approval is not possible.$\r$\n$\r$\nNot sure? Keep PostgreSQL. You can choose Standard instead if administrator approval is not possible."

; Update (an SJMR install already in $INSTDIR, including silent/automatic updates): the database engine already in use is
; detected and kept. The choice page is skipped and only that engine is updated. The choice page shows on a fresh install only.
Function ResolveEngine
  ${If} $EngineResolved == "1"
    Return
  ${EndIf}
  StrCpy $EngineResolved "1"
  StrCpy $EngineExisting "0"
  StrCpy $Engine "pglite"
  StrCpy $PgData "0"
  StrCpy $PgFilesOk "0"
  StrCpy $DbKeep "0"
  ${If} ${FileExists} "$INSTDIR\installation-role.json"
  ${OrIf} ${FileExists} "$INSTDIR\database-engine.json"
  ${OrIf} ${FileExists} "$INSTDIR\${APP_EXE}"
  ${OrIf} ${FileExists} "$INSTDIR\app-window\${APP_EXE}"
    StrCpy $EngineExisting "1"
  ${EndIf}
  ; An existing database is looked for ONLY in the selected data folder (never from the install folder, a service or an old choice file).
  Call DefaultDataDir
  ${If} ${FileExists} "$DataDir\books\native\pg18\PG_VERSION"
    StrCpy $PgData "1"
  ${EndIf}
  ; The PostgreSQL program files must be complete before anything may start them.
  ${If} ${FileExists} "$INSTDIR\pgsql\bin\postgres.exe"
  ${AndIf} ${FileExists} "$INSTDIR\pgsql\bin\initdb.exe"
  ${AndIf} ${FileExists} "$INSTDIR\pgsql\bin\pg_ctl.exe"
  ${AndIf} ${FileExists} "$INSTDIR\pgsql\bin\pg_dump.exe"
  ${AndIf} ${FileExists} "$INSTDIR\pgsql\bin\pg_restore.exe"
  ${AndIf} ${FileExists} "$INSTDIR\pgsql\bin\pg_controldata.exe"
  ${AndIf} ${FileExists} "$INSTDIR\pgsql\bin\pg_amcheck.exe"
  ${AndIf} ${FileExists} "$INSTDIR\pgsql\bin\psql.exe"
    StrCpy $PgFilesOk "1"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\pgsql\bin\postgres.exe"
    !insertmacro SetupLog "PostgreSQL program files in the install folder: complete=$PgFilesOk (information only, nothing is started because of them)"
  ${EndIf}
  ${If} $EngineExisting == "1"
  ${OrIf} $PgData == "1"
    ; Existing install or existing PostgreSQL books: the database is left alone unless the person chose Attach (the Database page,
    ; or /ENGINE=postgresql in a silent setup, and only with PostgreSQL books present and the program files complete).
    StrCpy $DbKeep "1"
    ${If} $DbAction == "attach"
      StrCpy $DbKeep "0"
    ${ElseIf} ${Silent}
    ${AndIf} $OptEngine == "native"
    ${AndIf} $PgData == "1"
    ${AndIf} $PgFilesOk == "1"
      StrCpy $DbAction "attach"
      StrCpy $DbKeep "0"
    ${EndIf}
    ${If} $DbKeep == "0"
      StrCpy $Engine "native"
      !insertmacro SetupLog "Existing PostgreSQL books: attach chosen"
    ${Else}
      !insertmacro SetupLog "Existing install or database found (PostgreSQL books in the data folder: $PgData): the database is left as it is"
    ${EndIf}
    Return
  ${EndIf}
  ${If} $OptEngine != ""
    StrCpy $Engine $OptEngine
  ${EndIf}
  !insertmacro SetupLog "Fresh install: database engine $Engine"
FunctionEnd

; The database page (Owner 2026-11-03, 2026-11-04). Always shown for interactive setups. With PostgreSQL books in the selected data folder it asks
; what to do with them (nothing is installed, started, stopped or changed unless the person chooses Attach); otherwise it only says that the books
; stay as they are. It carries the optional "Compatibility check" button: nothing is checked unless the person presses it.
Function DbFoundPage
  Call UpdatePagePre
  ${If} ${Silent}
    Abort
  ${EndIf}
  StrCpy $RadioKeep 0
  StrCpy $RadioAttach 0
  StrCpy $ChkRunning "0"
  Call ResolveEngine
  ${If} $PgData == "1"
    !insertmacro MUI_HEADER_TEXT "Database in this data folder" "Setup does not touch your database unless you choose it."
  ${Else}
    !insertmacro MUI_HEADER_TEXT "Database" "Your books stay on this PC. Setup does not change a database."
  ${EndIf}
  nsDialogs::Create 1018
  Pop $DbDialog
  ${If} $DbDialog == error
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    Abort
  ${EndIf}
  ${If} $PgData == "1"
    ${NSD_CreateLabel} 0 0u 100% 30u "PostgreSQL books were found in the data folder you chose:$\r$\n$DataDir$\r$\nThey are not changed by this setup."
    Pop $MainLbl
    ${NSD_CreateRadioButton} 0 36u 100% 20u "Keep my databases as they are (recommended). Only the program files are updated; the database service is not started, stopped or changed."
    Pop $RadioKeep
    ${NSD_CreateRadioButton} 0 60u 100% 20u "Attach the existing PostgreSQL database and start its service (needs administrator approval)."
    Pop $RadioAttach
    ${NSD_SetState} $RadioKeep ${BST_CHECKED}
    StrCpy $MainNote 0
    ${If} $PgFilesOk != "1"
      EnableWindow $RadioAttach 0
      ${NSD_CreateLabel} 0 84u 100% 24u "The PostgreSQL program files in the install folder are incomplete, so Attach is not available. After setup, install the PostgreSQL package from Companies > Database engine."
      Pop $MainNote
    ${EndIf}
  ${Else}
    !ifdef PG_SOURCE
      ${NSD_CreateLabel} 0 0u 100% 40u "No PostgreSQL books were found in the data folder you chose:$\r$\n$DataDir$\r$\nThe next page lets you choose the database."
    !else
      ${NSD_CreateLabel} 0 0u 100% 40u "Standard database. Your books are kept on this PC, in the data folder you chose:$\r$\n$DataDir$\r$\nThis setup does not install or change a database."
    !endif
    Pop $MainLbl
    StrCpy $MainNote 0
  ${EndIf}
  ; the optional check: a button and one line of explanation
  ${NSD_CreateButton} 0 110u 96u 15u "Compatibility check"
  Pop $MainBtn
  ${NSD_OnClick} $MainBtn DbCheckClick
  ${NSD_CreateLabel} 102u 112u 198u 12u "Optional. Checks memory, processor and disk."
  Pop $MainHint
  ; the check view (hidden until the button is pressed)
  ${NSD_CreateLabel} 0 0u 100% 12u "Checking this PC"
  Pop $ChkTitle
  nsDialogs::CreateControl msctls_progress32 ${WS_CHILD}|${WS_VISIBLE} 0 0 22u 100% 12u ""
  Pop $ChkBar
  System::Call 'uxtheme::SetWindowTheme(p $ChkBar, w "", w "")'
  SendMessage $ChkBar 0x406 0 100
  SendMessage $ChkBar 0x2001 0 0xE6E6E6
  SendMessage $ChkBar 0x409 0 0xB4C82A
  ${NSD_CreateLabel} 0 38u 100% 12u "0 %"
  Pop $ChkPctLbl
  ${NSD_CreateLabel} 0 52u 100% 12u "Starting..."
  Pop $ChkStepLbl
  nsDialogs::CreateControl EDIT ${DEFAULT_STYLES}|${WS_TABSTOP}|${WS_VSCROLL}|${ES_MULTILINE}|${ES_READONLY}|${ES_AUTOVSCROLL} ${WS_EX_CLIENTEDGE} 0 16u 100% 90u ""
  Pop $ChkResult
  ${NSD_CreateButton} 0 110u 96u 15u "Back to the options"
  Pop $ChkClose
  ${NSD_OnClick} $ChkClose DbCheckClose
  Call DbShowMain
  !insertmacro SetupLog "Database page: PostgreSQL books in $DataDir = $PgData, program files complete=$PgFilesOk"
  nsDialogs::Show
FunctionEnd

; show / hide helpers: $0 = window handle, $1 = 0 hide or 5 show
Function DbShow
  ${If} $0 != 0
  ${AndIf} $0 != ""
    ShowWindow $0 $1
  ${EndIf}
FunctionEnd

Function DbShowMain
  StrCpy $1 5
  StrCpy $0 $MainLbl
  Call DbShow
  StrCpy $0 $RadioKeep
  Call DbShow
  StrCpy $0 $RadioAttach
  Call DbShow
  StrCpy $0 $MainNote
  Call DbShow
  StrCpy $0 $MainBtn
  Call DbShow
  StrCpy $0 $MainHint
  Call DbShow
  StrCpy $1 0
  StrCpy $0 $ChkTitle
  Call DbShow
  StrCpy $0 $ChkBar
  Call DbShow
  StrCpy $0 $ChkPctLbl
  Call DbShow
  StrCpy $0 $ChkStepLbl
  Call DbShow
  StrCpy $0 $ChkResult
  Call DbShow
  StrCpy $0 $ChkClose
  Call DbShow
FunctionEnd

; $2 = 1 while the check runs (progress controls), 0 = results
Function DbShowCheck
  StrCpy $1 0
  StrCpy $0 $MainLbl
  Call DbShow
  StrCpy $0 $RadioKeep
  Call DbShow
  StrCpy $0 $RadioAttach
  Call DbShow
  StrCpy $0 $MainNote
  Call DbShow
  StrCpy $0 $MainBtn
  Call DbShow
  StrCpy $0 $MainHint
  Call DbShow
  StrCpy $1 5
  StrCpy $0 $ChkTitle
  Call DbShow
  ${If} $2 == 1
    StrCpy $0 $ChkBar
    Call DbShow
    StrCpy $0 $ChkPctLbl
    Call DbShow
    StrCpy $0 $ChkStepLbl
    Call DbShow
    StrCpy $1 0
    StrCpy $0 $ChkResult
    Call DbShow
    StrCpy $0 $ChkClose
    Call DbShow
  ${Else}
    StrCpy $0 $ChkResult
    Call DbShow
    StrCpy $0 $ChkClose
    Call DbShow
    StrCpy $1 0
    StrCpy $0 $ChkBar
    Call DbShow
    StrCpy $0 $ChkPctLbl
    Call DbShow
    StrCpy $0 $ChkStepLbl
    Call DbShow
  ${EndIf}
FunctionEnd

; the wizard's own Back / Next are locked while the check runs ($0 = 0 lock, 1 unlock)
Function DbLockButtons
  Push $1
  GetDlgItem $1 $HWNDPARENT 1
  EnableWindow $1 $0
  GetDlgItem $1 $HWNDPARENT 3
  EnableWindow $1 $0
  Pop $1
FunctionEnd

Function DbCheckClick
  Pop $0
  ${If} $ChkRunning == "1"
    Return
  ${EndIf}
  StrCpy $ChkRunning "1"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "/oname=pc-check.ps1" "${APP_SOURCE}\pc-check.ps1"
  Delete "$PLUGINSDIR\pc-check.txt"
  Delete "$PLUGINSDIR\pc-check.pct"
  Delete "$PLUGINSDIR\pc-check.step"
  Call DefaultDataDir
  StrCpy $R8 "server"
  !insertmacro MUI_HEADER_TEXT "Compatibility check" "Checking memory, processor and disk. This takes a moment."
  ${NSD_SetText} $ChkTitle "Checking this PC"
  ${NSD_SetText} $ChkPctLbl "0 %"
  ${NSD_SetText} $ChkStepLbl "Starting..."
  SendMessage $ChkBar 0x402 0 0
  StrCpy $ChkTicks 0
  StrCpy $ChkShown 0
  StrCpy $ChkTarget 0
  StrCpy $2 1
  Call DbShowCheck
  StrCpy $0 0
  Call DbLockButtons
  ; the fixed script runs hidden and reports its progress in two small files; nothing waits for it here
  ExecShell "open" '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"' '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$PLUGINSDIR\pc-check.ps1" -TextOut "$PLUGINSDIR\pc-check.txt" -ProgressOut "$PLUGINSDIR\pc-check" -InstallDir "$INSTDIR" -DataDir "$DataDir" -Role $R8' SW_HIDE
  ${NSD_CreateTimer} DbCheckTick 150
FunctionEnd

; Every 150 ms: read the two progress files, move the bar toward the reported value (never faster than 3 % a tick, so a fast PC still shows
; a smooth bar), and show the result when the script has written it.
Function DbCheckTick
  IntOp $ChkTicks $ChkTicks + 1
  StrCpy $0 ""
  ${If} ${FileExists} "$PLUGINSDIR\pc-check.pct"
    ClearErrors
    FileOpen $1 "$PLUGINSDIR\pc-check.pct" r
    ${IfNot} ${Errors}
      FileRead $1 $0 20
      FileClose $1
    ${EndIf}
  ${EndIf}
  ${If} $0 != ""
    IntOp $ChkTarget $0 + 0
    ${If} $ChkTarget > 100
      StrCpy $ChkTarget 100
    ${EndIf}
    StrCpy $2 ""
    ClearErrors
    FileOpen $1 "$PLUGINSDIR\pc-check.step" r
    ${IfNot} ${Errors}
      FileRead $1 $2 120
      FileClose $1
    ${EndIf}
    ${If} $2 != ""
      ${NSD_SetText} $ChkStepLbl "$2"
    ${EndIf}
  ${EndIf}
  ${If} $ChkShown < $ChkTarget
    IntOp $ChkShown $ChkShown + 3
    ${If} $ChkShown > $ChkTarget
      StrCpy $ChkShown $ChkTarget
    ${EndIf}
    SendMessage $ChkBar 0x402 $ChkShown 0
    ${NSD_SetText} $ChkPctLbl "$ChkShown %"
  ${EndIf}
  ; finished: the script reached 100 %, the bar shows it and the text file exists
  ${If} $ChkShown >= 100
  ${AndIf} ${FileExists} "$PLUGINSDIR\pc-check.txt"
    Call DbCheckFinish
    Return
  ${EndIf}
  ; no sign of the script after 20 s, or no end after 90 s: say so and let the person go on
  ${If} $ChkTicks > 133
  ${AndIf} $ChkTarget == 0
    Call DbCheckGiveUp
    Return
  ${EndIf}
  ${If} $ChkTicks > 600
    Call DbCheckGiveUp
  ${EndIf}
FunctionEnd

Function DbCheckGiveUp
  ${NSD_KillTimer} DbCheckTick
  StrCpy $PcText "The PC could not be checked. You can continue."
  !insertmacro SetupLog "Compatibility check: no answer (ticks $ChkTicks, progress $ChkTarget)"
  Call DbCheckShowResult
FunctionEnd

Function DbCheckFinish
  ${NSD_KillTimer} DbCheckTick
  StrCpy $PcText "The PC could not be checked. You can continue."
  ClearErrors
  FileOpen $2 "$PLUGINSDIR\pc-check.txt" r
  ${IfNot} ${Errors}
    StrCpy $PcText ""
    pc_read_loop:
      ClearErrors
      FileRead $2 $3
      ${If} ${Errors}
        Goto pc_read_done
      ${EndIf}
      StrCpy $PcText "$PcText$3"
      Goto pc_read_loop
    pc_read_done:
    FileClose $2
  ${EndIf}
  !insertmacro SetupLog "Compatibility check: $PcText"
  Call DbCheckShowResult
FunctionEnd

Function DbCheckShowResult
  StrCpy $ChkRunning "0"
  ${NSD_SetText} $ChkResult "$PcText"
  ${NSD_SetText} $ChkTitle "Result"
  !insertmacro MUI_HEADER_TEXT "Compatibility check" "Advice only. You can always continue."
  StrCpy $2 0
  Call DbShowCheck
  StrCpy $0 1
  Call DbLockButtons
FunctionEnd

Function DbCheckClose
  Pop $0
  ${If} $PgData == "1"
    !insertmacro MUI_HEADER_TEXT "Database in this data folder" "Setup does not touch your database unless you choose it."
  ${Else}
    !insertmacro MUI_HEADER_TEXT "Database" "Your books stay on this PC. Setup does not change a database."
  ${EndIf}
  Call DbShowMain
FunctionEnd

Function DbFoundPageLeave
  ${NSD_KillTimer} DbCheckTick
  ${If} $PgData == "1"
    ${NSD_GetState} $RadioAttach $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $DbAction "attach"
    ${Else}
      StrCpy $DbAction "keep"
    ${EndIf}
  ${EndIf}
  ; Resolve again with the choice (a client PC has no database to resolve).
  StrCpy $EngineResolved "0"
  Call ResolveEngine
FunctionEnd

Function EnginePage
  ; Option B (Owner 2026-11-03): the Standard setup carries no PostgreSQL files, so it never asks for a database. PostgreSQL is chosen
  ; inside the program (Companies > Database engine). A setup that includes the files asks.
  !ifndef PG_SOURCE
    Abort
  !endif
  Call UpdatePagePre
  Call ResolveEngine
  ${If} $EngineExisting == "1"
  ${OrIf} $PgData == "1"
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "Choose the database" "How this main PC keeps the books. PostgreSQL is recommended."
  nsDialogs::Create 1018
  Pop $EngineDialog
  ${If} $EngineDialog == error
    !insertmacro SetupLog "Setup aborted (line ${__LINE__})"
    Abort
  ${EndIf}
  ${NSD_CreateRadioButton} 0 0u 100% 12u "PostgreSQL - recommended"
  Pop $RadioNative
  ${NSD_CreateRadioButton} 0 13u 100% 12u "Standard (PGlite) - optional"
  Pop $RadioStandard
  nsDialogs::CreateControl EDIT ${DEFAULT_STYLES}|${WS_TABSTOP}|${WS_VSCROLL}|${ES_MULTILINE}|${ES_READONLY}|${ES_AUTOVSCROLL} ${WS_EX_CLIENTEDGE} 0 28u 100% 84u "${ENGINE_GUIDE}"
  Pop $0
  ; This PC: installed memory and free disk (shown as a guide only; nothing is blocked).
  System::Call "*(i 64, i 0, l 0, l 0, l 0, l 0, l 0, l 0, l 0) p .r1"
  System::Call "kernel32::GlobalMemoryStatusEx(p r1) i .r2"
  System::Call "*$1(i, i, l .r3)"
  System::Free $1
  System::Int64Op $3 + 536870912
  Pop $3
  System::Int64Op $3 / 1073741824
  Pop $3
  StrCpy $4 $INSTDIR 3
  ${DriveSpace} "$4" "/D=F /S=G" $5
  ${NSD_CreateLabel} 0 115u 100% 12u "This PC: $3 GB RAM, $5 GB free on $4"
  Pop $0
  !insertmacro SetupLog "Choice page: this PC $3 GB RAM, $5 GB free on $4"
  ; Fix 761: PostgreSQL is the default and the recommended database; Standard (PGlite) is an optional choice.
  ${NSD_SetState} $RadioNative ${BST_CHECKED}
  nsDialogs::Show
FunctionEnd

Function EnginePageLeave
  ${NSD_GetState} $RadioNative $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $Engine "native"
  ${Else}
    StrCpy $Engine "pglite"
  ${EndIf}
FunctionEnd

!ifdef PG_SOURCE
; vc_redist: needed by the PostgreSQL zip binaries. Skipped when the x64 runtime is already installed. Explicit working folder.
Function InstallVcRedist
  SetRegView 64
  ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" "Installed"
  SetRegView lastused
  ${If} $0 == 1
    !insertmacro SetupLog "Visual C++ runtime already installed"
    Push 0
    Return
  ${EndIf}
  SetOutPath "$PLUGINSDIR"
  File "/oname=vc_redist.x64.exe" "${VC_REDIST}"
  ExecWait '"$PLUGINSDIR\vc_redist.x64.exe" /install /quiet /norestart /log "$PLUGINSDIR\vc_redist.log"' $1
  !insertmacro SetupLog "Visual C++ runtime setup exit $1"
  ${If} $1 == 0
  ${OrIf} $1 == 1638
  ${OrIf} $1 == 3010
    Push 0
  ${Else}
    Push $1
  ${EndIf}
FunctionEnd

Function InstallNativeAddon
  !insertmacro Phase 930 "Installing PostgreSQL"
  ; One File line per PostgreSQL file (generated by scripts/pack-native.mjs), like the program-file plan.
  !include "${PG_PLAN}"
  Call InstallVcRedist
  Pop $2
  SetOutPath $INSTDIR
  ${If} $2 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "The Microsoft Visual C++ runtime could not be installed (code $2). PostgreSQL was not set up; SJMR Accounting stays on Standard. Your books are not affected." /SD IDOK
    RMDir /r "$INSTDIR\pgsql"
    StrCpy $Engine "pglite"
  ${EndIf}
FunctionEnd
!endif

; Phase 6 slice 3: create (or re-attach) the PostgreSQL cluster in <data>\books\native\pg18 and its SJMR-PostgreSQL service.
; Setup runs as Administrator (RequestExecutionLevel admin). Failure: Standard is kept, setup ends with exit code 6.
Function SetupNativeCluster
  !insertmacro Phase 940 "Setting up the PostgreSQL database"
  Call DefaultDataDir
  !insertmacro SetupLog "Native cluster setup: data folder $DataDir, install folder $INSTDIR"
  ; Laptop 2026-10-31: a per-user folder (C:\Users\<name>\...) gave "StartService FAILED 5". The setup now grants the database
  ; service read access there; a folder outside the user profile (for example C:\SJMR Accounting) is still recommended.
  StrLen $3 $PROFILE
  StrCpy $4 $INSTDIR $3
  ${If} $4 == $PROFILE
    !insertmacro SetupLog "Native cluster setup: install folder is inside the user profile ($PROFILE)"
    MessageBox MB_OK|MB_ICONINFORMATION "SJMR Accounting is being installed inside your user folder. The PostgreSQL service will be given read access to it. For PostgreSQL the folder C:\SJMR Accounting is recommended." /SD IDOK
  ${EndIf}
  nsExec::ExecToStack /TIMEOUT=600000 '"$INSTDIR\node.exe" "$INSTDIR\native-cluster-cli.mjs" setup --root "$DataDir" --install "$INSTDIR"'
  Pop $0
  Pop $1
  !insertmacro SetupLog "Native cluster setup: exit $0$\r$\n$1"
  ${If} $0 == 23
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Another SJMR installation owns this PC's PostgreSQL service.$\r$\n$\r$\nMake THIS install the owner of the service?$\r$\n$\r$\nOnly choose Yes if you intend to stop using PostgreSQL in the other installation. Its folder and books are kept, but that copy cannot use PostgreSQL until its service is set up again.$\r$\n$\r$\nDetails: $1" /SD IDNO IDNO native_service_takeover_done
    !insertmacro SetupLog "Administrator confirmed PostgreSQL service takeover for $INSTDIR"
    nsExec::ExecToStack /TIMEOUT=600000 '"$INSTDIR\node.exe" "$INSTDIR\native-cluster-cli.mjs" setup --root "$DataDir" --install "$INSTDIR" --take-service yes'
    Pop $0
    Pop $1
    !insertmacro SetupLog "Native cluster setup after confirmed takeover: exit $0$\r$\n$1"
    native_service_takeover_done:
  ${EndIf}
  ${If} $0 != 0
    StrCpy $NativeFailed $0
    StrCpy $2 "Setup could not start the PostgreSQL database service."
    ${If} $0 == 22
      StrCpy $2 "The PostgreSQL program files in the install folder are incomplete."
    ${ElseIf} $0 == 21
      StrCpy $2 "Setup could not read its own database settings."
    ${EndIf}
    ${If} $NativeKeep == "1"
      ; Attach was chosen by the person and failed: the database is left exactly as it was.
      !insertmacro SetupLog "Native cluster attach FAILED (exit $0): nothing was changed; setup will end with exit code 6"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$2 Your books are not affected and nothing in them was changed. After setup, install the PostgreSQL package from Companies > Database engine, or run setup again. (Code $0, details in SJMR-Setup.log in the Windows temporary folder.)" /SD IDOK
    ${Else}
      !insertmacro SetupLog "Native cluster setup FAILED (exit $0): Standard kept; setup will end with exit code 6"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$2 SJMR Accounting stays on Standard. Your books are not affected. (Code $0, details in SJMR-Setup.log in the Windows temporary folder.)" /SD IDOK
      StrCpy $Engine "pglite"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function WriteEngineChoice
  ${If} $DbKeep == "1"
    !insertmacro SetupLog "Database engine file left as it is"
    Return
  ${EndIf}
  FileOpen $0 "$INSTDIR\database-engine.json" w
  ${If} $Engine == "native"
    FileWrite $0 '${ENGINE_JSON_NATIVE}'
  ${Else}
    FileWrite $0 '${ENGINE_JSON_PGLITE}'
  ${EndIf}
  FileClose $0
  !insertmacro SetupLog "Database engine: $Engine"
FunctionEnd

Section "SJMR Accounting" SecMain
  SectionIn RO
  SetOutPath $PLUGINSDIR
  File "/oname=Stop-SJMR.ps1" "${APP_SOURCE}\Install-Shortcuts.ps1"
  File "/oname=Stop-All.ps1" "stop-all.ps1"
  File "/oname=install-locks.txt" "${LOCK_LIST_FILE}"
  SetOutPath $INSTDIR
  SetOverwrite on
  SetShellVarContext current

  !insertmacro Phase 5 "Closing SJMR Accounting if it is open"
  Call StopApp
  ; Owner 2026-10-31: setup itself stops EVERY SJMR process (PostgreSQL, app, books server, children).
  !insertmacro Phase 10 "Checking background services and program files"
  Call StopAllSjmr
  !insertmacro Phase 20 "Checking your books folder"
  Call MigrateLegacyBooks
  ; Detect the engine of an existing install before any program file is copied.
  Call ResolveEngine
  !insertmacro Phase 30 "Copying program files"

  ; Program files only. books\ is never in the plan, so pgdata is never packed or replaced.
  ; The plan copies every file in order and moves the progress bar by the work done (bytes + a cost per file).
  ; Fix 763: the web front end and the action bundle are generated folders: the plan below writes every file of them again,
  ; nothing writes into them while the program runs, and they never hold books or settings. Old hashed files
  ; (static\assets, a new name at every build) used to stay for ever, and an old page could load them. Clear them first.
  SetDetailsPrint none
  RMDir /r "$INSTDIR\static"
  RMDir /r "$INSTDIR\functions"
  !include "${PLAN_FILE}"
  SetDetailsPrint both
  SetOutPath $INSTDIR
  !insertmacro Phase 920 "Setting up shortcuts and settings"
  Call ResolveEngine
  ; The data folder is only filled by the Data page; a silent setup skips it, so resolve it here
  ; (registry value of an earlier install, else the install folder) before the native steps use it.
  Call DefaultDataDir
  ${If} $Engine == "native"
    !ifdef PG_SOURCE
      Call InstallNativeAddon
      ${If} $Engine == "native"
        Call SetupNativeCluster
      ${EndIf}
    !else
      ${If} $PgFilesOk == "1"
      ${AndIf} $PgData == "1"
        ; Option B: this setup has no PostgreSQL files. Only when the person chose Attach (and the files are complete) the existing cluster
        ; is attached again (service started, permissions restored); the engine stays PostgreSQL.
        !insertmacro SetupLog "Attach chosen: existing PostgreSQL files and database are attached again (this setup carries no PostgreSQL files)"
        StrCpy $NativeKeep "1"
        Call SetupNativeCluster
      ${Else}
        !insertmacro SetupLog "PostgreSQL asked for but there are no complete PostgreSQL files and books here; nothing was started; Standard kept"
        StrCpy $Engine "pglite"
      ${EndIf}
    !endif
  ${EndIf}
  ; Nothing is deleted automatically: old PostgreSQL files in the install folder stay (the log and About > PC check mention them).
  ${If} $DbKeep == "1"
  ${AndIf} $PgData == "1"
    ; Program files were replaced by this setup: their read-only protection for standard users is put back. Permissions only; the
    ; database service and the books are not touched (the service setup stopped is started again when setup finishes).
    nsExec::ExecToStack /TIMEOUT=180000 '"$INSTDIR\node.exe" "$INSTDIR\native-cluster-cli.mjs" protect --root "$DataDir" --install "$INSTDIR"'
    Pop $0
    Pop $1
    !insertmacro SetupLog "Program file protection put back (database untouched): exit $0$\r$\n$1"
  ${EndIf}
  Call WriteEngineChoice

  ; Older copies ran the program window as electron.exe: remove it once sjmracc.exe is in place.
  ${If} ${FileExists} "$INSTDIR\app-window\${APP_EXE}"
    Delete "$INSTDIR\app-window\${OLD_APP_EXE}"
  ${EndIf}

  ; Retired bat installer leftovers from older copies — do not touch books.
  Delete "$INSTDIR\Install.bat"
  Delete "$INSTDIR\Uninstall.bat"
  Delete "$INSTDIR\Install-SJMR.ps1"

  FileOpen $0 "$INSTDIR\installation-role.json" w
  FileWrite $0 '{"schema":1,"role":"server","id":"sjmr-server"}'
  FileClose $0

  ; Community Edition: the anonymous install count requires explicit consent.
  ${If} $OptInstallCount == "0"
    Push "off"
    Call WriteInstallCount
  ${ElseIf} $OptInstallCount == "1"
    Push "on"
    Call WriteInstallCount
  ${Else}
    ${IfNot} ${FileExists} "$INSTDIR\install-consent.txt"
    ${AndIfNot} ${FileExists} "$DataDir\install-consent.txt"
      Push "off"
      Call WriteInstallCount
    ${EndIf}
  ${EndIf}

  Call WriteDataLocation

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "${REG_SERVER}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${REG_SERVER}" "InstallMode" "server"
  WriteRegStr HKCU "${REG_APP}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${REG_APP}" "InstallMode" "$Mode"
  WriteRegStr HKCU "${REG_UNINST}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "${REG_UNINST}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${REG_UNINST}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegStr HKCU "${REG_UNINST}" "DisplayIcon" "$INSTDIR\SJMR.ico"
  WriteRegStr HKCU "${REG_UNINST}" "Publisher" "${COMPANY_NAME}"
  WriteRegStr HKCU "${REG_UNINST}" "DisplayVersion" "${DISPLAY_VERSION}"
  WriteRegDWORD HKCU "${REG_UNINST}" "BuildDate" ${BUILD_DATE}
  WriteRegDWORD HKCU "${REG_UNINST}" "BuildTime" ${BUILD_TIME}
  WriteRegStr HKCU "${REG_UNINST}" "BuildLabel" "${BUILD_LABEL}"
  WriteRegStr HKCU "${REG_UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKCU "${REG_UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${REG_UNINST}" "NoRepair" 1
  WriteRegDWORD HKCU "${REG_UNINST}" "EstimatedSize" ${ESTIMATED_SIZE}
  ClearErrors
  WriteRegStr HKLM "${REG_UNINST}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKLM "${REG_UNINST}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKLM "${REG_UNINST}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegStr HKLM "${REG_UNINST}" "DisplayIcon" "$INSTDIR\SJMR.ico"
  WriteRegStr HKLM "${REG_UNINST}" "Publisher" "${COMPANY_NAME}"
  WriteRegStr HKLM "${REG_UNINST}" "DisplayVersion" "${DISPLAY_VERSION}"
  WriteRegDWORD HKLM "${REG_UNINST}" "BuildDate" ${BUILD_DATE}
  WriteRegDWORD HKLM "${REG_UNINST}" "BuildTime" ${BUILD_TIME}
  WriteRegStr HKLM "${REG_UNINST}" "BuildLabel" "${BUILD_LABEL}"
  WriteRegStr HKLM "${REG_UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKLM "${REG_UNINST}" "NoModify" 1
  WriteRegDWORD HKLM "${REG_UNINST}" "NoRepair" 1
  WriteRegDWORD HKLM "${REG_UNINST}" "EstimatedSize" ${ESTIMATED_SIZE}

  StrCpy $R9 "Server"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -STA -File "$INSTDIR\Install-Shortcuts.ps1" -Mode Install -InstallDir "$INSTDIR" -Role "$R9"'
  Pop $0
  ${If} $0 != 0
    ${If} ${FileExists} "$INSTDIR\app-window\${APP_EXE}"
      CreateShortCut "$DESKTOP\SJMR Accounting.lnk" "$INSTDIR\app-window\${APP_EXE}" "" "$INSTDIR\SJMR.ico" 0
      CreateShortCut "$SMPROGRAMS\SJMR Accounting.lnk" "$INSTDIR\app-window\${APP_EXE}" "" "$INSTDIR\SJMR.ico" 0
    ${Else}
      CreateShortCut "$DESKTOP\SJMR Accounting.lnk" "$INSTDIR\Start.bat" "" "$INSTDIR\SJMR.ico" 0
      CreateShortCut "$SMPROGRAMS\SJMR Accounting.lnk" "$INSTDIR\Start.bat" "" "$INSTDIR\SJMR.ico" 0
    ${EndIf}
  ${EndIf}

  services_resume_retry:
  ; Audit BUG-05: put the service start types back (stop-all disabled them) and check PostgreSQL runs again.
  Call RestoreSjmrServices
  ${If} $0 == 0
    ; A previous interrupted update may already have left this install's service stopped.
    nsExec::ExecToStack /TIMEOUT=180000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Stop-All.ps1" -Action Finish -InstallDir "$INSTDIR" -StateFile "$PLUGINSDIR\stop-all-state.json" -EnsurePostgresRunning'
    Pop $0
    Pop $1
    !insertmacro SetupLog "Verify installed PostgreSQL service: result $0$\r$\n$1"
  ${EndIf}
  !insertmacro SetupLog "RestoreSjmrServices after copy: result $0"
  ${If} $0 != 0
    ${If} ${Silent}
      !insertmacro SetupLog "Setup stops with exit code 3 (line ${__LINE__})"
      SetErrorLevel 3
      Abort
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Program files were installed, but the SJMR database service could not restart. Retry to start it again. Your books have been kept." /SD IDCANCEL IDRETRY services_resume_retry
    !insertmacro SetupLog "Setup stops with exit code 3 (line ${__LINE__})"
    SetErrorLevel 3
    Abort
  ${EndIf}

  !insertmacro Phase 960 "Allowing other office PCs to connect"
  ; Office LAN (up to 5 client PCs or phones): the rule lets them reach SJMR on this PC. SJMR itself listens on the office
  ; network only after an administrator turns LAN on (Network > LAN); until then it answers this PC only.
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${FIREWALL_RULE}"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${FIREWALL_RULE}" dir=in action=allow program="$INSTDIR\node.exe" enable=yes profile=any'
  Pop $0

  !insertmacro Phase 1000 "Finished"
  ${If} $NativeFailed != ""
    !insertmacro SetupLog "Setup ends with exit code 6 (PostgreSQL setup failed, exit $NativeFailed)"
    SetErrorLevel 6
  ${EndIf}
  ${If} $Migrated == "1"
    IfSilent skip_mig_msg
    MessageBox MB_OK|MB_ICONINFORMATION "Your books were moved to the SJMR Accounting folder.$\r$\n$\r$\nFrom:$\r$\n$LegacyDir$\r$\n$\r$\nTo:$\r$\n$INSTDIR\books\pgdata$\r$\n$\r$\nAll invoices, journals and payroll are intact. The old folder is no longer used."
    skip_mig_msg:
  ${EndIf}
SectionEnd

Function un.RemoveDirKeepBooks
  Push $0
  Push $1
  Push $2
  ClearErrors
  FindFirst $0 $1 "$INSTDIR\*.*"
  ${If} ${Errors}
    Goto rdf_done
  ${EndIf}
  rdf_loop:
    StrCmp $1 "." rdf_next
    StrCmp $1 ".." rdf_next
    StrCmp $1 "books" rdf_next
    StrCmp $1 "Backups" rdf_next
    StrCmp $1 "PDF_SJMR" rdf_next
    StrCmp $1 "data-location.json" rdf_next
    StrCmp $1 "safety-copies" rdf_next
    StrCmp $1 "books-marker.json" rdf_next
    StrCmp $1 "native" rdf_next
    StrCpy $2 "$INSTDIR\$1"
    ${If} ${FileExists} "$2\*.*"
      RMDir /r "$2"
    ${Else}
      Delete "$2"
    ${EndIf}
    rdf_next:
    ClearErrors
    FindNext $0 $1
    ${IfNot} ${Errors}
      Goto rdf_loop
    ${EndIf}
  rdf_done:
  FindClose $0
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function un.UnlockDir
  Exch $0
  Push $1
  ${If} ${FileExists} "$0"
    nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$0" /reset /T /C /Q'
    Pop $1
    ${If} $1 != 0
      StrCpy $R5 "$R5$0$\r$\n"
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
FunctionEnd

Function un.onInit
  StrCpy $RemoveAll "0"
  ${un.GetParameters} $R0
  ClearErrors
  ${un.GetOptions} $R0 "/REMOVEALL" $R1
  ${IfNot} ${Errors}
    StrCpy $RemoveAll "1"
  ${EndIf}
  SetShellVarContext current
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}
FunctionEnd

; ---- "Also remove my data" (Owner 2026-11-04) ----
; An unchecked box on its own page. Ticked, it asks once more (the default answer is No) because the books are deleted for good.
Function un.RemoveAllPage
  ${If} ${Silent}
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "Remove my data too?" "Your books are kept unless you choose otherwise."
  nsDialogs::Create 1018
  Pop $RemoveAllDialog
  ${If} $RemoveAllDialog == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0u 100% 40u "SJMR Accounting will be removed from this PC. Your books, databases and settings are kept by default, so installing again into the same folder continues with them."
  Pop $0
  ${NSD_CreateCheckBox} 0 44u 100% 22u "Also remove my databases, books, safety copies, temporary files and all settings (cannot be undone)"
  Pop $RemoveAllCheck
  ${NSD_CreateLabel} 0 72u 100% 36u "Tick this only if you want nothing of SJMR Accounting left on this PC. Copies of your books that you saved yourself (for example on a USB drive, in the cloud or in a backup folder outside the SJMR folders) are not touched."
  Pop $0
  ${If} $RemoveAll == "1"
    ${NSD_SetState} $RemoveAllCheck ${BST_CHECKED}
  ${Else}
    ${NSD_SetState} $RemoveAllCheck ${BST_UNCHECKED}
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function un.RemoveAllPageLeave
  ${NSD_GetState} $RemoveAllCheck $0
  ${If} $0 != ${BST_CHECKED}
    StrCpy $RemoveAll "0"
    Return
  ${EndIf}
  ReadRegStr $1 HKCU "${REG_APP}" "DataDir"
  StrCpy $2 "$INSTDIR\books"
  ${If} $1 != ""
  ${AndIf} $1 != $INSTDIR
    StrCpy $2 "$2$\r$\n$1\books"
  ${EndIf}
  MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Everything of SJMR Accounting on this PC will be deleted for good:$\r$\n$\r$\n- the books and databases (also PostgreSQL):$\r$\n$2$\r$\n- the safety copies, PDF and backup folders inside the SJMR folders$\r$\n- this PC's settings, saved sign-in details$\r$\n- temporary files$\r$\n$\r$\nThis cannot be undone. Make sure you have a copy of your books somewhere else.$\r$\n$\r$\nDelete everything?" IDYES un_confirm_yes
  ; No: stay on this page; the box stays ticked so the person can untick it
  Abort
  un_confirm_yes:
  StrCpy $RemoveAll "1"
FunctionEnd

!macro UnRemoveName path
  ${If} ${FileExists} "${path}\*.*"
    RMDir /r "${path}"
  ${ElseIf} ${FileExists} "${path}"
    Delete "${path}"
  ${EndIf}
!macroend

; The names the program keeps in a folder next to its program files. The install folder itself is never removed recursively.
!macro UnRemoveDataNames folder
  !insertmacro UnRemoveName "${folder}\books"
  !insertmacro UnRemoveName "${folder}\Backups"
  !insertmacro UnRemoveName "${folder}\PDF_SJMR"
  !insertmacro UnRemoveName "${folder}\safety-copies"
  !insertmacro UnRemoveName "${folder}\native"
  !insertmacro UnRemoveName "${folder}\data-location.json"
  !insertmacro UnRemoveName "${folder}\books-marker.json"
  !insertmacro UnRemoveName "${folder}\${BOOKS_KEEP_TXT}"
!macroend

; Books, databases, settings, temporary files and registry entries. $R6 = the data folder from the registry (may be empty).
; Anything that could not be removed is listed in $R4.
Function un.RemoveEverything
  Push $0
  Push $1
  StrCpy $R4 ""
  !insertmacro UnRemoveDataNames "$INSTDIR"
  ${If} $R6 != ""
  ${AndIf} $R6 != $INSTDIR
    !insertmacro UnRemoveDataNames "$R6"
    RMDir "$R6"
  ${EndIf}
  RMDir "$INSTDIR"
  ${If} ${FileExists} "$INSTDIR\books"
    StrCpy $R4 "$R4$INSTDIR\books$\r$\n"
  ${EndIf}
  ${If} $R6 != ""
  ${AndIf} $R6 != $INSTDIR
  ${AndIf} ${FileExists} "$R6\books"
    StrCpy $R4 "$R4$R6\books$\r$\n"
  ${EndIf}
  ; this PC's settings and saved sign-ins (Electron's data folder)
  RMDir /r "$APPDATA\SJMR Accounting"
  ; the Windows-wide connection's own state (shared program data)
  SetShellVarContext all
  RMDir /r "$APPDATA\SJMR"
  SetShellVarContext current
  ; temporary files of the setup, the updates and the program
  FindFirst $0 $1 "$TEMP\SJMR*"
  un_tmp_loop:
    StrCmp $1 "" un_tmp_done
    ${If} ${FileExists} "$TEMP\$1\*.*"
      RMDir /r "$TEMP\$1"
    ${Else}
      Delete "$TEMP\$1"
    ${EndIf}
    FindNext $0 $1
    Goto un_tmp_loop
  un_tmp_done:
  FindClose $0
  ; every registry entry of the program (the normal uninstall keeps DataDir so a reinstall finds the books)
  DeleteRegKey HKCU "${REG_APP}"
  DeleteRegKey HKCU "${REG_SERVER}"
  Pop $1
  Pop $0
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}

  ${If} ${FileExists} "$INSTDIR\Install-Shortcuts.ps1"
    StrCpy $R9 "Server"
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -STA -File "$INSTDIR\Install-Shortcuts.ps1" -Mode Stop -InstallDir "$INSTDIR" -Role "$R9"'
    Pop $0
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -STA -File "$INSTDIR\Install-Shortcuts.ps1" -Mode Uninstall -InstallDir "$INSTDIR" -Role "$R9"'
    Pop $0
  ${EndIf}
  Sleep 800

  Delete "$DESKTOP\SJMR Accounting — Server.lnk"
  Delete "$DESKTOP\SJMR Accounting.lnk"
  Delete "$SMPROGRAMS\SJMR Accounting — Server.lnk"
  Delete "$SMPROGRAMS\SJMR Accounting.lnk"
  SetShellVarContext all
  Delete "$DESKTOP\SJMR Accounting.lnk"
  Delete "$SMPROGRAMS\SJMR Accounting.lnk"
  SetShellVarContext current
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${FIREWALL_RULE}"'
  Pop $0

  ; Phase 6 slice 3: stop and remove the SJMR-PostgreSQL service. Its data in books\native is kept (re-attached on reinstall).
  ; Pre-merge review finding 6: the service name is fixed, so the uninstaller first checks that the service RUNS FROM THIS install folder
  ; (its program path names $INSTDIR\pgsql\). A service that belongs to another SJMR copy is left alone and the log says so.
  nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$c = Get-CimInstance Win32_Service -Filter \"Name='SJMR-PostgreSQL'\" -ErrorAction SilentlyContinue; if ($$c) { if ($$c.PathName -and $$c.PathName.IndexOf('$INSTDIR\pgsql\', [StringComparison]::OrdinalIgnoreCase) -ge 0) { $$s = Get-Service -Name SJMR-PostgreSQL -ErrorAction SilentlyContinue; if ($$s) { Stop-Service -Name SJMR-PostgreSQL -Force -ErrorAction SilentlyContinue; try { $$s.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(90)) } catch {}; & sc.exe delete SJMR-PostgreSQL } } else { Write-Output 'The database service SJMR-PostgreSQL belongs to another SJMR copy and was left alone.' } }; Get-CimInstance Win32_Process -Filter \"Name='postgres.exe' OR Name='pg_ctl.exe'\" | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith('$INSTDIR\pgsql\', [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { & taskkill.exe /PID $$_.ProcessId /T /F }"`
  Pop $0

  StrCpy $R6 ""
  ; Fix 110: take the Windows account lock off the books and safety copies first. The folders are still kept,
  ; but their owner can now move or delete them. The program puts the lock back on the next start after a reinstall.
  StrCpy $R5 ""
  ReadRegStr $R6 HKCU "${REG_APP}" "DataDir"
  Push "$INSTDIR\books"
  Call un.UnlockDir
  Push "$INSTDIR\safety-copies"
  Call un.UnlockDir
  ${If} $R6 != ""
  ${AndIf} $R6 != $INSTDIR
    Push "$R6\books"
    Call un.UnlockDir
    Push "$R6\safety-copies"
    Call un.UnlockDir
  ${EndIf}
  ${If} $R5 != ""
    IfSilent skip_unlock_warn
    MessageBox MB_OK|MB_ICONEXCLAMATION "The Windows lock could NOT be removed from:$\r$\n$R5$\r$\nYour books are safe and kept. To delete or move them, run Command Prompt as Administrator and type:$\r$\n$\r$\nicacls $\"<folder>$\" /reset /T /C /Q"
    skip_unlock_warn:
  ${EndIf}

  ; Move books aside, remove the program, put books back. Never RMDir books or pgdata.
  StrCpy $BooksKeepTemp "$TEMP\SJMR-Accounting-books-keep-$HWNDPARENT"
  ${If} ${FileExists} "$BooksKeepTemp"
    StrCpy $BooksKeepTemp "$TEMP\SJMR-Accounting-books-keep-$HWNDPARENT-$HWNDPARENT"
  ${EndIf}

  ${If} ${FileExists} "$INSTDIR\books"
    ClearErrors
    Rename "$INSTDIR\books" "$BooksKeepTemp"
    ${If} ${Errors}
      Sleep 1500
      ClearErrors
      Rename "$INSTDIR\books" "$BooksKeepTemp"
    ${EndIf}
    ${If} ${Errors}
      Sleep 1500
      ClearErrors
      Rename "$INSTDIR\books" "$BooksKeepTemp"
    ${EndIf}
  ${EndIf}

  ${If} ${FileExists} "$BooksKeepTemp"
    Call un.RemoveDirKeepBooks
    RMDir "$INSTDIR"
  ${Else}
    ; Books still in place (folder in use). Remove program files around books only.
    Call un.RemoveDirKeepBooks
  ${EndIf}

  ${If} ${FileExists} "$BooksKeepTemp"
  ${AndIf} $RemoveAll == "1"
    ; "Also remove my data" was chosen and confirmed: the books that were moved aside are deleted, not put back
    RMDir /r "$BooksKeepTemp"
  ${EndIf}
  ${If} ${FileExists} "$BooksKeepTemp"
    CreateDirectory "$INSTDIR"
    ClearErrors
    Rename "$BooksKeepTemp" "$INSTDIR\books"
    ${If} ${Errors}
      CreateDirectory "$INSTDIR\books"
      ClearErrors
      CopyFiles /SILENT "$BooksKeepTemp\*.*" "$INSTDIR\books"
      ${If} ${Errors}
        MessageBox MB_OK|MB_ICONSTOP "The program was removed. Your books could not be moved back automatically.$\r$\n$\r$\nThey are still here — do not delete this folder:$\r$\n$BooksKeepTemp$\r$\n$\r$\nCopy it to:$\r$\n$INSTDIR\books"
      ${Else}
        RMDir /r "$BooksKeepTemp"
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ${If} ${FileExists} "$INSTDIR\books"
  ${AndIf} $RemoveAll != "1"
    FileOpen $0 "$INSTDIR\${BOOKS_KEEP_TXT}" w
    FileWrite $0 "SJMR Accounting was uninstalled.$\r$\n$\r$\nYour invoices, journals and payroll are still in the books folder next to this file.$\r$\n$\r$\nPath: $INSTDIR\books\pgdata$\r$\n$\r$\nInstall SJMR Accounting again to THIS same folder to continue with the same books.$\r$\nDo not delete this books folder.$\r$\n"
    FileClose $0
  ${EndIf}

  DeleteRegKey HKCU "${REG_SERVER}"
  ReadRegStr $1 HKCU "${REG_APP}" "DataDir"
  ReadRegStr $0 HKCU "${REG_APP}" "InstallDir"
  ${If} $0 == $INSTDIR
    DeleteRegKey HKCU "${REG_APP}"
    ${If} $1 != ""
      WriteRegStr HKCU "${REG_APP}" "DataDir" "$1"
    ${EndIf}
  ${EndIf}
  DeleteRegKey HKCU "${REG_UNINST}"
  DeleteRegKey HKLM "${REG_UNINST}"

  ${If} $RemoveAll == "1"
    Call un.RemoveEverything
    IfSilent skip_un_msg
    ${If} $R4 != ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "SJMR Accounting was removed, but these folders could not be deleted (a file is in use):$\r$\n$R4$\r$\nRestart the PC and delete them by hand."
    ${Else}
      MessageBox MB_OK "SJMR Accounting and all its books, databases and settings were removed from this PC."
    ${EndIf}
    Goto skip_un_msg
  ${EndIf}
  IfSilent skip_un_msg
  ${If} ${FileExists} "$INSTDIR\books"
    MessageBox MB_OK|MB_ICONINFORMATION "SJMR Accounting was removed.$\r$\n$\r$\nYour books were kept in:$\r$\n$INSTDIR\books\pgdata$\r$\n$\r$\nReinstall to that same folder to continue."
  ${Else}
    MessageBox MB_OK "SJMR Accounting was removed."
  ${EndIf}
  skip_un_msg:
SectionEnd
