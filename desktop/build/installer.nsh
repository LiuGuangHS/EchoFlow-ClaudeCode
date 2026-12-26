!include "LogicLib.nsh"
!include "x64.nsh"
!include "getProcessInfo.nsh"
!include "${BUILD_RESOURCES_DIR}\check-install-processes.nsh"
!include "${BUILD_RESOURCES_DIR}\product-identity.generated.nsh"
!define /ifndef INSTALL_REGISTRY_KEY "Software\${APP_GUID}"
!define /ifndef UNINSTALL_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
; Pre-AgentMates electron-builder appId keys (UUID.v5 with electron-builder's
; 50e065bc-3134-11e6-9bab-38c9862bdaf3 namespace). electron-builder does not set
; UNINSTALL_REGISTRY_KEY_2 for this appId, so builder's native uninstallOldVersion
; runs against the com.echoflow.code.desktop key; older keys are removed in
; customInit before any new files are written.
!define /ifndef UNINSTALL_REGISTRY_KEY_2 "Software\Microsoft\Windows\CurrentVersion\Uninstall\07d0e591-9bc6-566f-a3d9-c3e3d8d98e53"
!define ECHOFLOW_LEGACY_UNINSTALL_KEY_CLAUDE_DESKTOP "Software\Microsoft\Windows\CurrentVersion\Uninstall\1308356a-d03c-56d4-a55d-66e6b0745a30"
!define ECHOFLOW_LEGACY_INSTALL_KEY_CLAUDE_DESKTOP "Software\1308356a-d03c-56d4-a55d-66e6b0745a30"
!define ECHOFLOW_LEGACY_UNINSTALL_KEY_CCH_DESKTOP "Software\Microsoft\Windows\CurrentVersion\Uninstall\f01cf2f0-8fe7-55b9-af4b-027bcf9c2cfe"
!define ECHOFLOW_LEGACY_INSTALL_KEY_CCH_DESKTOP "Software\f01cf2f0-8fe7-55b9-af4b-027bcf9c2cfe"
Var pid
Var agentMatesProcessDiagnostic
Var agentMatesProcessHelperWriteBlocked

!ifndef BUILD_UNINSTALLER
Var agentMatesRecoveryDone
Var echoFlowInstallerMutex
Var agentMatesPerUserInstallLocation
Var agentMatesPerMachineInstallLocation
Var agentMatesPerUserUninstallString
Var agentMatesPerMachineUninstallString

Function AgentMatesUninstallerParent
  Exch $R0
  Push $R1
  Push $R2

  StrCpy $R2 0

  agentmates_uninstall_parent_find_first_quote:
    StrCpy $R1 $R0 1 $R2
    StrCmp $R1 "" agentmates_uninstall_parent_invalid
    StrCmp $R1 '"' agentmates_uninstall_parent_after_first_quote
    IntOp $R2 $R2 + 1
    Goto agentmates_uninstall_parent_find_first_quote

  agentmates_uninstall_parent_after_first_quote:
    IntOp $R2 $R2 + 1
    StrCpy $R0 $R0 "" $R2
    StrCpy $R2 0

  agentmates_uninstall_parent_find_second_quote:
    StrCpy $R1 $R0 1 $R2
    StrCmp $R1 "" agentmates_uninstall_parent_invalid
    StrCmp $R1 '"' agentmates_uninstall_parent_have_file
    IntOp $R2 $R2 + 1
    Goto agentmates_uninstall_parent_find_second_quote

  agentmates_uninstall_parent_have_file:
    StrCpy $R0 $R0 $R2
    StrLen $R2 $R0

  agentmates_uninstall_parent_find_slash:
    IntOp $R2 $R2 - 1
    IntCmp $R2 0 agentmates_uninstall_parent_invalid 0 0
    StrCpy $R1 $R0 1 $R2
    StrCmp $R1 "\" agentmates_uninstall_parent_done
    Goto agentmates_uninstall_parent_find_slash

  agentmates_uninstall_parent_invalid:
    StrCpy $R0 ""
    Goto agentmates_uninstall_parent_done

  agentmates_uninstall_parent_done:
    StrCpy $R0 $R0 $R2
    Pop $R2
    Pop $R1
    Exch $R0
FunctionEnd

Function AgentMatesFinalInstallDir
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5

  StrCpy $R1 "${APP_FILENAME}"
  StrLen $R2 $R1
  StrLen $R3 $R0
  StrCpy $R4 0

  agentmates_final_install_find_name:
    IntCmp $R4 $R3 agentmates_final_install_append 0 agentmates_final_install_append
    StrCpy $R5 $R0 $R2 $R4
    StrCmp $R5 $R1 agentmates_final_install_done
    IntOp $R4 $R4 + 1
    Goto agentmates_final_install_find_name

  agentmates_final_install_append:
    StrCpy $R0 "$R0\${APP_FILENAME}"

  agentmates_final_install_done:
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
FunctionEnd

; Stack: mode-file path -> exact default-mode boolean. Keep caller registers and error flag.
Function AgentMatesIsStrictDefaultMode
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  StrCpy $R4 0
  IfErrors 0 +2
    StrCpy $R4 1
  StrCpy $R3 0
  System::Call 'kernel32::GetFileAttributesW(w R0) i.R2'
  StrCmp $R2 -1 agentmates_strict_default_done
  IntOp $R2 $R2 & 0x410
  StrCmp $R2 0 0 agentmates_strict_default_done
  GetFullPathName $R1 "$R0\.."
  System::Call 'kernel32::GetFileAttributesW(w R1) i.R2'
  IntOp $R2 $R2 & 0x410
  StrCmp $R2 16 0 agentmates_strict_default_done
  ClearErrors
  FileOpen $R1 $R0 r
  IfErrors agentmates_strict_default_done
  FileRead $R1 $R2
  IfErrors agentmates_strict_default_close
  StrCmpS $R2 '{$\n' 0 agentmates_strict_default_close
  FileRead $R1 $R2
  IfErrors agentmates_strict_default_close
  StrCmpS $R2 '  "mode": "default",$\n' 0 agentmates_strict_default_close
  FileRead $R1 $R2
  IfErrors agentmates_strict_default_close
  StrCmpS $R2 '  "portable_dir": null$\n' 0 agentmates_strict_default_close
  FileRead $R1 $R2
  IfErrors agentmates_strict_default_close
  StrCmpS $R2 '}' 0 agentmates_strict_default_close
  ClearErrors
  FileRead $R1 $R2
  IfErrors 0 agentmates_strict_default_close
  StrCpy $R3 1

  agentmates_strict_default_close:
    FileClose $R1
  agentmates_strict_default_done:
    StrCpy $R0 $R3
    ClearErrors
    StrCmp $R4 0 +2
      SetErrors
    Pop $R4
    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
FunctionEnd

; Push the directory, then a plain child directory name to ignore ("" to check all entries).
Function AgentMatesIsAbsentOrEmptyDirectory
  Exch $R7
  Exch 1
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  StrCpy $R6 0
  IfErrors 0 +2
    StrCpy $R6 1
  StrCpy $R5 0
  System::Call 'kernel32::GetFileAttributesW(w R0) i.R1 ?e'
  Pop $R3
  StrCmp $R1 -1 agentmates_empty_missing
  IntOp $R3 $R1 & 0x410 ; directory and reparse-point bits
  StrCmp $R3 16 0 agentmates_empty_done
  System::Alloc 592 ; WIN32_FIND_DATAW
  Pop $R2
  StrCmp $R2 0 agentmates_empty_done
  System::Call 'kernel32::FindFirstFileW(w "$R0\*", p R2) p.R1 ?e'
  Pop $R3
  StrCmp $R1 -1 agentmates_empty_first_failed

  agentmates_empty_next:
    System::Call '*$R2(i, i, i, i, i, i, i, i, i, i, i, &w260 .R4)'
    StrCmp $R4 "." agentmates_empty_advance
    StrCmp $R4 ".." agentmates_empty_advance
    StrCmp $R7 "" agentmates_empty_close
    StrCmpS $R4 $R7 0 agentmates_empty_close
    System::Call 'kernel32::GetFileAttributesW(w "$R0\$R4") i.R3'
    IntOp $R3 $R3 & 0x410 ; -1 on error, so only a plain directory matches
    StrCmp $R3 16 0 agentmates_empty_close
  agentmates_empty_advance:
    System::Call 'kernel32::FindNextFileW(p R1, p R2) i.R4 ?e'
    Pop $R3
    StrCmp $R4 0 0 agentmates_empty_next
    StrCmp $R3 18 0 agentmates_empty_close ; ERROR_NO_MORE_FILES, not an enumeration failure
    StrCpy $R5 1
  agentmates_empty_close:
    System::Call 'kernel32::FindClose(p R1)'
    Goto agentmates_empty_free
  agentmates_empty_first_failed:
    StrCmp $R3 2 0 agentmates_empty_free ; ERROR_FILE_NOT_FOUND in an existing directory
    StrCpy $R5 1
  agentmates_empty_free:
    System::Free $R2
    Goto agentmates_empty_done
  agentmates_empty_missing:
    StrCmp $R3 2 agentmates_empty_yes
    StrCmp $R3 3 0 agentmates_empty_done ; only FILE_NOT_FOUND / PATH_NOT_FOUND prove absence
  agentmates_empty_yes:
    StrCpy $R5 1
  agentmates_empty_done:
    StrCpy $R7 $R5
    ClearErrors
    StrCmp $R6 0 +2
      SetErrors
    Pop $R6
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
    Exch $R7
FunctionEnd

Function AgentMatesCanSkipLegacyRecovery
  Push $R3
  Push $R0
  Push $R1
  Push $R2
  Push $R4
  Push $R5
  StrCpy $R4 0
  IfErrors 0 +2
    StrCpy $R4 1

  StrCpy $R0 "0"
  ${If} $8 != "trusted-user"
    Goto agentmates_skip_recovery_done
  ${EndIf}
  ${If} $agentMatesPerUserInstallLocation == ""
    Goto agentmates_skip_recovery_done
  ${EndIf}
  ${If} $agentMatesPerMachineInstallLocation != ""
    Goto agentmates_skip_recovery_done
  ${EndIf}
  ${If} $agentMatesPerMachineUninstallString != ""
    Goto agentmates_skip_recovery_done
  ${EndIf}
  StrCmp $agentMatesPerUserInstallLocation $INSTDIR 0 agentmates_skip_recovery_done

  ReadEnvStr $R1 APPDATA
  ${If} $R1 == ""
    Goto agentmates_skip_recovery_done
  ${EndIf}
  ReadEnvStr $R2 LOCALAPPDATA
  ${If} $R2 == ""
    Goto agentmates_skip_recovery_done
  ${EndIf}
  ; Package-name profiles must be empty before the branded-only no-CLR shortcut is safe.
  Push "$R1\${ECHOFLOW_PRODUCT_SLUG}"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done
  Push "$R2\${ECHOFLOW_PRODUCT_SLUG}"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done
  Push "$R1\${ECHOFLOW_STORAGE_NAME}"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done
  Push "$R2\${ECHOFLOW_STORAGE_NAME}"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done
  Push "$R1\${ECHOFLOW_LEGACY_SLUG_PROFILE_NAME}"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done
  Push "$R2\${ECHOFLOW_LEGACY_SLUG_PROFILE_NAME}"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done
  Push "$R1\${ECHOFLOW_LEGACY_DESKTOP_PACKAGE_NAME}"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done
  Push "$R2\${ECHOFLOW_LEGACY_DESKTOP_PACKAGE_NAME}"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done
  IfFileExists "$R2\${ECHOFLOW_PRODUCT_NAME}\data-migration-v1.json" agentmates_skip_recovery_done 0
  IfFileExists "$R1\${ECHOFLOW_PRODUCT_NAME}\data-migration-v1.json" agentmates_skip_recovery_done 0
  IfFileExists "$R2\${ECHOFLOW_STORAGE_NAME}\data-migration-v1.json" agentmates_skip_recovery_done 0
  IfFileExists "$R1\${ECHOFLOW_STORAGE_NAME}\data-migration-v1.json" agentmates_skip_recovery_done 0
  ; IfFileExists alone cannot distinguish absence from an access error.
  System::Call 'kernel32::GetFileAttributesW(w "$R1\${ECHOFLOW_PRODUCT_NAME}\data-migration-v1.json") i.R3 ?e'
  Pop $R5
  StrCmp $R3 -1 0 agentmates_skip_recovery_done
  StrCmp $R5 2 agentmates_roaming_journal_absent
  StrCmp $R5 3 0 agentmates_skip_recovery_done
  agentmates_roaming_journal_absent:
    System::Call 'kernel32::GetFileAttributesW(w "$R2\${ECHOFLOW_PRODUCT_NAME}\data-migration-v1.json") i.R3 ?e'
    Pop $R5
    StrCmp $R3 -1 0 agentmates_skip_recovery_done
    StrCmp $R5 2 agentmates_local_journal_absent
    StrCmp $R5 3 0 agentmates_skip_recovery_done
  agentmates_local_journal_absent:
  ; Writer leases are not transaction journals, even when retained after exit.
  Push "$R2\${ECHOFLOW_PRODUCT_NAME}\${ECHOFLOW_PRODUCT_CONFIG_DIR}\migrations"
  Push "writers"
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done
  ReadEnvStr $R0 CLAUDE_CONFIG_DIR
  StrCmp $R0 "" agentmates_no_config_override
  StrCpy $R0 "0"
  Goto agentmates_skip_recovery_done
  agentmates_no_config_override:
    StrCpy $R0 "0"
  ReadEnvStr $R3 ${ECHOFLOW_LEGACY_PORTABLE_ENV}
  StrCmp $R3 "" 0 agentmates_skip_recovery_done
  ReadEnvStr $R3 ECHOFLOW_APP_PORTABLE_DIR
  StrCmp $R3 "" 0 agentmates_skip_recovery_done

  IfFileExists "$agentMatesPerUserInstallLocation\CLAUDE_CONFIG_DIR\*.*" agentmates_skip_recovery_done 0
  Push "$agentMatesPerUserInstallLocation\CLAUDE_CONFIG_DIR"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done

  Push "$R1\${ECHOFLOW_PRODUCT_NAME}"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" agentmates_check_local_default
  Push "$R2\${ECHOFLOW_PRODUCT_NAME}"
  Push ""
  Call AgentMatesIsAbsentOrEmptyDirectory
  Pop $R3
  StrCmp $R3 "1" 0 agentmates_skip_recovery_done
  StrCpy $R3 $R1
  Goto agentmates_check_profile_default

  agentmates_check_local_default:
    Push "$R2\${ECHOFLOW_PRODUCT_NAME}"
    Push ""
    Call AgentMatesIsAbsentOrEmptyDirectory
    Pop $R3
    StrCmp $R3 "1" agentmates_no_profile_state
    StrCpy $R3 $R2
  agentmates_check_profile_default:
    System::Call 'kernel32::GetFileAttributesW(w "$R3\${ECHOFLOW_PRODUCT_NAME}\app-mode.json") i.R5 ?e'
    Pop $R1
    StrCmp $R5 -1 agentmates_profile_mode_missing
    Push "$R3\${ECHOFLOW_PRODUCT_NAME}\app-mode.json"
    Call AgentMatesIsStrictDefaultMode
    Pop $R0
    Goto agentmates_skip_recovery_done
  agentmates_profile_mode_missing:
    ; Ordinary populated profiles use implicit default mode only when absence is proven.
    StrCmp $R1 2 0 agentmates_skip_recovery_done
    System::Call 'kernel32::GetFileAttributesW(w "$R3\${ECHOFLOW_PRODUCT_NAME}") i.R5'
    IntOp $R5 $R5 & 0x410
    StrCmp $R5 16 0 agentmates_skip_recovery_done
  agentmates_no_profile_state:
    StrCpy $R0 "1"

  agentmates_skip_recovery_done:
    StrCpy $R3 $R0
    ClearErrors
    StrCmp $R4 0 +2
      SetErrors
    Pop $R5
    Pop $R4
    Pop $R2
    Pop $R1
    Pop $R0
    Exch $R3
FunctionEnd

Function AgentMatesRecoverLegacy
  ReadRegStr $4 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $5 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
  ${If} $R0 == ""
    !ifdef UNINSTALL_REGISTRY_KEY_2
      ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
    !endif
  ${EndIf}
  ${If} $4 == ""
  ${AndIf} $R0 != ""
    Push $R0
    Call AgentMatesUninstallerParent
    Pop $4
  ${EndIf}
  ReadRegStr $R1 HKLM "${UNINSTALL_REGISTRY_KEY}" UninstallString
  ${If} $R1 == ""
    !ifdef UNINSTALL_REGISTRY_KEY_2
      ReadRegStr $R1 HKLM "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
    !endif
  ${EndIf}
  ${If} $5 == ""
  ${AndIf} $R1 != ""
    Push $R1
    Call AgentMatesUninstallerParent
    Pop $5
  ${EndIf}

  Push "$INSTDIR"
  Call AgentMatesFinalInstallDir
  Pop $9

  ${If} $4 == ""
  ${AndIf} $5 == ""
    StrCpy $0 "0"
    StrCpy $1 "No registered installation needs legacy data recovery"
    DetailPrint "$1"
    Return
  ${EndIf}

  InitPluginsDir
  File /oname=$PLUGINSDIR\recover-legacy-install-data.ps1 "${BUILD_RESOURCES_DIR}\recover-legacy-install-data.ps1"
  File /oname=$PLUGINSDIR\windows-installer-binary.ps1 "${BUILD_RESOURCES_DIR}\windows-installer-binary.ps1"
  ; Extract from this package, never the old installation the uninstaller may delete.
  StrCpy $R3 "x64"
  !ifdef ECHOFLOW_INSTALLER_RECOVERY_BINARY
    File /oname=$PLUGINSDIR\installer-storage-recovery.exe "${ECHOFLOW_INSTALLER_RECOVERY_BINARY}"
  !else
    !ifdef APP_ARM64
      ${If} ${IsNativeARM64}
        StrCpy $R3 "arm64"
        File /oname=$PLUGINSDIR\installer-storage-recovery.exe "${BUILD_RESOURCES_DIR}\..\src-tauri\binaries\installer-storage-recovery-aarch64-pc-windows-msvc.exe"
      ${Else}
    !endif
    !ifdef APP_64
      File /oname=$PLUGINSDIR\installer-storage-recovery.exe "${BUILD_RESOURCES_DIR}\..\src-tauri\binaries\installer-storage-recovery-x86_64-pc-windows-msvc.exe"
    !endif
    !ifdef APP_ARM64
      ${EndIf}
    !endif
  !endif

  ReadEnvStr $2 APPDATA
  ReadEnvStr $R2 LOCALAPPDATA
  ReadEnvStr $3 USERPROFILE
  ReadEnvStr $6 CLAUDE_CONFIG_DIR
  ReadEnvStr $7 ECHOFLOW_APP_PORTABLE_DIR
  ${If} $7 == ""
    ReadEnvStr $7 ${ECHOFLOW_LEGACY_PORTABLE_ENV}
  ${EndIf}
  ${If} $2 == ""
    StrCpy $0 "21"
    StrCpy $1 "missing current-user APPDATA"
    Return
  ${EndIf}
  ${If} $R2 == ""
    StrCpy $0 "21"
    StrCpy $1 "missing current-user LOCALAPPDATA"
    Return
  ${EndIf}
  ${If} $3 == ""
    StrCpy $0 "21"
    StrCpy $1 "missing current-user USERPROFILE"
    Return
  ${EndIf}

  DetailPrint "Checking registered installations for legacy ${ECHOFLOW_PRODUCT_NAME} data..."
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\recover-legacy-install-data.ps1" -PerUserInstallDir "$4" -PerMachineInstallDir "$5" -CandidateInstallDir "$9" -UserDataDir "$2\${ECHOFLOW_PRODUCT_NAME}" -LocalUserDataDir "$R2\${ECHOFLOW_PRODUCT_NAME}" -DesktopPackageName "${ECHOFLOW_PRODUCT_SLUG}" -LegacyDesktopPackageName "${ECHOFLOW_LEGACY_DESKTOP_PACKAGE_NAME}" -RecoveryBridge "$PLUGINSDIR\installer-storage-recovery.exe" -RecoveryArchitecture "$R3" -ProcessName "${PRODUCT_FILENAME}.exe" -ActiveConfigDir "$6" -ActiveConfigManaged "$7" -InstallerIdentitySafety "$8"'
  Pop $0
  Pop $1
FunctionEnd

!macro AgentMatesRunLegacyRecovery
  ${If} $agentMatesRecoveryDone != "1"
    ReadRegStr $agentMatesPerUserInstallLocation HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $agentMatesPerMachineInstallLocation HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $agentMatesPerUserUninstallString HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
    ReadRegStr $agentMatesPerMachineUninstallString HKLM "${UNINSTALL_REGISTRY_KEY}" UninstallString
    !ifdef UNINSTALL_REGISTRY_KEY_2
      ${If} $agentMatesPerUserUninstallString == ""
        ReadRegStr $agentMatesPerUserUninstallString HKCU "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
      ${EndIf}
      ${If} $agentMatesPerMachineUninstallString == ""
        ReadRegStr $agentMatesPerMachineUninstallString HKLM "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
      ${EndIf}
    !endif

    ${If} $agentMatesPerUserInstallLocation == ""
    ${AndIf} $agentMatesPerMachineInstallLocation == ""
    ${AndIf} $agentMatesPerUserUninstallString == ""
    ${AndIf} $agentMatesPerMachineUninstallString == ""
      StrCpy $agentMatesRecoveryDone "1"
      DetailPrint "No registered installation needs legacy data recovery"
    ${Else}
      StrCpy $8 "trusted-user"
      ${If} ${UAC_IsAdmin}
      ${AndIfNot} ${UAC_IsInnerInstance}
        StrCpy $8 "untrusted-elevated"
      ${EndIf}
      ${If} ${UAC_IsInnerInstance}
        StrCpy $8 "trusted-uac-outer"
      ${EndIf}

      Call AgentMatesCanSkipLegacyRecovery
      Pop $R0
      ${If} $R0 == "1"
        StrCpy $agentMatesRecoveryDone "1"
        DetailPrint "No legacy data candidates found for the registered per-user installation"
      ${Else}
        ${If} ${UAC_IsInnerInstance}
          !insertmacro UAC_AsUser_Call Function AgentMatesRecoverLegacy ${UAC_SYNCREGISTERS}|${UAC_SYNCOUTDIR}|${UAC_SYNCINSTDIR}
        ${Else}
          Call AgentMatesRecoverLegacy
        ${EndIf}

        ${If} $0 != "0"
          DetailPrint "Legacy data recovery stopped the installer (helper exit code: $0; output: $1)"
          ${If} $1 == ""
            StrCpy $1 "Recovery helper failed without diagnostic output (exit code $0)"
          ${EndIf}
          StrCpy $R2 "$1" 16
          ${If} $R2 == "PROFILE_CONFLICT"
            MessageBox MB_ICONSTOP|MB_OK "安装已暂停，无法确定应使用哪份旧版数据。$\r$\n$\r$\n旧版仍可使用，原数据已保留。请通过项目的 GitHub 问题页反馈错误码 PROFILE_CONFLICT。" /SD IDOK
          ${Else}
            StrCpy $R2 "$1" 360
            MessageBox MB_ICONSTOP|MB_OK "${ECHOFLOW_PRODUCT_NAME} stopped setup before removing the old version. Reason: $R2$\r$\n$\r$\nClose the app and retry. If the reason mentions an elevated installer, launch setup normally instead of using Run as administrator.$\r$\n$\r$\n${ECHOFLOW_PRODUCT_NAME} 已在删除旧版本前停止安装。原因：$R2$\r$\n$\r$\n请关闭旧程序后重试；如果原因提到安装器权限过高，请直接双击运行，不要使用“以管理员身份运行”。旧版本和原数据尚未删除。" /SD IDOK
          ${EndIf}
          SetErrorLevel 20
          Quit
        ${EndIf}
        StrCpy $agentMatesRecoveryDone "1"
        DetailPrint "Legacy ${ECHOFLOW_PRODUCT_NAME} data safety check completed"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
!endif

; electron-builder's IS_POWERSHELL_AVAILABLE runs Get-ExecutionPolicy in
; Windows PowerShell 5.1. When setup inherits a PowerShell 7 PSModulePath (it
; was started from pwsh, or by an app or tool running in pwsh), 5.1 tries to
; load PowerShell 7's Microsoft.PowerShell.Security, the command fails, and
; setup treats PowerShell as unavailable. The tasklist fallback then cannot see
; executable paths and tells the user to close the running app manually.
; Removing the variable lets every PowerShell child build its own default path.
!macro AgentMatesUseDefaultPowerShellModulePath
  System::Call 'kernel32::SetEnvironmentVariable(w "PSModulePath", p 0)'
!macroend

!ifdef BUILD_UNINSTALLER
Function un.AgentMatesCheckTerminalMatches
!else
Function AgentMatesCheckTerminalMatches
!endif
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  StrCpy $0 0
  ClearErrors
  FileOpen $1 "$PLUGINSDIR\agentmates-matches.csv" r
  IfErrors agentmates_matches_done
  FileSeek $1 0 END $2
  FileSeek $1 0 SET
  IfErrors agentmates_matches_close
  agentmates_matches_next:
    FileRead $1 $3
    IfErrors agentmates_matches_close
    StrLen $4 '"OpenConsole.exe","'
    StrCpy $4 $3 "" $4
    IntOp $4 $4 + 0
    StrCpy $5 '"OpenConsole.exe","$4",'
    StrLen $6 $5
    StrCpy $3 $3 $6
    StrCmp $3 $5 0 agentmates_matches_close
    System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r4) p.r4'
    StrCmp $4 0 agentmates_matches_close
    System::Call 'kernel32::QueryFullProcessImageNameW(p r4, i 0, w .r3, *i ${NSIS_MAX_STRLEN}) i.r5'
    System::Call 'kernel32::CloseHandle(p r4)'
    StrCmp $5 1 0 agentmates_matches_close
    StrLen $4 "$PROGRAMFILES64\WindowsApps\"
    StrLen $5 "\OpenConsole.exe"
    IntOp $5 0 - $5
    StrCpy $4 $3 $5 $4
    StrCmp $3 "$PROGRAMFILES64\WindowsApps\$4\OpenConsole.exe" 0 agentmates_matches_close
    System::Call 'kernel32::PackageFamilyNameFromFullName(w r4, *i ${NSIS_MAX_STRLEN}, w .r5) i.r6'
    StrCmp $6 0 0 agentmates_matches_close
    StrCmpS $5 "Microsoft.WindowsTerminal_8wekyb3d8bbwe" 0 agentmates_matches_close
    FileSeek $1 0 CUR $3
    IfErrors agentmates_matches_close
    StrCmp $3 $2 0 agentmates_matches_next
    StrCpy $0 1
  agentmates_matches_close:
    FileClose $1
  agentmates_matches_done:
    ClearErrors
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Exch $0
FunctionEnd

!macro AgentMatesFindInstallProcess _FILE _RETURN
  ${If} $IsPowerShellAvailable == 0
    nsExec::ExecToStack '"$PowerShellPath" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\check-install-processes.ps1" -InstallDir "$INSTDIR" -ProcessName "${_FILE}" -Action Find -InstallerPid "$pid"'
    Pop ${_RETURN}
    Pop $agentMatesProcessDiagnostic
    ${If} $agentMatesProcessDiagnostic != ""
      DetailPrint "$agentMatesProcessDiagnostic"
    ${EndIf}
    ; The helper only exits 0 (found or failed closed) or 1 (nothing found).
    ; Anything else means it never ran, e.g. a security tool removed it.
    ${If} ${_RETURN} != 0
    ${AndIf} ${_RETURN} != 1
      DetailPrint "PowerShell process helper did not run (result: ${_RETURN}); using the tasklist fallback."
      StrCpy $IsPowerShellAvailable 1
    ${EndIf}
  ${EndIf}
  ${If} $IsPowerShellAvailable != 0
    Delete "$PLUGINSDIR\agentmates-processes.csv"
    ; No USERNAME filter: it makes tasklist look up the owner of every process,
    ; and that lookup can block forever, which froze setup and the silent
    ; uninstaller with no message. An unknown same-named process blocks setup with the
    ; close-manually message, the fail-closed direction. The timeout turns any
    ; other stall into the enumeration-failed message below: nsExec then pushes
    ; "timeout" (or "error") instead of an exit code, so the result checks must
    ; stay string tests (== / !=); an integer test reads those words as 0.
    nsExec::Exec /TIMEOUT=30000 '"$CmdPath" /D /C tasklist /FO CSV /NH > "$PLUGINSDIR\agentmates-processes.csv"'
    Pop ${_RETURN}
    ${If} ${_RETURN} != 0
      StrCpy $agentMatesProcessDiagnostic "PowerShell unavailable and tasklist process enumeration failed (exit code ${_RETURN}); blocking setup."
      StrCpy ${_RETURN} 0
    ${Else}
      nsExec::Exec /TIMEOUT=30000 '"$CmdPath" /D /S /C ""$SYSDIR\findstr.exe" /I /L /C:"${_FILE}" /C:"agentmates-sidecar-x86_64-pc-windows-msvc.exe" /C:"agentmates-sidecar-aarch64-pc-windows-msvc.exe" /C:"agentmates-sidecar.exe" ${ECHOFLOW_LEGACY_SIDECAR_FINDSTR_ARGS} /C:"OpenConsole.exe" /C:"winpty-agent.exe" /C:"rg.exe" "$PLUGINSDIR\agentmates-processes.csv" > "$PLUGINSDIR\agentmates-matches.csv""'
      Pop ${_RETURN}
      ${If} ${_RETURN} == 0
        !ifdef BUILD_UNINSTALLER
          Call un.AgentMatesCheckTerminalMatches
        !else
          Call AgentMatesCheckTerminalMatches
        !endif
        Pop ${_RETURN}
      ${EndIf}
      ${If} ${_RETURN} == 0
        StrCpy $agentMatesProcessDiagnostic "PowerShell unavailable; the main app, a known sidecar, or a bundled terminal/search helper is running with an unknown path, possibly in another user's session. Close it manually."
      ${ElseIf} ${_RETURN} == 1
        StrCpy $agentMatesProcessDiagnostic "PowerShell unavailable; exact-image fallback found no main app, known sidecar, or bundled terminal/search helper. Differently named child processes cannot be attributed without path data."
      ${Else}
        StrCpy $agentMatesProcessDiagnostic "PowerShell unavailable and fallback process filtering failed (exit code ${_RETURN}); blocking setup."
        StrCpy ${_RETURN} 0
      ${EndIf}
    ${EndIf}
    DetailPrint "$agentMatesProcessDiagnostic"
  ${EndIf}
!macroend

!macro AgentMatesKillInstallProcess _FILE _FORCE
  Push $0
  ${If} ${_FORCE} == 1
    StrCpy $0 "KillForce"
  ${Else}
    StrCpy $0 "Kill"
  ${EndIf}

  ${If} $IsPowerShellAvailable == 0
    nsExec::ExecToStack '"$PowerShellPath" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\check-install-processes.ps1" -InstallDir "$INSTDIR" -ProcessName "${_FILE}" -Action "$0" -InstallerPid "$pid"'
    Pop $0
    Pop $agentMatesProcessDiagnostic
    ${If} $agentMatesProcessDiagnostic != ""
      DetailPrint "$agentMatesProcessDiagnostic"
    ${EndIf}
  ${Else}
    StrCpy $agentMatesProcessDiagnostic "PowerShell unavailable; refusing to terminate by image name because the executable path is unknown. Close the app manually."
    DetailPrint "$agentMatesProcessDiagnostic"
  ${EndIf}
  Pop $0
!macroend

!macro customCheckAppRunning
  InitPluginsDir
  !insertmacro AgentMatesUseDefaultPowerShellModulePath
  !insertmacro IS_POWERSHELL_AVAILABLE
  ${If} $IsPowerShellAvailable == 0
    ; `File` aborts setup when a security tool blocks the .ps1 write (#1486);
    ; a failed FileWrite falls back to the tasklist path instead.
    !insertmacro AgentMatesWriteInstallProcessHelper "$PLUGINSDIR\check-install-processes.ps1" $agentMatesProcessHelperWriteBlocked
    ; IfErrors consumes the flag. The writer returns an explicit status so an
    ; existing but locked file cannot mask an open or partial-write failure.
    ${If} $agentMatesProcessHelperWriteBlocked == "1"
    ${OrIfNot} ${FileExists} "$PLUGINSDIR\check-install-processes.ps1"
      DetailPrint "Could not write the PowerShell process helper (often blocked by security software); using the tasklist fallback."
      StrCpy $IsPowerShellAvailable 1
      StrCpy $agentMatesProcessHelperWriteBlocked "1"
    ${EndIf}
  ${EndIf}
  StrCpy $agentMatesProcessDiagnostic ""
  ${GetProcessInfo} 0 $pid $1 $2 $3 $4
  ${If} $3 != "${APP_EXECUTABLE_FILENAME}"
    ${If} ${isUpdated}
      Sleep 300
    ${EndIf}

    !insertmacro AgentMatesFindInstallProcess "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 == 0
      ${If} ${isUpdated}
        Sleep 1000
        Goto agentmates_stop_process
      ${EndIf}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK agentmates_stop_process
      SetErrorLevel 22
      Quit

      agentmates_stop_process:
        DetailPrint "$(appClosing)"
        !insertmacro AgentMatesKillInstallProcess "${APP_EXECUTABLE_FILENAME}" 0
        Sleep 300
        StrCpy $R1 0

      agentmates_process_retry:
        IntOp $R1 $R1 + 1
        !insertmacro AgentMatesFindInstallProcess "${APP_EXECUTABLE_FILENAME}" $R0
        ${If} $R0 == 0
          Sleep 1000
          !insertmacro AgentMatesKillInstallProcess "${APP_EXECUTABLE_FILENAME}" 1
          !insertmacro AgentMatesFindInstallProcess "${APP_EXECUTABLE_FILENAME}" $R0
          ${If} $R0 == 0
            DetailPrint `Waiting for "${PRODUCT_NAME}" to close.`
            Sleep 2000
          ${Else}
            Goto agentmates_process_not_running
          ${EndIf}
        ${Else}
          Goto agentmates_process_not_running
        ${EndIf}

        ${If} $R1 > 1
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)$\r$\n$\r$\n$agentMatesProcessDiagnostic" /SD IDCANCEL IDRETRY agentmates_process_retry
          SetErrorLevel 22
          Quit
        ${Else}
          Goto agentmates_process_retry
        ${EndIf}

      agentmates_process_not_running:
    ${EndIf}
  ${EndIf}
  !ifndef BUILD_UNINSTALLER
    !insertmacro AgentMatesRunLegacyRecovery
  !endif
!macroend

!ifdef BUILD_UNINSTALLER
!macro customUnInstall
  ClearErrors
  GetFullPathName /SHORT $R0 "$INSTDIR"
  ${IfNot} ${Errors}
  ${AndIf} $R0 != ""
    StrCpy $INSTDIR $R0
  ${EndIf}
!macroend
!else
!macro customPageAfterChangeDir
  Function AgentMatesRecoveryBeforeInstall
    ${If} ${UAC_IsInnerInstance}
      !insertmacro AgentMatesRunLegacyRecovery
    ${EndIf}
    Abort
  FunctionEnd
  Page custom AgentMatesRecoveryBeforeInstall
!macroend

; Installed 0.6.x and older uninstallers still extract the process helper with
; `File`, so a security tool that blocks the .ps1 write makes them abort in
; un.onInit before touching any file (#1486). electron-builder would then quit
; and strand the user on the old version. Only when this installer saw the
; same block itself, install over the old files; exit code 22 (the old
; uninstaller found the app running) and every other failure stay fatal.
!macro AgentMatesHandleOldUninstallerResult
  ${If} $R0 != 0
  ${AndIf} $R0 != 22
  ${AndIf} $agentMatesProcessHelperWriteBlocked == "1"
    DetailPrint `Old uninstaller exited with code $R0 and this installer could not write its helper script either (security software); installing over the existing files.`
  ${ElseIf} $R0 != 22
  ${AndIf} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
  ${ElseIf} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro customUnInstallCheck
  !insertmacro AgentMatesHandleOldUninstallerResult
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro AgentMatesHandleOldUninstallerResult
!macroend

; Runs from customInit, before the install section runs old-uninstaller or writes
; new files. customInit expands before installUtil.nsh, so only plain NSIS commands
; and StdUtils (already included by electron-builder) may be used here. Never pass
; --delete-app-data: user data stays with the upgraded app.
!macro AgentMatesUninstallLegacyKey ROOT_KEY UNINSTALL_KEY INSTALL_KEY
  ReadRegStr $R7 ${ROOT_KEY} "${UNINSTALL_KEY}" UninstallString
  ${If} $R7 != ""
    ; GetInQuotes and GetFileParent are Functions in installUtil.nsh, resolved at link time.
    Push $R7
    Call GetInQuotes
    Pop $R6
    ${If} ${FileExists} "$R6"
      Push $R6
      Call GetFileParent
      Pop $R5
      CopyFiles /SILENT "$R6" "$PLUGINSDIR\old-uninstaller-legacy.exe"
      ${If} "${ROOT_KEY}" == "HKEY_CURRENT_USER"
      ${OrIf} $installMode != "all"
        StrCpy $R4 "/currentuser"
      ${Else}
        StrCpy $R4 "/allusers"
      ${EndIf}
      ExecWait '"$PLUGINSDIR\old-uninstaller-legacy.exe" /S /KEEP_APP_DATA $R4 --updated _?=$R5' $R0
      ${If} $R0 != 0
        ExecWait '"$R6" /S /KEEP_APP_DATA $R4 --updated _?=$R5' $R0
      ${EndIf}
      ${If} $R0 == 0
        DeleteRegKey "${ROOT_KEY}" "${UNINSTALL_KEY}"
        DeleteRegKey "${ROOT_KEY}" "${INSTALL_KEY}"
      ${Else}
        DetailPrint `Legacy pre-AgentMates uninstaller failed with exit code $R0; removing its stale registry entries so only one app is listed.`
        DeleteRegKey "${ROOT_KEY}" "${UNINSTALL_KEY}"
        DeleteRegKey "${ROOT_KEY}" "${INSTALL_KEY}"
      ${EndIf}
    ${Else}
      DeleteRegKey "${ROOT_KEY}" "${UNINSTALL_KEY}"
      DeleteRegKey "${ROOT_KEY}" "${INSTALL_KEY}"
    ${EndIf}
  ${Else}
    DeleteRegKey "${ROOT_KEY}" "${INSTALL_KEY}"
  ${EndIf}
!macroend

!macro customInit
  ; An ARM64-only archive has no payload on x64. Stop before the old uninstall.
  !ifdef APP_ARM64
    !ifndef APP_64
      ${IfNot} ${IsNativeARM64}
        MessageBox MB_ICONSTOP|MB_OK "此安装程序需要 Windows ARM64。" /SD IDOK
        SetErrorLevel 20
        Quit
      ${EndIf}
    !endif
  !endif
  ; The builder mutex is per session. Keep the outer setup's cross-session
  ; handle until process exit, including the gap between recovery and uninstall.
  ${IfNot} ${UAC_IsInnerInstance}
    System::Call 'kernel32::CreateMutexW(p 0, i 1, w "Global\${APP_GUID}-install") p.s ?e'
    Pop $0
    Pop $echoFlowInstallerMutex
    ${If} $echoFlowInstallerMutex == 0
    ${OrIf} $0 == 183
      MessageBox MB_ICONSTOP|MB_OK "已有安装正在进行，或安装锁不可用。" /SD IDOK
      SetErrorLevel 20
      Quit
    ${EndIf}
  ${EndIf}
  StrCpy $agentMatesRecoveryDone "0"
  InitPluginsDir
  !insertmacro AgentMatesUninstallLegacyKey HKEY_CURRENT_USER "${ECHOFLOW_LEGACY_UNINSTALL_KEY_CLAUDE_DESKTOP}" "${ECHOFLOW_LEGACY_INSTALL_KEY_CLAUDE_DESKTOP}"
  !insertmacro AgentMatesUninstallLegacyKey HKEY_CURRENT_USER "${ECHOFLOW_LEGACY_UNINSTALL_KEY_CCH_DESKTOP}" "${ECHOFLOW_LEGACY_INSTALL_KEY_CCH_DESKTOP}"
  ${If} $installMode == "all"
    !insertmacro AgentMatesUninstallLegacyKey HKEY_LOCAL_MACHINE "${ECHOFLOW_LEGACY_UNINSTALL_KEY_CLAUDE_DESKTOP}" "${ECHOFLOW_LEGACY_INSTALL_KEY_CLAUDE_DESKTOP}"
    !insertmacro AgentMatesUninstallLegacyKey HKEY_LOCAL_MACHINE "${ECHOFLOW_LEGACY_UNINSTALL_KEY_CCH_DESKTOP}" "${ECHOFLOW_LEGACY_INSTALL_KEY_CCH_DESKTOP}"
  ${EndIf}
  ${If} ${UAC_IsInnerInstance}
  ${AndIf} ${Silent}
    !insertmacro AgentMatesRunLegacyRecovery
  ${EndIf}
!macroend
!endif
