import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { resolveMobileShellLayout, useMobileShellLayout } from './mobileShellLayout'

describe('resolveMobileShellLayout', () => {
  it('changes shell when the primary pointer changes at the same width', () => {
    const listeners = new Set<() => void>()
    let coarse = false
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() { return query === '(pointer: coarse)' && coarse },
      addEventListener: (_: string, cb: () => void) => listeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
    }))
    const hook = renderHook(() => useMobileShellLayout(false))
    try {
      expect(hook.result.current).toBe('desktop')
      coarse = true
      act(() => { listeners.forEach(listener => listener()) })
      expect(hook.result.current).toBe('tablet')
    } finally {
      hook.unmount()
      vi.unstubAllGlobals()
    }
    expect(listeners.size).toBe(0)
  })

  it('keeps Electron on the desktop shell at any size', () => {
    expect(resolveMobileShellLayout({ desktopRuntime: true, coarsePointer: true, narrow: true })).toBe('desktop')
  })

  it('treats any narrow browser window as a phone', () => {
    expect(resolveMobileShellLayout({ desktopRuntime: false, coarsePointer: false, narrow: true })).toBe('phone')
    expect(resolveMobileShellLayout({ desktopRuntime: false, coarsePointer: true, narrow: true })).toBe('phone')
  })

  it('makes a wide window a tablet only when its primary pointer is touch', () => {
    // iPad or an Android tablet.
    expect(resolveMobileShellLayout({ desktopRuntime: false, coarsePointer: true, narrow: false })).toBe('tablet')
    // A desktop, or a laptop whose screen also takes touch: mouse or trackpad first.
    expect(resolveMobileShellLayout({ desktopRuntime: false, coarsePointer: false, narrow: false })).toBe('desktop')
  })

  it('keeps a touch-screen laptop with a fine primary pointer on the desktop shell', () => {
    // A wide browser window, a mouse/trackpad as the primary pointer, and a
    // touchscreen: matchMedia reports a fine pointer, so the shell stays desktop.
    document.documentElement.removeAttribute('data-touch-h5')
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: fine)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    const hook = renderHook(() => useMobileShellLayout(false))
    try {
      expect(hook.result.current).toBe('desktop')
    } finally {
      hook.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('falls back to the tablet shell when touch-H5 marked the document', () => {
    // Browsers without pointer media queries: touchH5.ts marks the document
    // through maxTouchPoints, and the shell must agree with that marker.
    document.documentElement.setAttribute('data-touch-h5', 'true')
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    const hook = renderHook(() => useMobileShellLayout(false))
    try {
      expect(hook.result.current).toBe('tablet')
    } finally {
      hook.unmount()
      document.documentElement.removeAttribute('data-touch-h5')
      vi.unstubAllGlobals()
    }
  })
})
