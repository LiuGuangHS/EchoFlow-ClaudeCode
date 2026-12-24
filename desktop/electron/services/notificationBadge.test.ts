import { describe, expect, it, vi } from 'vitest'
import { setNotificationBadge } from './notificationBadge'

function fixture(platform: NodeJS.Platform) {
  const window = { isDestroyed: vi.fn(() => false), setOverlayIcon: vi.fn() }
  const app = { setBadgeCount: vi.fn(() => true) }
  const image = { createFromBitmap: vi.fn((pixels: Buffer) => ({ pixels })) }
  const send = (count: number) => setNotificationBadge(app, window as never, image as never, count, platform)
  return { app, window, image, send }
}

describe('unread task indicator', () => {
  it.each(['darwin', 'linux'] as const)('uses the application count for %s', platform => {
    const { app, send, window } = fixture(platform)
    send(120)
    send(0)
    expect(app.setBadgeCount.mock.calls).toEqual([[120], [0]])
    expect(window.setOverlayIcon).not.toHaveBeenCalled()
  })

  it('renders a bounded Windows icon, keeps the precise count accessible and clears on zero', () => {
    const { app, send, window, image } = fixture('win32')
    for (const count of [1, 2, 20, 101, 321]) send(count)
    const pixels = image.createFromBitmap.mock.calls.map(([value]) => value)
    expect(pixels[0]).toHaveLength(32 * 32 * 4)
    expect(pixels[0]).not.toEqual(pixels[1])
    expect(pixels[1]).not.toEqual(pixels[2])
    expect(pixels[3]).toEqual(pixels[4])
    expect(window.setOverlayIcon).toHaveBeenLastCalledWith(expect.anything(), '321')
    send(0)
    expect(window.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
    window.isDestroyed.mockReturnValue(true)
    send(3)
    expect(window.setOverlayIcon).toHaveBeenCalledTimes(6)
    expect(app.setBadgeCount).not.toHaveBeenCalled()
  })
})
