; The Neo OS installer window: no Windows frame, the Neo Tokyo scene, Mac-style buttons and glass (owner, 28 Dec 2026).
; Every screen is one picture per state (build/ui, drawn by build/art at twice the size) scaled to this PC's display.
; Clicks and hover are read from the mouse position, in the picture's own 820 x 560 units (NeoHit).
;   build/art: scene.html + render.js + post.py = the scene; ui.js = the glass, words and buttons on it.
; Included by installer.nsh. dev/installer-ui-test.nsi shows the same window without installing anything.
!include LogicLib.nsh
!include nsDialogs.nsh
!include WinMessages.nsh
!define MUI_CUSTOMFUNCTION_GUIINIT NeoGuiInit
AutoCloseWindow true

Var NeoW
Var NeoH
Var NeoPage     ; w welcome, d done
Var NeoPic      ; the picture control
Var NeoOver     ; what the mouse is on: 0 nothing, 1 and 2 the buttons, c close, m minimise, g green
Var NeoShown
Var NeoBack     ; the last picture, behind the pages, so changing screens never shows an empty window
Var NeoW0
Var NeoW1
Var NeoWL
Var NeoI0
Var NeoD0
Var NeoD1
Var NeoD2
Var NeoDL

!macro neoPicture FILE OUT
  File "/oname=$PLUGINSDIR\neo.jpg" "${BUILD_RESOURCES_DIR}\ui\${FILE}.jpg"
  Call NeoLoad
  Pop ${OUT}
!macroend

!macro neoHide ID
  GetDlgItem $1 $HWNDPARENT ${ID}
  ShowWindow $1 ${SW_HIDE}
!macroend

; Draw the picture behind the pages at once, without waiting for Windows to get to it.
!macro neoBackNow
  System::Call 'user32::RedrawWindow(p $NeoBack, p 0, p 0, i 0x101)'
!macroend
; The page in $0 goes in front of the backdrop (Windows adds it at the bottom) and never paints under its own picture.
!macro neoClip
  System::Call 'user32::GetWindowLong(p r0, i -16) i .r1'
  IntOp $1 $1 | 0x02000000
  System::Call 'user32::SetWindowLong(p r0, i -16, i r1)'
  System::Call 'user32::SetWindowPos(p $NeoBack, p 1, i 0, i 0, i 0, i 0, i 0x13)'
!macroend

!macro neoAway ID
  GetDlgItem $1 $HWNDPARENT ${ID}
  System::Call 'user32::SetWindowPos(p r1, p 0, i -900, i -900, i 10, i 10, i 0x14)'
!macroend

!macro neoInstallerFunctions
; $PLUGINSDIR\neo.jpg -> a bitmap exactly the window's size (GDI+, best scaling). Pushes its handle.
Function NeoLoad
  System::Call 'gdiplus::GdipCreateBitmapFromFile(w "$PLUGINSDIR\neo.jpg", *p .r1) i'
  System::Call 'gdiplus::GdipCreateBitmapFromScan0(i $NeoW, i $NeoH, i 0, i 0x22009, p 0, *p .r2) i'
  System::Call 'gdiplus::GdipGetImageGraphicsContext(p r2, *p .r3) i'
  System::Call 'gdiplus::GdipSetInterpolationMode(p r3, i 7) i'
  System::Call 'gdiplus::GdipSetPixelOffsetMode(p r3, i 2) i'
  IntOp $4 $NeoW + 2
  IntOp $5 $NeoH + 2
  System::Call 'gdiplus::GdipDrawImageRectI(p r3, p r1, i -1, i -1, i r4, i r5) i'
  System::Call 'gdiplus::GdipCreateHBITMAPFromBitmap(p r2, *p .r6, i 0) i'
  System::Call 'gdiplus::GdipDeleteGraphics(p r3) i'
  System::Call 'gdiplus::GdipDisposeImage(p r2) i'
  System::Call 'gdiplus::GdipDisposeImage(p r1) i'
  Push $6
FunctionEnd

Function NeoGuiInit
  InitPluginsDir
  ; The window's size: 820 x 560 at this display's scale, and never taller than the screen.
  System::Call 'user32::GetDC(p 0) p .r1'
  System::Call 'gdi32::GetDeviceCaps(p r1, i 88) i .r0'
  System::Call 'user32::ReleaseDC(p 0, p r1)'
  System::Call '*(i, i, i, i) p .r1'
  System::Call 'user32::SystemParametersInfo(i 48, i 0, p r1, i 0)'
  System::Call '*$1(i .r2, i .r3, i .r4, i .r5)'
  System::Free $1
  IntOp $NeoH 560 * $0
  IntOp $NeoH $NeoH / 96
  IntOp $6 $5 - $3
  IntOp $6 $6 - 40
  ${If} $NeoH > $6
    StrCpy $NeoH $6
  ${EndIf}
  IntOp $NeoW $NeoH * 820
  IntOp $NeoW $NeoW / 560
  IntOp $7 $2 + $4
  IntOp $7 $7 - $NeoW
  IntOp $7 $7 / 2
  IntOp $8 $3 + $5
  IntOp $8 $8 - $NeoH
  IntOp $8 $8 / 2
  !ifdef NEO_UI_TEST
    System::Call 'user32::SetWindowLong(p $HWNDPARENT, i -20, i 0x080800A0)'
    System::Call 'user32::SetLayeredWindowAttributes(p $HWNDPARENT, i 0, i 1, i 2)'
  !endif
  System::Call 'user32::SetWindowLong(p $HWNDPARENT, i -16, i 0x820A0000)'
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r7, i r8, i $NeoW, i $NeoH, i 0x24)'
  ; Round corners: Windows 11 does it (with a shadow); an older Windows gets a rounded outline.
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 33, *i 2, i 4) i .r1'
  ${If} $1 != 0
    IntOp $2 $NeoH / 28
    IntOp $3 $NeoW + 1
    IntOp $4 $NeoH + 1
    System::Call 'gdi32::CreateRoundRectRgn(i 0, i 0, i r3, i r4, i r2, i r2) p .r1'
    System::Call 'user32::SetWindowRgn(p $HWNDPARENT, p r1, i 1)'
  ${EndIf}
  ; None of the standard wizard shows. "Next" stays, off the edge, so Enter still works.
  !insertmacro neoHide 2
  !insertmacro neoHide 3
  !insertmacro neoHide 1028
  !insertmacro neoHide 1256
  !insertmacro neoHide 1034
  !insertmacro neoHide 1035
  !insertmacro neoHide 1036
  !insertmacro neoHide 1037
  !insertmacro neoHide 1038
  !insertmacro neoHide 1039
  !insertmacro neoHide 1045
  ; (NSIS shows Back and Cancel again on some pages, so they go off the edge too.)
  !insertmacro neoAway 1
  !insertmacro neoAway 2
  !insertmacro neoAway 3
  GetDlgItem $1 $HWNDPARENT 1018
  System::Call 'user32::SetWindowPos(p r1, p 0, i 0, i 0, i $NeoW, i $NeoH, i 0x14)'
  GetDlgItem $1 $HWNDPARENT 1044
  System::Call 'user32::SetWindowPos(p r1, p 0, i 0, i 0, i $NeoW, i $NeoH, i 0x14)'
  ; Behind the pictures it is dark, never Windows' white or grey.
  SetCtlColors $HWNDPARENT "" 0x150A1E
  GetDlgItem $1 $HWNDPARENT 1018
  SetCtlColors $1 "" 0x150A1E
  GetDlgItem $1 $HWNDPARENT 1044
  SetCtlColors $1 "" 0x150A1E
  System::Call '*(i 1, p 0, i 0, i 0) p .r1'
  System::Call 'gdiplus::GdiplusStartup(*p .r2, p r1, p 0) i'
  System::Free $1
  !insertmacro neoPicture welcome-0 $NeoW0
  !insertmacro neoPicture welcome-1 $NeoW1
  !insertmacro neoPicture welcome-l $NeoWL
  !insertmacro neoPicture installing-0 $NeoI0
  !insertmacro neoPicture done-0 $NeoD0
  !insertmacro neoPicture done-1 $NeoD1
  !insertmacro neoPicture done-2 $NeoD2
  !insertmacro neoPicture done-l $NeoDL
  !insertmacro neoHide 1018
  !insertmacro neoHide 1044
  System::Call 'user32::CreateWindowEx(i 0, t "STATIC", t "", i 0x5400000E, i 0, i 0, i $NeoW, i $NeoH, p $HWNDPARENT, p 0, p 0, p 0) p .s'
  Pop $NeoBack
  SetCtlColors $NeoBack "" 0x150A1E
  System::Call 'user32::SetWindowPos(p $NeoBack, p 1, i 0, i 0, i 0, i 0, i 0x13)'
  StrCpy $1 $NeoW0
  ${If} ${isUpdated}
    StrCpy $1 $NeoI0
  ${EndIf}
  SendMessage $NeoBack 0x172 0 $1
FunctionEnd

; What the mouse is on -> $NeoOver
Function NeoHit
  System::Call '*(i, i) p .r1'
  System::Call 'user32::GetCursorPos(p r1)'
  System::Call 'user32::ScreenToClient(p $HWNDPARENT, p r1)'
  System::Call '*$1(i .r2, i .r3)'
  System::Free $1
  IntOp $2 $2 * 820
  IntOp $2 $2 / $NeoW
  IntOp $3 $3 * 560
  IntOp $3 $3 / $NeoH
  !ifdef NEO_UI_TEST
    ReadINIStr $2 "$EXEDIR\mouse.ini" m x
    ReadINIStr $3 "$EXEDIR\mouse.ini" m y
  !endif
  StrCpy $NeoOver 0
  ${If} $3 >= 12
  ${AndIf} $3 <= 38
  ${AndIf} $2 >= 12
  ${AndIf} $2 <= 82
    ${If} $2 < 36
      StrCpy $NeoOver c
    ${ElseIf} $2 < 59
      StrCpy $NeoOver m
    ${Else}
      StrCpy $NeoOver g
    ${EndIf}
  ${ElseIf} $3 >= 441
  ${AndIf} $3 <= 491
    ${If} $NeoPage == w
      ${If} $2 >= 618
      ${AndIf} $2 <= 754
        StrCpy $NeoOver 1
      ${EndIf}
    ${ElseIf} $2 >= 590
    ${AndIf} $2 <= 754
      StrCpy $NeoOver 1
    ${ElseIf} $2 >= 472
    ${AndIf} $2 <= 576
      StrCpy $NeoOver 2
    ${EndIf}
  ${EndIf}
FunctionEnd

; The picture for what the mouse is on, changed only when it differs.
Function NeoHover
  Call NeoHit
  StrCpy $1 $NeoW0
  ${If} $NeoPage == d
    StrCpy $1 $NeoD0
  ${EndIf}
  ${If} $NeoOver == 1
    StrCpy $1 $NeoW1
    ${If} $NeoPage == d
      StrCpy $1 $NeoD1
    ${EndIf}
  ${ElseIf} $NeoOver == 2
    StrCpy $1 $NeoD2
  ${ElseIf} $NeoOver != 0
    StrCpy $1 $NeoWL
    ${If} $NeoPage == d
      StrCpy $1 $NeoDL
    ${EndIf}
  ${EndIf}
  ${If} $1 != $NeoShown
    ; Swapped without the control's own repaint: that wipes the window white first, seen as a flicker (28 Dec 2026).
    SendMessage $NeoPic 0xB 0 0
    SendMessage $NeoPic 0x172 0 $1 $2
    SendMessage $NeoPic 0xB 1 0
    ${If} $2 != $NeoShown
      System::Call 'gdi32::DeleteObject(p r2)'
    ${EndIf}
    StrCpy $NeoShown $1
    System::Call 'user32::GetDC(p $NeoPic) p .r2'
    System::Call 'gdi32::CreateCompatibleDC(p r2) p .r3'
    System::Call 'gdi32::SelectObject(p r3, p r1) p .r4'
    System::Call 'gdi32::BitBlt(p r2, i 0, i 0, i $NeoW, i $NeoH, p r3, i 0, i 0, i 0xCC0020)'
    System::Call 'gdi32::SelectObject(p r3, p r4)'
    System::Call 'gdi32::DeleteDC(p r3)'
    System::Call 'user32::ReleaseDC(p $NeoPic, p r2)'
  ${EndIf}
FunctionEnd

Function NeoNext
  GetFunctionAddress $1 NeoHoverTimer
  nsDialogs::KillTimer $1
  SendMessage $NeoBack 0x172 0 $NeoShown
  GetDlgItem $1 $HWNDPARENT 1
  EnableWindow $1 1
  System::Call 'user32::PostMessage(p $HWNDPARENT, i 0x111, p 1, p 0)'
FunctionEnd
Function NeoHoverTimer
  Call NeoHover
FunctionEnd

Function NeoClickAt
  Pop $0
  Call NeoHit
  ${If} $NeoOver == m
    ShowWindow $HWNDPARENT ${SW_MINIMIZE}
  ${ElseIf} $NeoOver == c
    ${If} $NeoPage == w
      System::Call 'user32::PostMessage(p $HWNDPARENT, i 0x111, p 2, p 0)'
    ${Else}
      Call NeoNext
    ${EndIf}
  ${ElseIf} $NeoOver == 1
    ${If} $NeoPage == d
      Call StartApp
    ${EndIf}
    Call NeoNext
  ${ElseIf} $NeoOver == 2
    Call NeoNext
  ${ElseIf} $NeoOver == 0
    ; Anywhere else: the window moves with the mouse.
    System::Call 'user32::ReleaseCapture()'
    SendMessage $HWNDPARENT 0xA1 2 0
  ${EndIf}
FunctionEnd

Function NeoShow
  !insertmacro neoBackNow
  nsDialogs::Create 1044
  Pop $0
  !insertmacro neoClip
  nsDialogs::CreateControl STATIC 0x5000010E 0 0 0 $NeoW $NeoH ""
  Pop $NeoPic
  SetCtlColors $0 "" 0x150A1E
  SetCtlColors $NeoPic "" 0x150A1E
  StrCpy $NeoShown 0
  Call NeoHover
  GetFunctionAddress $1 NeoClickAt
  nsDialogs::OnClick $NeoPic $1
  GetFunctionAddress $1 NeoHoverTimer
  nsDialogs::CreateTimer $1 40
  nsDialogs::Show
FunctionEnd

Function NeoWelcome
  ${If} ${isUpdated}
    Abort
  ${EndIf}
  StrCpy $NeoPage w
  !ifndef NEO_UI_TEST
    BringToFront
  !endif
  Call NeoShow
FunctionEnd

Function NeoDone
  StrCpy $NeoPage d
  Call NeoShow
FunctionEnd

; The installing screen: the standard page's progress bar, restyled and put in the glass.
Function NeoInstalling
  !insertmacro neoBackNow
  FindWindow $0 "#32770" "" $HWNDPARENT
  !insertmacro neoClip
  SetCtlColors $0 "" 0x150A1E
  System::Call 'user32::SetWindowPos(p r0, p 0, i 0, i 0, i $NeoW, i $NeoH, i 0x14)'
  GetDlgItem $1 $0 1006
  ShowWindow $1 ${SW_HIDE}
  GetDlgItem $1 $0 1016
  ShowWindow $1 ${SW_HIDE}
  GetDlgItem $1 $0 1027
  ShowWindow $1 ${SW_HIDE}
  System::Call 'user32::CreateWindowEx(i 0, t "STATIC", t "", i 0x5400000E, i 0, i 0, i $NeoW, i $NeoH, p r0, p 0, p 0, p 0) p .r2'
  SetCtlColors $2 "" 0x150A1E
  SendMessage $2 0x172 0 $NeoI0
  SendMessage $NeoBack 0x172 0 $NeoI0
  GetDlgItem $1 $0 1004
  System::Call 'uxtheme::SetWindowTheme(p r1, w " ", w " ")'
  System::Call 'user32::GetWindowLong(p r1, i -16) i .r3'
  IntOp $3 $3 | 0x04000001
  IntOp $3 $3 & 0xFF7FFFFF
  System::Call 'user32::SetWindowLong(p r1, i -16, i r3)'
  System::Call 'user32::SetWindowLong(p r1, i -20, i 0)'
  SendMessage $1 0x409 0 0x7F43F5
  SendMessage $1 0x2001 0 0x1C1322
  IntOp $4 68 * $NeoW
  IntOp $4 $4 / 820
  IntOp $5 496 * $NeoH
  IntOp $5 $5 / 560
  IntOp $6 684 * $NeoW
  IntOp $6 $6 / 820
  IntOp $7 8 * $NeoH
  IntOp $7 $7 / 560
  System::Call 'user32::SetWindowPos(p r1, p 0, i r4, i r5, i r6, i r7, i 0x20)'
  IntOp $8 $6 + 1
  IntOp $9 $7 + 1
  System::Call 'gdi32::CreateRoundRectRgn(i 0, i 0, i r8, i r9, i r7, i r7) p .r3'
  System::Call 'user32::SetWindowRgn(p r1, p r3, i 1)'
FunctionEnd
!macroend
