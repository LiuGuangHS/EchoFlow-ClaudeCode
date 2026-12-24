import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getBaseUrl, setAuthToken, setBaseUrl } from '@/api/client'
import { endConnection } from '@/api/connectionLifetime'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { useSettingsStore } from '@/stores/settingsStore'
import { MediaPlayer } from './MediaPlayer'

const base = getBaseUrl()
const src = base + '/preview-fs/s1/audio/Take%201.mp3'
const create = vi.fn(() => 'blob:fixture')
const revoke = vi.fn()
beforeEach(() => {
  useSettingsStore.setState({ locale: 'en' })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create
    static revokeObjectURL = revoke
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  Reflect.deleteProperty(window, 'desktopHost')
  setAuthToken(null)
  setBaseUrl(base)
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
})

it('switches between clips and pauses on unmount', () => {
  const view = render(<>
    <MediaPlayer kind="audio" inline src={src} />
    <MediaPlayer kind="audio" inline src={src + '?v=2'} label="B" />
  </>)
  const [a, b] = view.container.querySelectorAll('audio')
  expect(a).toHaveAccessibleName('Take 1.mp3')
  expect(b).toHaveAccessibleName('B')
  fireEvent.play(a!)
  fireEvent.play(b!)
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1)
  view.unmount()
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(2)
})

it('defers authenticated H5 playback, resumes after a refused stream, and revokes on switching hosts', async () => {
  setAuthToken('fixture-credential')
  const download = vi.fn(async () => new Response(new Uint8Array([1, 2])))
  vi.stubGlobal('fetch', download)
  const view = render(<MediaPlayer inline kind="audio" src={src} />)
  const audio = view.container.querySelector('audio')!
  expect(audio.preload).toBe('none')
  expect(audio.src).not.toContain('fixture-credential')
  expect(download).not.toHaveBeenCalled()
  fireEvent.play(audio)
  fireEvent.error(audio)
  await waitFor(() => expect(view.container.querySelector('audio')).toHaveAttribute('src', 'blob:fixture'))
  fireEvent.loadedMetadata(view.container.querySelector('audio')!)
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce()
  expect(download).toHaveBeenCalledOnce()
  act(() => endConnection())
  expect(revoke).toHaveBeenCalledWith('blob:fixture')
  expect(view.container.querySelector('audio')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
})

it('keeps native desktop streaming and shows an action for a zero-dimension video', () => {
  window.desktopHost = { ...browserHost, kind: 'electron', isDesktop: true }
  setAuthToken('fixture-credential')
  const view = render(<MediaPlayer kind="video" src={base + '/preview-fs/s1/a.mp4'} systemAction={<button>Open file</button>} />)
  const video = view.container.querySelector('video')!
  expect(video).toHaveAttribute('preload', 'metadata')
  expect(video).toHaveAttribute('playsinline')
  fireEvent.loadedMetadata(video)
  expect(screen.getByRole('button', { name: 'Open file' })).toBeVisible()
})

it('bounds cross-origin HTTPS downloads and ignores late blobs when a different file is selected', async () => {
  setBaseUrl('https://remote.test')
  let finish!: (value: Response) => void
  const download = vi.fn((_url: string, _opts: RequestInit) => new Promise<Response>(resolve => { finish = resolve }))
  vi.stubGlobal('fetch', download)
  const url = 'https://remote.test/preview-fs/s1/clip.mp4'
  const view = render(<MediaPlayer kind="video" src={url} size={80 * 1024 * 1024} />)
  expect(download).not.toHaveBeenCalled()
  expect(view.container.querySelector('video')).toBeNull()
  view.rerender(<MediaPlayer kind="video" src={url + '?v=1'} size={200} />)
  expect(download).toHaveBeenCalledOnce()
  view.rerender(<MediaPlayer kind="audio" src="data:audio/wav;base64,QUJD" />)
  expect(download.mock.calls[0]![1].signal!.aborted).toBe(true)
  await act(async () => finish(new Response(new Uint8Array([1]))))
  expect(create).not.toHaveBeenCalled()
  expect(view.container.querySelector('video')).toBeNull()
})
