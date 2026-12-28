; The Neo OS installer's window without installing anything, see-through and click-through: makensis dev/installer-ui-test.nsi
; mouse.ini beside it says where the mouse is. Used by the check that photographs each screen.
Unicode true
Name "Neo OS"
OutFile "${OUT}"
RequestExecutionLevel user
ManifestDPIAware true
!define NEO_UI_TEST
!define BUILD_RESOURCES_DIR "${__FILEDIR__}\..\build"
!include MUI2.nsh
!include FileFunc.nsh
!macro _isUpdated _a _b _t _f
  ${GetParameters} $R9
  ClearErrors
  ${GetOptions} $R9 "--updated" $R8
  IfErrors `${_f}` `${_t}`
!macroend
!define isUpdated `"" isUpdated ""`
!ifndef UI
  !define UI "${BUILD_RESOURCES_DIR}\installer-ui.nsh"
!endif
!include "${UI}"
!insertmacro neoInstallerFunctions
Function StartApp
  WriteINIStr "$EXEDIR\result.ini" r started yes
FunctionEnd
Page custom NeoWelcome
!define MUI_PAGE_CUSTOMFUNCTION_SHOW NeoInstalling
!insertmacro MUI_PAGE_INSTFILES
Page custom NeoDone
!insertmacro MUI_LANGUAGE English
Section
  StrCpy $R0 0
  ${Do}
    Sleep 60
    IntOp $R0 $R0 + 1
    FindWindow $R1 "#32770" "" $HWNDPARENT
    GetDlgItem $R1 $R1 1004
    IntOp $R2 $R0 * 600
    SendMessage $R1 0x402 $R2 0
  ${LoopUntil} $R0 >= 50
SectionEnd
Function .onGUIEnd
  WriteINIStr "$EXEDIR\result.ini" r closed yes
FunctionEnd
