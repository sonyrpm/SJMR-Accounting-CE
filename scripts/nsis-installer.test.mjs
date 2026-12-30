import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NSI = join(ROOT, "desktop", "installer", "sjmr-installer.nsi");
const src = readFileSync(NSI, "utf8");

describe("NSIS installer contracts", () => {
  it("another installation's service is taken over only after confirmation; silent setup keeps the owner", () => {
    const setup = src.slice(src.indexOf("Function SetupNativeCluster"), src.indexOf("FunctionEnd", src.indexOf("Function SetupNativeCluster")));
    assert.match(setup, /\$0 == 23/);
    assert.match(setup, /MB_YESNO\|MB_ICONEXCLAMATION\|MB_DEFBUTTON2/);
    assert.match(setup, /\/SD IDNO IDNO native_service_takeover_done/);
    assert.match(setup, /intend to stop using PostgreSQL in the other installation/);
    assert.ok(setup.indexOf("/SD IDNO") < setup.indexOf("--take-service yes"));
    assert.ok(setup.indexOf("--take-service yes") < setup.indexOf("native_service_takeover_done:"));
  });
  it("automatic updates retain the exact installation and skip setup choices", () => {
    const init = src.slice(src.indexOf("Function .onInit"), src.indexOf("Function TrimSlash"));
    assert.match(init, /StrCpy \$UpdateDir \$INSTDIR/);
    assert.match(init, /GetOptions\} \$R0 "\/SJMRUPDATE"/);
    assert.match(init, /StrCpy \$INSTDIR \$UpdateDir\s+StrCpy \$LegacyDir ""/);
    assert.match(init, /FileExists\} "\$INSTDIR\\run\.mjs"/);
    assert.match(src, /Function WriteDataLocation\s+\$\{If\} \$OptUpdate == "1"\s+;[^\n]*\s+Return/);
    for (const page of ['DirectoryPre', 'DataPage']) {
      assert.ok(src.includes(`Function ${page}\n  Call UpdatePagePre`));
    }
    assert.match(src, /MUI_PAGE_CUSTOMFUNCTION_PRE UpdatePagePre\s+!insertmacro MUI_PAGE_WELCOME/);
    assert.match(src, /MUI_PAGE_CUSTOMFUNCTION_SHOW UpdateFinishShow\s+!define MUI_PAGE_CUSTOMFUNCTION_LEAVE InstallCountFinishLeave\s+!insertmacro MUI_PAGE_FINISH/);
  });

  it("the installer owns percentage, fresh startup detection and saved completion", () => {
    const finish = src.slice(src.indexOf('Function UpdateFinishShow'), src.indexOf('Function .onGUIEnd'));
    assert.match(src, /SJMR Accounting Update - \$2%/);
    assert.match(finish, /BM_SETCHECK\} \$\{BST_UNCHECKED\}/);
    assert.ok(finish.indexOf('Delete "$INSTDIR\\server.ready"') < finish.indexOf("  Call LaunchUserApp"));
    assert.match(finish, /Call LaunchUserApp\s+\$\{If\} \$\{Errors\}/);
    assert.match(finish, /NSD_CreateTimer\} UpdateRestartTick 1000/);
    const tick = src.slice(src.indexOf('Function UpdateRestartTick'), src.indexOf('Function UpdateFinishShow'));
    assert.match(tick, /FileExists\} "\$INSTDIR\\server\.ready"[\s\S]*StrCpy \$UpdateOk "true"[\s\S]*Call WriteUpdateResult/);
    assert.match(tick, /\$UpdateTicks >= 90[\s\S]*Call UpdateRestartFailed/);
    assert.match(tick, /\$UpdateTicks >= 3[\s\S]*WM_COMMAND/);
    assert.match(src, /Function UpdateRestartFailed[\s\S]*StrCpy \$UpdateOk "false"[\s\S]*Call WriteUpdateResult/);
    assert.match(src, /GetTime\} "" "LS"/);
  });

  it("first run and update launch through the interactive desktop, in the signed-in user's profile", () => {
    const launch = src.slice(src.indexOf("Function LaunchApp"), src.indexOf("Function StopApp"));
    assert.match(launch, /Call LaunchUserApp/);
    assert.match(launch, /launch-user-app\.ps1/);
    assert.match(launch, /launch-user-app\.ps1" -InstallDir "\$INSTDIR"'/);
    assert.match(launch, /\$0 != 0[\s\S]*SetErrors/);
    assert.doesNotMatch(launch, /\bExec '/, "no elevated Electron fallback under another administrator's identity");
    const helper = readFileSync(join(ROOT, "desktop/installer/launch-user-app.ps1"), "utf8");
    assert.match(helper, /FindWindowSW\(0, 0, 8,/);
    assert.match(helper, /\$desktop\.Document\.Application\.ShellExecute/);
    assert.doesNotMatch(helper, /Start-Process|RunAs|license\.json/);
  });

  it("never packs or deletes books/pgdata", () => {
    // Fix 91: the program files come from a generated plan (one File line per file); books is never in it.
    assert.match(src, /!include "\$\{PLAN_FILE\}"/);
    assert.doesNotMatch(src, /File \/r/);
    assert.doesNotMatch(src, /RMDir \/r\s+"\$INSTDIR\\books"/);
    assert.doesNotMatch(src, /RMDir \/r\s+"\$INSTDIR\\books\\pgdata"/);
    assert.doesNotMatch(src, /Delete\s+"\$INSTDIR\\books/);
    assert.match(src, /Rename "\$INSTDIR\\books" "\$BooksKeepTemp"/);
    assert.match(src, /Rename "\$BooksKeepTemp" "\$INSTDIR\\books"/);
  });

  it("warns when the user picks a different folder than last time", () => {
    assert.match(src, /You chose a different folder than last time/);
    assert.match(src, /NEW empty database/);
    assert.match(src, /DirectoryLeave/);
    assert.match(src, /PrevInstallDir/);
  });

  it("registers an Apps & Features uninstaller", () => {
    assert.match(src, /CurrentVersion\\Uninstall\\SJMRAccounting/);
    assert.match(src, /WriteUninstaller "\$INSTDIR\\Uninstall\.exe"/);
    assert.match(src, /DisplayName" "\$\{PRODUCT_NAME\}"/);
    assert.match(src, /NoModify/);
  });

  it("creates Desktop, Start menu and taskbar shortcuts with the SJ icon", () => {
    assert.match(src, /Install-Shortcuts\.ps1" -Mode Install/);
    assert.match(src, /-Role "\$R9"/);
    assert.match(src, /CreateShortCut "\$DESKTOP\\SJMR Accounting\.lnk"/);
    assert.match(src, /CreateShortCut "\$SMPROGRAMS\\SJMR Accounting\.lnk"/);
    assert.doesNotMatch(src, /Office PC\.lnk|--client/, "Community Edition: no Office PC shortcut");
    assert.match(src, /SJMR\.ico/);
    const ps1 = readFileSync(join(ROOT, "desktop", "Install-Shortcuts.ps1"), "utf8");
    assert.match(ps1, /taskbarpin/);
    assert.match(ps1, /User Pinned\\TaskBar/);
    assert.match(ps1, /\$AppName\.lnk/);
    assert.doesNotMatch(ps1, /New-OfficeLnk|--client|"Client"/);
    assert.match(ps1, /ValidateSet\("Server"\)/);
  });

  it("lets the user choose the install folder and default keeps existing books", () => {
    assert.match(src, /MUI_PAGE_DIRECTORY/);
    assert.match(src, /!define DEFAULT_SERVER_DIR "C:\\SJMR Accounting"/);
    assert.match(src, /InstallDir "\$\{DEFAULT_SERVER_DIR\}"/);
    assert.match(src, /SJMRAccounting/);
  });

  it("owner decision 2026-11-02: the folder shown at install is C:\\SJMR Accounting; an install in the old per-user folder is still found and kept", () => {
    const init = src.slice(src.indexOf("Function .onInit"), src.indexOf("Function TrimSlash"));
    assert.doesNotMatch(src, /DEFAULT_CLIENT_DIR/);
    assert.doesNotMatch(src, /InstallDir "\$LOCALAPPDATA/);
    // the old per-user default is read only to find an install that already exists there
    assert.match(init, /StrCpy \$R5 "\$LOCALAPPDATA\\SJMRAccounting"/);
    assert.match(init, /\$\{FileExists\} "\$R5\\books\\pgdata"[\s\S]{0,80}\$\{FileExists\} "\$R5\\node\.exe"[\s\S]{0,60}StrCpy \$INSTDIR \$R5/);
    const left = src.split("\n").filter((l) => /\$LOCALAPPDATA\\SJMR/.test(l));
    assert.ok(left.length >= 1 && left.every((l) => /\$R5|\$CmdDir/.test(l)), `only the old-default lookups remain: ${left.join(" | ")}`);
  });

  it("keeps the books-move routine and never leaves books behind", () => {
    assert.match(src, /MigrateLegacyBooks/);
    assert.match(src, /Your books were moved to the SJMR Accounting folder/);
    assert.match(src, /Could not move your books/);
    assert.doesNotMatch(src, /RMDir \/r\s+"\$INSTDIR\\books"/);
  });

  it("confirms once and waits for the books before stopping only this app's processes", () => {
    assert.match(src, /-Mode Stop -Prompt/);
    assert.match(src, /\$OptCloseApproved == "1"[\s\S]*?-Mode Stop/);
    assert.match(src, /Setup was cancelled\. SJMR Accounting is still running/);
    const ps1 = readFileSync(join(ROOT, "desktop", "Install-Shortcuts.ps1"), "utf8");
    assert.match(ps1, /SJMR Accounting is currently running and will be closed/);
    assert.doesNotMatch(ps1, /CloseMainWindow/);
    assert.match(ps1, /\/__desktop\/shutdown[\s\S]*Get-SjmrBooksProcesses[\s\S]*if \(\$books.Count\).*exit 3/);
    assert.match(ps1, /ExecutablePath\.StartsWith/);
    assert.match(ps1, /exit 2/);
    assert.match(ps1, /^'@\s*$/m, "PowerShell here-string closer must be at column 0");
    assert.doesNotMatch(ps1, /\n[ \t]+'@/);
    assert.doesNotMatch(ps1, /\n[ \t]+"@/);
  });

  it("uses SJ hex branding on the installer window", () => {
    assert.match(src, /MUI_ICON "\$\{ICON_FILE\}"/);
    assert.match(src, /wizard\.bmp/);
    assert.match(src, /header\.bmp/);
    assert.match(src, /MUI_BGCOLOR 0B1F33/);
  });

  it("does not ship the old Install.bat flow as the install path", () => {
    assert.match(src, /Delete "\$INSTDIR\\Install\.bat"/);
    assert.match(src, /Delete "\$INSTDIR\\Uninstall\.bat"/);
  });

  it("uninstall never aborts when books is in use; it removes program files around books", () => {
    assert.match(src, /Function un\.RemoveDirKeepBooks/);
    assert.match(src, /Call un\.RemoveDirKeepBooks/);
    assert.match(src, /StrCmp \$1 "books" rdf_next/);
    assert.doesNotMatch(src, /Could not keep the books folder because a file is in use/);
    const unStart = src.indexOf('Section "Uninstall"');
    assert.ok(unStart > 0);
    const un = src.slice(unStart);
    assert.match(un, /-Mode Stop -InstallDir/);
    assert.doesNotMatch(un, /^\s*Abort\s*$/m);
  });

  it("Owner 2026-11-04: the uninstaller can also remove the books, databases and settings; unchecked by default, confirmed once more, never a recursive delete of the install folder", () => {
    assert.match(src, /UninstPage custom un\.RemoveAllPage un\.RemoveAllPageLeave/);
    const page = src.slice(src.indexOf("Function un.RemoveAllPage\n"), src.indexOf("Function un.RemoveAllPageLeave"));
    assert.match(page, /\$\{If\} \$\{Silent\}\s+Abort/, "a silent uninstall asks nothing; it needs the explicit /REMOVEALL switch");
    assert.match(page, /\$\{NSD_SetState\} \$RemoveAllCheck \$\{BST_UNCHECKED\}/, "unchecked by default");
    assert.match(page, /Also remove my databases, books, safety copies, temporary files and all settings \(cannot be undone\)/);
    const leave = src.slice(src.indexOf("Function un.RemoveAllPageLeave"), src.indexOf("!macro UnRemoveName"));
    assert.match(leave, /MB_YESNO\|MB_ICONEXCLAMATION\|MB_DEFBUTTON2/, "the confirmation defaults to No");
    assert.match(leave, /saved sign-in details/); assert.match(leave, /cannot be undone/);
    assert.match(src, /Function un\.onInit\n[\s\S]*\$\{un\.GetOptions\} \$R0 "\/REMOVEALL" \$R1/);
    const un = src.slice(src.indexOf('Section "Uninstall"'));
    assert.match(un, /\$\{AndIf\} \$RemoveAll == "1"\s+; [^\n]*\s+RMDir \/r "\$BooksKeepTemp"/, "books moved aside are deleted only when removal was chosen");
    assert.match(un, /\$\{AndIf\} \$RemoveAll != "1"\s+FileOpen/, "the 'books were kept' note is not written when they were removed");
    assert.ok(un.indexOf("sc.exe delete SJMR-PostgreSQL") < un.indexOf("Call un.RemoveEverything"), "the database service is gone before its data is deleted");
    assert.ok(un.indexOf("Call un.UnlockDir") < un.indexOf("Call un.RemoveEverything"));
    const all = src.slice(src.indexOf("Function un.RemoveEverything"), src.indexOf('Section "Uninstall"'));
    for (const what of ["\\books", "\\safety-copies", "\\native", "\\PDF_SJMR", "\\Backups"]) assert.ok(src.includes(`!insertmacro UnRemoveName "\${folder}${what}"`), what);
    assert.match(all, /RMDir \/r "\$APPDATA\\SJMR Accounting"/); assert.doesNotMatch(all, /SJMRAccountingOffice/);
    assert.match(all, /FindFirst \$0 \$1 "\$TEMP\\SJMR\*"/);
    assert.match(all, /DeleteRegKey HKCU "\$\{REG_APP\}"/);
    assert.doesNotMatch(src, /RMDir \/r "\$INSTDIR"/, "the install folder is never removed recursively");
    assert.doesNotMatch(src, /RMDir \/r "\$R6"/, "the data folder is never removed recursively (it may be a whole drive); only the names the program keeps in it");
    // the default path is untouched: without the switch nothing in the regular flow calls it
    assert.equal((un.match(/Call un\.RemoveEverything/g) || []).length, 1);
    assert.match(un, /\$\{If\} \$RemoveAll == "1"\s+Call un\.RemoveEverything/);
  });

  it("writes the installer through a partial file and verifies the NSIS trailer", () => {
    const pack = readFileSync(join(ROOT, "scripts", "pack-windows.mjs"), "utf8");
    assert.match(pack, /function nsisFirstHeader/);
    assert.match(pack, /NullsoftInst/);
    assert.match(pack, /\.partial/);
    assert.match(pack, /failed integrity check/);
    assert.match(pack, /lengthFollowing/);
  });

  it("keeps the desktop sidebar class as a complete md:flex token", () => {
    const shell = readFileSync(join(ROOT, "src/components/app-shell.tsx"), "utf8");
    assert.match(shell, /"sjmr-side no-print sticky top-0 hidden h-dvh shrink-0 flex-col self-start bg-ink text-ink-fg md:flex"/);
    assert.doesNotMatch(shell, /md:flex\$\{/);
  });

  it("Community edition: no Server or Client page, /CLIENT is refused with the in-program client switch", () => {
    assert.doesNotMatch(src, /ModePage|Client \(Office PC\)|\$Mode == "client"|REG_UNINST_CLIENT|-Client\b/);
    assert.match(src, /StrCpy \$Mode "server"/);
    assert.match(src, /InstallMode/);
    const init = src.slice(src.indexOf("Function .onInit"), src.indexOf("Function TrimSlash"));
    assert.match(init, /GetOptions\} \$R0 "\/CLIENT"[\s\S]*?\$R1 == "client"[\s\S]*?has no separate Office PC \(client\) setup[\s\S]*?Network > This PC[\s\S]*?Abort/);
    assert.match(src, /This folder holds an Office PC \(client\) install of the paid edition/);
    assert.doesNotMatch(readFileSync(join(ROOT, "desktop/installer/launch-user-app.ps1"), "utf8"), /--client|\$Client/);
    // Office LAN: setup replaces the inbound rule for its own node.exe only (SJMR listens on the LAN only after an administrator turns it on).
    assert.match(src, /advfirewall firewall delete rule name="\$\{FIREWALL_RULE\}"'\r?\n {2}Pop \$0\r?\n {2}nsExec::ExecToLog 'netsh advfirewall firewall add rule name="\$\{FIREWALL_RULE\}" dir=in action=allow program="\$INSTDIR\\node\.exe" enable=yes profile=any'/);
    assert.equal((src.match(/advfirewall firewall add rule/g) || []).length, 1);
  });

  it("offers a Data folder page for the Server only and never moves books", () => {
    assert.match(src, /!insertmacro MUI_PAGE_DIRECTORY\r?\nPage custom DataPage DataPageLeave/);
    const page = src.slice(src.indexOf("Function DataPage\n"), src.indexOf("Function DataBrowseClick"));
    assert.doesNotMatch(page, /\$Mode/);
    assert.match(src, /Function DefaultDataDir[\s\S]*?ReadRegStr \$DataDir HKCU "\$\{REG_APP\}" "DataDir"[\s\S]*?StrCpy \$DataDir \$INSTDIR/);
    assert.match(page, /D:\\SJMR-Data/);
    const leave = src.slice(src.indexOf("Function DataPageLeave"), src.indexOf("Function JsonPath"));
    assert.ok(leave.length > 100, "DataPageLeave missing");
    assert.match(leave, /GetDriveType/);
    assert.match(leave, /Choose a folder on a fixed drive of this PC/);
    assert.match(leave, /Moving books is not done by setup/);
    assert.match(leave, /Books found in this folder/);
    assert.match(leave, /a folder outside it/);
    assert.match(leave, /\.sjmr-write-test/);
    assert.ok(leave.indexOf(".sjmr-write-test") > leave.indexOf("a folder outside it"));
    assert.ok(leave.indexOf(".sjmr-write-test") > leave.indexOf("Moving books is not done by setup"));
    assert.match(src, /StrCpy \$CmdDir \$INSTDIR/);
    const init = src.slice(src.indexOf("Function .onInit"), src.indexOf("Function TrimSlash"));
    const readAt = init.indexOf('ReadRegStr $R6 HKCU "${REG_APP}" "InstallDir"');
    const sameAt = init.indexOf("${If} $CmdDir == $R6");
    assert.ok(readAt > 0 && sameAt > readAt, "saved InstallDir is read before the /D= compare");
    assert.match(init, /\$\{If\} \$CmdDir == \$R6[\s\S]*?StrCpy \$CmdDir ""/);
    assert.match(init, /\$\{If\} \$CmdDir != ""\s*\n\s*StrCpy \$INSTDIR \$CmdDir/);
    assert.doesNotMatch(init, /\$CmdDir != "\$LOCALAPPDATA\\SJMRAccounting"/);
    assert.match(leave, /SJMR Accounting cannot write to this folder\. Choose another folder\./);
    assert.doesNotMatch(leave.replace(/Delete "\$DataDir\\\.sjmr-write-test"/, ""), /CopyFiles|Rename|RMDir|Delete /);
    const write = src.slice(src.indexOf("Function WriteDataLocation"), src.indexOf("Function LaunchApp"));
    assert.match(write, /WriteRegStr HKCU "\$\{REG_APP\}" "DataDir" "\$DataDir"/);
    assert.match(write, /data-location\.json/);
    assert.match(write, /FileWriteWord \$0 0xFEFF/);
    assert.match(write, /FileWriteUTF16LE/);
    assert.match(write, /\{"dataDir":"\$R5"\}/);
    assert.match(write, /Could not save the data folder setting\. Setup stopped\. Books were not changed\./);
    assert.match(src, /Call WriteDataLocation\r?\n\r?\n {2}WriteUninstaller/);
    assert.match(src, /Your books stay in \$DataDir\\books\. /);
    assert.match(src, /StrCmp \$1 "Backups" rdf_next/);
    assert.match(src, /StrCmp \$1 "PDF_SJMR" rdf_next/);
    assert.match(src, /StrCmp \$1 "data-location\.json" rdf_next/);
    assert.doesNotMatch(src, /RMDir \/r "\$INSTDIR"/);
    const un = src.slice(src.indexOf('Section "Uninstall"'));
    assert.doesNotMatch(un, /\$DataDir/);
    const keepAt = un.indexOf('ReadRegStr $1 HKCU "${REG_APP}" "DataDir"');
    const delAt = un.indexOf('DeleteRegKey HKCU "${REG_APP}"');
    const putAt = un.indexOf('WriteRegStr HKCU "${REG_APP}" "DataDir" "$1"');
    assert.ok(keepAt > 0 && delAt > keepAt && putAt > delAt);
  });
});

describe("Fix 827: installed version check", () => {
  const fn = src.slice(src.indexOf("Function CheckInstalledVersion"), src.indexOf("FunctionEnd", src.indexOf("Function CheckInstalledVersion")));
  it("setup asks before any page, and again only when the role or folder changes", () => {
    const init = src.slice(src.indexOf("Function .onInit"), src.indexOf("Function TrimSlash"));
    assert.ok(init.indexOf("SetSilent normal\n  ${EndIf}\n  ; Fix 827") > 0, "check runs after the role, folder and update options are known");
    assert.match(init, /Call CheckInstalledVersion\s+\$\{If\} \$VerAnswer == "no"[\s\S]*Abort/);
    assert.match(init, /GetOptions\} \$R0 "\/ALLOWOLDER"/);
    const leave = src.slice(src.indexOf("Function DirectoryLeave"), src.indexOf("Function DefaultDataDir"));
    assert.ok(leave.indexOf("skip_folder_warn:") < leave.indexOf("Call CheckInstalledVersion"), "every install reaches the check");
    assert.match(leave, /\$VerAnswer == "no"[\s\S]*Quit/);
    assert.match(fn, /\$VerChecked == "\$Mode\|\$4"/);
  });
  it("automatic SJMR updates are never asked", () => {
    assert.match(fn, /\$OptUpdate == "1"\s+\$\{OrIf\} \$SetupTempDir != ""\s+Return/);
    assert.ok(fn.indexOf("Return") < fn.indexOf("MessageBox"));
  });
  it("reads the installed build of the same role and folder from the Uninstall key", () => {
    assert.match(fn, /StrCpy \$6 "\$\{REG_UNINST\}"/);
    for (const root of ["HKCU", "HKLM"]) {
      for (const name of ["InstallLocation", "DisplayVersion", "BuildLabel"]) assert.ok(fn.includes(`ReadRegStr $`) && fn.includes(`${root} $6 "${name}"`), `${root} ${name}`);
      for (const name of ["BuildTime", "BuildDate"]) assert.ok(fn.includes(`ReadRegDWORD $`) && fn.includes(`${root} $6 "${name}"`), `${root} ${name}`);
    }
    assert.match(fn, /\$0 != \$4\s+Goto ver_check_done/, "another folder is a new install, not asked");
    assert.match(fn, /FileExists\} "\$4\\Uninstall\.exe"/);
    // Older setups: DisplayVersion YYYY.MM.DD -> YYYYMMDD, time unknown -> same day counts as same version
    assert.match(fn, /StrCpy \$0 \$2 1 4\s+StrCpy \$1 \$2 1 7/);
    assert.match(fn, /StrCpy \$0 \$2 4\s+StrCpy \$1 \$2 2 5\s+StrCpy \$5 "\$0\$1"\s+StrCpy \$1 \$2 2 8\s+StrCpy \$5 "\$5\$1"/);
    assert.match(fn, /\$3 == ""\s+StrCpy \$1 "same"/);
  });
  it("same version asks (default No, silent goes on); newer installed asks (default No, silent stops unless /ALLOWOLDER)", () => {
    assert.match(fn, /\$0 > \$\{BUILD_DATE\}\s+StrCpy \$1 "newer"/);
    assert.match(fn, /\$3 > \$\{BUILD_TIME\}\s+StrCpy \$1 "newer"/);
    assert.match(fn, /\$3 = \$\{BUILD_TIME\}\s+StrCpy \$1 "same"/);
    const same = fn.slice(fn.indexOf('$1 == "same"\n'), fn.indexOf('$1 == "newer"'));
    assert.match(same, /MB_YESNO\|MB_ICONEXCLAMATION\|MB_DEFBUTTON2/);
    assert.match(same, /\/SD IDYES IDYES ver_check_done\s+StrCpy \$VerAnswer "no"/);
    const newer = fn.slice(fn.indexOf('$1 == "newer"'));
    assert.ok(newer.indexOf('$OptAllowOlder == "1"') < newer.indexOf("MessageBox"));
    assert.match(newer, /MB_YESNO\|MB_ICONSTOP\|MB_DEFBUTTON2/);
    assert.match(newer, /\/SD IDNO IDYES ver_check_done\s+StrCpy \$VerAnswer "no"/);
    assert.match(fn, /Pop \$6\s+Pop \$5\s+Pop \$4\s+Pop \$3\s+Pop \$2\s+Pop \$1\s+Pop \$0\s*$/);
  });
  it("every install records its build number for the next setup", () => {
    for (const root of ["HKCU", "HKLM"]) {
      for (const key of ["REG_UNINST"]) {
        assert.ok(src.includes(`WriteRegDWORD ${root} "\${${key}}" "BuildDate" \${BUILD_DATE}`), `${root} ${key} BuildDate`);
        assert.ok(src.includes(`WriteRegDWORD ${root} "\${${key}}" "BuildTime" \${BUILD_TIME}`), `${root} ${key} BuildTime`);
        assert.ok(src.includes(`WriteRegStr ${root} "\${${key}}" "BuildLabel" "\${BUILD_LABEL}"`), `${root} ${key} BuildLabel`);
      }
    }
    const pack = readFileSync(join(ROOT, "scripts", "pack-windows.mjs"), "utf8");
    assert.match(pack, /const \{ buildDate, buildTime \} = installerBuildNumber\(now\)/);
    assert.match(pack, /`-DBUILD_DATE=\$\{buildDate\}`,\s+`-DBUILD_TIME=\$\{buildTime\}`,\s+`-DBUILD_LABEL=\$\{installerBuiltLabel\(now\)\}`/);
  });
});
