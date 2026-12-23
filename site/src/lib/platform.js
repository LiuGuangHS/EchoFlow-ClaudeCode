/**
 * 首屏主下载按钮按访客的系统显示对应桌面版。手机、平板（包括 UA 伪装成 Mac 的 iPadOS）
 * 和 ChromeOS 没有可直接安装的桌面包，返回 null，由调用方显示通用的「下载桌面端」。
 */
export function detectDesktopPlatform({
  userAgent = '',
  userAgentData,
  platform: legacyPlatform = '',
  maxTouchPoints = 0,
} = {}) {
  const platform = userAgentData?.platform || legacyPlatform
  if (userAgentData?.mobile || /Android|iOS|iPhone|iPad|iPod|Chrome OS|CrOS/i.test(platform)) return null
  if (/Android|iPhone|iPad|iPod|Mobile|CrOS/i.test(userAgent)) return null
  if (/Mac/i.test(platform)) return maxTouchPoints > 1 ? null : 'macOS'
  if (/Win/i.test(platform)) return 'Windows'
  if (/Linux/i.test(platform)) return 'Linux'
  if (/Macintosh|Mac OS X/i.test(userAgent)) return maxTouchPoints > 1 ? null : 'macOS'
  if (/Windows/i.test(userAgent)) return 'Windows'
  if (/Linux|X11/i.test(userAgent)) return 'Linux'
  return null
}

export function currentDesktopPlatform() {
  return detectDesktopPlatform(globalThis.navigator)
}
