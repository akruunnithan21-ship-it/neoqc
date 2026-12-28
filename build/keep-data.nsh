; Keeps a data folder safe while another program's uninstaller runs (the separate Neo OS's deletes its data when run by hand).
; keepDataAside: moves $APPDATA\NAME to $APPDATA\NAME.keep. $R8 = "ok", or "no" when it could not: do not uninstall then.
; keepDataBack: puts it back. If that is ever cut short, data-carry.js puts it back when the app opens.
!macro keepDataAside NAME
  StrCpy $R8 "ok"
  ${If} ${FileExists} "$APPDATA\${NAME}\*.*"
    StrCpy $R8 "no"
    ${IfNot} ${FileExists} "$APPDATA\${NAME}.keep\*.*"
      StrCpy $R9 0
      ${Do}
        ClearErrors
        Rename "$APPDATA\${NAME}" "$APPDATA\${NAME}.keep"
        ${IfNot} ${Errors}
          StrCpy $R8 "ok"
          ${ExitDo}
        ${EndIf}
        Sleep 500
        IntOp $R9 $R9 + 1
      ${LoopUntil} $R9 >= 10
    ${EndIf}
  ${EndIf}
  ClearErrors
!macroend
!macro keepDataBack NAME
  ${If} ${FileExists} "$APPDATA\${NAME}.keep\*.*"
    RMDir "$APPDATA\${NAME}"
    Rename "$APPDATA\${NAME}.keep" "$APPDATA\${NAME}"
  ${EndIf}
  ClearErrors
!macroend
