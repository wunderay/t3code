!include "StrFunc.nsh"
!ifdef BUILD_UNINSTALLER
  ${UnStrRep}
  !define T3StrRep '${UnStrRep}'
!else
  ${StrRep}
  ${StrStr}
  !define T3StrRep '${StrRep}'
  Var t3AppWasRunning
!endif

!ifndef BUILD_UNINSTALLER
  !include "FileFunc.nsh"
  !include "MUI2.nsh"
  !include "nsDialogs.nsh"

  Var T3AvalonTools
  Var T3Codex
  Var T3ClaudeCode
  Var T3PrerequisiteArgs

  Page custom T3ChooseTools T3SaveTools

  Function T3ChooseTools
    # Not ${isUpdated}: electron-builder may register its StdUtils plugin only after this file compiles.
    ${GetParameters} $0
    ClearErrors
    ${GetOptions} $0 "--updated" $1
    ${IfNot} ${Errors}
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "Optional tools" "Choose the tools to install with T3 Code."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 22u "Check a tool to download it from its vendor; unchecked tools are skipped. You can sign in after setup."
    Pop $0
    ${NSD_CreateCheckbox} 0 28u 100% 12u "Git and GitHub CLI (for Avalon)"
    Pop $T3AvalonTools
    ${NSD_CreateCheckbox} 0 48u 100% 12u "Codex CLI"
    Pop $T3Codex
    ${NSD_CreateCheckbox} 0 68u 100% 12u "Claude Code"
    Pop $T3ClaudeCode
    # install.ps1 itself says which tools need no install, so the page and the install agree.
    Call T3ExtractInstallScript
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\t3-install.ps1" -DesktopPrerequisites -ListPresent'
    Pop $0
    Pop $1
    ${If} $0 == "0"
      ${StrStr} $2 $1 "AvalonTools"
      ${If} $2 != ""
        ${NSD_SetText} $T3AvalonTools "Git and GitHub CLI (for Avalon): already installed"
        EnableWindow $T3AvalonTools 0
      ${EndIf}
      ${StrStr} $2 $1 "Codex"
      ${If} $2 != ""
        ${NSD_SetText} $T3Codex "Codex CLI: already installed"
        EnableWindow $T3Codex 0
      ${EndIf}
      ${StrStr} $2 $1 "ClaudeCode"
      ${If} $2 != ""
        ${NSD_SetText} $T3ClaudeCode "Claude Code: already installed"
        EnableWindow $T3ClaudeCode 0
      ${EndIf}
    ${EndIf}
    nsDialogs::Show
  FunctionEnd

  Function T3ExtractInstallScript
    InitPluginsDir
    File "/oname=$PLUGINSDIR\t3-install.ps1" "${BUILD_RESOURCES_DIR}\t3-install.ps1"
  FunctionEnd

  Function T3SaveTools
    StrCpy $T3PrerequisiteArgs ""
    ${NSD_GetState} $T3AvalonTools $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $T3PrerequisiteArgs "$T3PrerequisiteArgs -InstallAvalonTools"
    ${EndIf}
    ${NSD_GetState} $T3Codex $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $T3PrerequisiteArgs "$T3PrerequisiteArgs -InstallCodex"
    ${EndIf}
    ${NSD_GetState} $T3ClaudeCode $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $T3PrerequisiteArgs "$T3PrerequisiteArgs -InstallClaudeCode"
    ${EndIf}
  FunctionEnd
!endif

!macro customAppRunningMessages
  !ifndef BUILD_UNINSTALLER
    StrCpy $t3AppWasRunning 1
  !endif
  Push $0
  Push $1
  ${If} $IsPowerShellAvailable == 0
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", t "$INSTDIR")'
    nsExec::ExecToStack /TIMEOUT=${POWERSHELL_TIMEOUT_MS} `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | Where-Object { $$_.ExecutablePath -and [IO.Path]::GetDirectoryName($$_.ExecutablePath) -eq $$env:T3CODE_INSTALL_DIR } | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($$_.ExecutablePath) } | Where-Object { $$_ -in 'T3 Code (Alpha)', 'T3 Code (Beta)', 'T3 Code (Nightly)' } | Select-Object -First 1 | ForEach-Object { [Console]::Write($$_) }"`
    Pop $0
    Pop $1
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", p 0)'
    ${If} $0 == 0
      ${If} $1 == "T3 Code (Alpha)"
      ${OrIf} $1 == "T3 Code (Beta)"
      ${OrIf} $1 == "T3 Code (Nightly)"
        ${T3StrRep} $appRunningMessage $appRunningMessage "${PRODUCT_NAME}" $1
        ${T3StrRep} $appClosingMessage $appClosingMessage "${PRODUCT_NAME}" $1
        ${T3StrRep} $appCannotBeClosedMessage $appCannotBeClosedMessage "${PRODUCT_NAME}" $1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro customInstall
  # Updates replace this directory. On 1605 and 1606 an inherited package SID
  # kept Electron's sandbox from reading icudtl.dat, aborting startup.
  # Limit the grant to the dedicated default path, never a user-selected folder.
  ${If} $INSTDIR == "$LOCALAPPDATA\Programs\t3code"
  ${AndIf} ${FileExists} "$INSTDIR\icudtl.dat"
    Push $0
    nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-1:(OI)(CI)(RX)" /q'
    Pop $0
    ${If} $0 != "0"
      DetailPrint "Could not grant sandbox read access. Restore Read & Execute for ALL APPLICATION PACKAGES on $INSTDIR."
    ${EndIf}
    Pop $0
  ${EndIf}

  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${IfNot} ${FileExists} "$newStartMenuLink"
      !insertmacro createMenuDirectory
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${EndIf}
  !endif

  # The template relaunches after a silent install only with --force-run, which WinGet does not pass.
  ${If} ${Silent}
  ${AndIfNot} ${isForceRun}
  ${AndIf} $t3AppWasRunning == 1
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
  ${EndIf}

  !ifndef BUILD_UNINSTALLER
    ${If} $T3PrerequisiteArgs != ""
      Call T3ExtractInstallScript
      DetailPrint "Installing selected tools..."
      nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\t3-install.ps1" -DesktopPrerequisites $T3PrerequisiteArgs'
      Pop $0
      Pop $1
      ${If} $0 != "0"
        MessageBox MB_ICONEXCLAMATION|MB_OK "T3 Code installed, but some selected tools could not be installed.$\r$\n$\r$\n$1"
      ${EndIf}
    ${EndIf}
  !endif
!macroend
