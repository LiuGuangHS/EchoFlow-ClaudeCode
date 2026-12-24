import type { App, BrowserWindow, NativeImage } from 'electron'

const glyphs: Record<string, string[]> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  '+': ['000', '010', '111', '010', '000'],
}

// A small BGRA taskbar overlay with no font dependency or renderer round trip.
function badgeBitmap(count: number) {
  const text = count > 99 ? '99+' : String(count)
  const scale = text.length === 1 ? 4 : text.length === 2 ? 3 : 2
  const left = Math.floor((32 - (text.length * 4 - 1) * scale) / 2)
  const top = Math.floor((32 - 5 * scale) / 2)
  const pixels = Buffer.alloc(32 * 32 * 4)
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      if ((x - 15.5) ** 2 + (y - 15.5) ** 2 > 16 ** 2) continue
      const column = Math.floor((x - left) / scale)
      const row = Math.floor((y - top) / scale)
      const digit = text[Math.floor(column / 4)]
      const ink = digit && glyphs[digit]?.[row]?.[column % 4] === '1'
      pixels.writeUInt32LE(ink ? 0xffffffff : 0xffdc303f, 4 * (y * 32 + x))
    }
  }
  return pixels
}

export function setNotificationBadge(
  app: Pick<App, 'setBadgeCount'>,
  window: Pick<BrowserWindow, 'isDestroyed' | 'setOverlayIcon'>,
  image: { createFromBitmap(data: Buffer, size: { width: number; height: number }): NativeImage },
  count: number,
  platform = process.platform,
) {
  if (platform !== 'win32') {
    app.setBadgeCount(count)
    return
  }
  if (window.isDestroyed()) return
  const icon = count ? image.createFromBitmap(badgeBitmap(count), { width: 32, height: 32 }) : null
  window.setOverlayIcon(icon, count ? String(count) : '')
}
