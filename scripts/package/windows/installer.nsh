# What the uninstaller of Koda does besides removing the files (L29 §5.11). electron-builder puts
# these macros into its own script. An update runs the old uninstaller too, and changes nothing here.

!ifdef BUILD_UNINSTALLER
  Var kodaWipe
  Var kodaBox
!endif

!macro kodaText OUT EN PT
  StrCpy ${OUT} "${EN}"
  ${If} $LANGUAGE == 1046
    StrCpy ${OUT} "${PT}"
  ${EndIf}
!macroend

# A page of its own for the data, after the welcome. The box is not ticked.
!macro customUnWelcomePage
  !include "nsDialogs.nsh"
  !insertmacro MUI_UNPAGE_WELCOME
  UninstPage custom un.kodaDataPage un.kodaDataLeave

  Function un.kodaDataPage
    !insertmacro kodaText $R0 "Your Koda data" "Seus dados do Koda"
    !insertmacro kodaText $R1 "It stays on this computer unless you choose otherwise." \
      "Eles continuam neste computador, a menos que você escolha o contrário."
    !insertmacro MUI_HEADER_TEXT $R0 $R1
    nsDialogs::Create 1018
    Pop $R0
    !insertmacro kodaText $R0 \
      "Your agents, conversations, settings and saved keys are in this folder:" \
      "Seus agentes, conversas, configurações e chaves salvas estão nesta pasta:"
    ${NSD_CreateLabel} 0 0 100% 12u $R0
    Pop $R1
    ${NSD_CreateLabel} 0 14u 100% 24u "$APPDATA\${PRODUCT_NAME}"
    Pop $R1
    !insertmacro kodaText $R0 "Also delete my Koda data" "Excluir também meus dados do Koda"
    ${NSD_CreateCheckbox} 0 46u 100% 12u $R0
    Pop $kodaBox
    ${If} $kodaWipe == 1
      ${NSD_Check} $kodaBox
    ${EndIf}
    nsDialogs::Show
  FunctionEnd

  Function un.kodaDataLeave
    ${NSD_GetState} $kodaBox $kodaWipe
  FunctionEnd
!macroend

!macro customUnInit
  StrCpy $kodaWipe 0
  # A silent uninstall has no page.
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--wipe-data" $R1
  ${IfNot} ${Errors}
    StrCpy $kodaWipe 1
  ${EndIf}
  ClearErrors
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    Var /GLOBAL kodaData
    Var /GLOBAL kodaDone
    # The data is always that of a person, also when the app is there for everybody.
    SetShellVarContext current
    StrCpy $kodaData "$APPDATA\${PRODUCT_NAME}"

    # Before the files go. Koda ends by itself after 60 seconds.
    StrCpy $R0 "--prepare-removal"
    ${If} $kodaWipe == 1
      StrCpy $R0 "--prepare-removal --wipe-data"
    ${EndIf}
    nsExec::ExecToLog /TIMEOUT=70000 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" $R0'
    Pop $kodaDone
    ${If} $kodaDone != "0"
      # Everything that runs from the folder of Koda, but not this uninstaller: with `_?=` it runs from
      # there too, and the macro of electron-builder would end it before it says what is left.
      ${GetProcessInfo} 0 $R1 $R2 $R3 $R4 $R5
      nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | ? {$$_.ProcessId -ne $R1 -and $$_.Path -and $$_.Path.StartsWith('$INSTDIR\', 'CurrentCultureIgnoreCase')} | % { Stop-Process -Id $$_.ProcessId -Force }"`
      Pop $R1
      Sleep 300
    ${EndIf}

    # The entries in Windows go here once more, for a Koda that could not do it.
    nsExec::Exec '"$SYSDIR\schtasks.exe" /Delete /TN "\Koda\Wake" /F'
    Pop $R0
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    # Only while the links open this very program.
    ReadRegStr $R0 HKCU "Software\Classes\koda\shell\open\command" ""
    StrCpy $R1 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
    StrLen $R2 $R1
    StrCpy $R0 $R0 $R2
    ${If} $R0 == $R1
      DeleteRegKey HKCU "Software\Classes\koda"
    ${EndIf}

    # Koda has emptied its folder. What is left belongs to the browser part of the app.
    ${If} $kodaDone == "0"
    ${AndIf} $kodaWipe == 1
      RMDir /r "$kodaData"
      ${If} ${FileExists} "$kodaData\*.*"
        StrCpy $kodaDone "left"
      ${EndIf}
    ${EndIf}
    ${If} $kodaDone != "0"
      !insertmacro kodaText $R0 \
        "Koda could not finish its clean-up. Your Koda data was left in place, in this folder:" \
        "O Koda não conseguiu terminar a limpeza. Seus dados do Koda continuam nesta pasta:"
      DetailPrint "$R0 $kodaData"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$R0$\r$\n$\r$\n$kodaData" /SD IDOK
      # Whoever runs it without a window reads this.
      SetErrorLevel 2
    ${EndIf}

    # Windows holds a program for a moment after it ends, and a virus scanner does too. The line that
    # removes the folder tries once and says nothing, so the program goes here, with 15 s for it.
    ${For} $R0 1 60
      Delete "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        ${ExitFor}
      ${EndIf}
      Sleep 250
    ${Next}
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      !insertmacro kodaText $R0 \
        "Koda is still in use, so a part of it was left in this folder. You can delete the folder:" \
        "O Koda ainda está em uso, e uma parte dele ficou nesta pasta. Você pode excluir a pasta:"
      DetailPrint "$R0 $INSTDIR"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$R0$\r$\n$\r$\n$INSTDIR" /SD IDOK
      SetErrorLevel 2
    ${EndIf}
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  ${EndIf}
  ClearErrors
!macroend
