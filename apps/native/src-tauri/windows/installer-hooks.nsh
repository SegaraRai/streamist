; Hooks into Tauri's installer script (`bundle.windows.nsis.installerHooks`).

; Tauri asks how to install over an older version and preselects uninstalling it first, which an
; update does not need. This preselects "Do not uninstall" for an upgrade; the page keeps both
; choices, and a downgrade or a reinstall is asked as before.
!define MUI_CUSTOMFUNCTION_GUIINIT PreselectUpgradeInPlace

; Not for the finish page: this is the one hook outside a section that follows the script's
; variables, so a function that uses them can be defined here.
!macro NSIS_HOOK_PREFINISHPAGE
  Function PreselectUpgradeInPlace
    ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
    ${If} $ExistingVersion != ""
      nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
      Pop $VersionCompareResult
      ${If} $VersionCompareResult = 1
        ; The second choice of the page
        StrCpy $ReinstallPageCheck 2
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend
