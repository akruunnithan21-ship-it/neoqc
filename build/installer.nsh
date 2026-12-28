; Neo OS — NSIS additions, included by electron-builder (nsis.include).
;
; 1.1.2: the installer has its own window (installer-ui.nsh): the Neo Tokyo scene, Mac-style buttons, glass.
; The uninstaller keeps the standard pages, with build/installerSidebar.bmp and build/installerHeader.bmp (2x).
; The "Installation Options" page (anyone / only me) is gone: electron-builder.json
; has nsis.perMachine = true, so it always installs for everyone on the
; PC, which the app needs anyway (it runs as administrator). An older "only for
; me" install is removed by electron-builder's installer before it installs.

; Drawn at the screen's real resolution, never stretched by Windows.
ManifestDPIAware true

; Welcome, installing, ready. An update skips the welcome. A silent install (/S) shows nothing, as before.
!ifndef BUILD_UNINSTALLER
  !include "${BUILD_RESOURCES_DIR}\installer-ui.nsh"
!endif
!macro customWelcomePage
  !insertmacro neoInstallerFunctions
  Page custom NeoWelcome
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW NeoInstalling
!macroend
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd
  Page custom NeoDone
!macroend

; 1.1.2: Neo Service became Neo OS. It keeps Neo Service's app id, so this installer replaces Neo Service in place
; (its files, its shortcuts and its line in Windows Settings) and keeps %APPDATA%\neo-qc. A PC may also have the
; separate Neo OS 1.0.0 to 1.1.1, installed by hand under the id com.neotokyo.neoos: it is removed here. Its
; uninstaller deletes its data folder unless it gets --updated; to be sure, the folder is also moved aside first and
; put back (keep-data.nsh); the app then brings over what is needed (data-carry.js). That uninstaller also deletes
; the "Neo OS" shortcuts, which now have the same names as ours, so they are made again.
!define SEPARATE_NEO_OS "dcfdf2c7-3acf-5d71-8bf5-661adb81dd9f"
!include "${BUILD_RESOURCES_DIR}\keep-data.nsh"
!macro removeSeparateNeoOS
  ReadRegStr $R6 HKLM "Software\${SEPARATE_NEO_OS}" InstallLocation
  ReadRegStr $R7 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\${SEPARATE_NEO_OS}" UninstallString
  ${if} $R6 != ""
  ${andIf} $R7 != ""
  ${andIf} $R6 != $INSTDIR
  ${andIf} ${FileExists} "$R6\Uninstall Neo OS.exe"
    SetShellVarContext current
    !insertmacro keepDataAside "neo-os"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}
    ${if} $R8 == "ok"
      CopyFiles /SILENT "$R6\Uninstall Neo OS.exe" "$PLUGINSDIR\separate-neo-os.exe"
      ExecWait '"$PLUGINSDIR\separate-neo-os.exe" /S /KEEP_APP_DATA /allusers --updated _?=$R6'
      RMDir "$R6"
    ${endIf}
    SetShellVarContext current
    !insertmacro keepDataBack "neo-os"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${ifNot} ${isNoDesktopShortcut}
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ${endIf}
    ClearErrors
  ${endIf}
!macroend

; (1.13) The app was called "NeoQC" (and "Neo OS" inside) before 1.13. The
; installer creates "Neo Service" shortcuts, so the old "NeoQC" ones are removed
; here — otherwise an upgraded PC would show two icons, one of them stale.
; Both shell contexts are cleaned (the old app may have been installed for all
; users or for one), then the context this installer uses is put back.
!macro customInstall
  !insertmacro removeSeparateNeoOS
  SetShellVarContext all
  Delete "$DESKTOP\NeoQC.lnk"
  Delete "$SMPROGRAMS\NeoQC.lnk"
  SetShellVarContext current
  Delete "$DESKTOP\NeoQC.lnk"
  Delete "$SMPROGRAMS\NeoQC.lnk"
  ${if} $installMode == "all"
    SetShellVarContext all
  ${else}
    SetShellVarContext current
  ${endif}
!macroend
