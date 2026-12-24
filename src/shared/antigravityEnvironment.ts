const environmentKeys = new Set([
  'HOME', 'USERPROFILE', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'TMPDIR', 'TEMP', 'TMP', 'LANG',
  'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'COMSPEC', 'WINDIR', 'PATHEXT', 'PROGRAMFILES',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS', 'GEMINI_HOME', 'AGY_ADC_AUTH', 'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
  'ALL_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'AGY_CLI_AUTO_COMPACT_OVERRIDE',
])

export function antigravityEnvironment(source: NodeJS.ProcessEnv) {
  return Object.fromEntries(Object.entries(source).filter(([key]) => environmentKeys.has(key.toUpperCase())))
}
