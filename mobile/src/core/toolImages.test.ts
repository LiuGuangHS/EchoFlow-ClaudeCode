import { describe, expect, test } from 'bun:test'
import { createToolImageLoader, inlineToolImageUri } from './toolImages'
import type { ToolImageVariant } from './client'

const ref = (n: number) => ({ mimeType: 'image/png', url: `/api/sessions/s/tool-images/toolu_${n}/0` })

function fakeClient(fail = new Set<string>()) {
  const calls: string[] = []
  const gates = new Map<string, () => void>()
  return {
    calls,
    release: (key: string) => gates.get(key)?.(),
    client: {
      image: (url: string, variant: ToolImageVariant) => {
        const key = `${url}?${variant}`
        calls.push(key)
        return new Promise<string>((resolve, reject) => {
          gates.set(key, () => fail.has(key) ? reject(new Error('offline')) : resolve(`data:image/webp;base64,${key}`))
        })
      },
    },
  }
}

describe('tool image loader', () => {
  test('workspace previews share one authenticated file read, refuse cross-session tool URLs and invalid content', async () => {
    const calls: string[] = []
    const client = {
      async get<T>(url: string) {
        calls.push(url)
        return { state: 'ok', previewType: 'image', dataUrl: url.endsWith('svg')
          ? 'data:image/svg+xml;base64,PHN2Zz4=' : 'data:image/png;base64,aGk=' } as T
      },
      async image() { throw new Error('unexpected image route') },
    }
    const loader = createToolImageLoader(client, 'id#1')
    const image = { mimeType: 'image/png', workspacePath: 'a/中 文.png' }
    const results = await Promise.all([loader.load(image, 'thumb'), loader.load(image, 'full')])
    expect(results).toEqual(['data:image/png;base64,aGk=', 'data:image/png;base64,aGk='])
    expect(calls).toEqual(['/api/sessions/id%231/workspace/file?path=a%2F%E4%B8%AD%20%E6%96%87.png'])
    expect(loader.peek(image, 'full')).toBe(results[0]!)
    await expect(loader.load(ref(1), 'full')).rejects.toThrow('会话')
    await expect(loader.load({ ...image, workspacePath: '../bad' }, 'thumb')).rejects.toThrow('地址')
    await expect(loader.load({ ...image, workspacePath: 'bad.svg' }, 'thumb')).rejects.toThrow('图片')
    expect(calls).toHaveLength(2)
  })

  test('session media-image references load within their session and are keyed by generation', async () => {
    const fake = fakeClient()
    const loader = createToolImageLoader(fake.client, 's')
    const url = '/api/sessions/s/media-image?path=%2Ftmp%2Fpreview.png'
    const v1 = { mimeType: 'image/png', url, version: 'msg-1' }
    const v2 = { mimeType: 'image/png', url, version: 'msg-2' }
    const first = loader.load(v1, 'thumb')
    fake.release(`${url}?thumb`)
    await first
    expect(loader.peek(v1, 'thumb')).toBeDefined()
    expect(loader.peek(v2, 'thumb')).toBeUndefined()
    const second = loader.load(v2, 'thumb')
    fake.release(`${url}?thumb`)
    await second
    expect(fake.calls).toEqual([`${url}?thumb`, `${url}?thumb`])
    await expect(loader.load({ mimeType: 'image/png', url: '/api/sessions/other/media-image?path=%2Ftmp%2Fx.png' }, 'thumb'))
      .rejects.toThrow('会话')
    expect(fake.calls).toHaveLength(2)
  })

  test('clearing the active conversation aborts a pending download', async () => {
    let active: AbortSignal | undefined
    const loader = createToolImageLoader({
      image: async (_, __, options) => { active = options?.signal; return 'fixture' },
    })
    const loading = loader.load(ref(1), 'thumb')
    loader.clear()
    expect(active?.aborted).toBe(true)
    await loading
    expect(loader.peek(ref(1), 'thumb')).toBeUndefined()
  })
  test('draws inline images from older computers without a request', async () => {
    const fake = fakeClient()
    const loader = createToolImageLoader(fake.client)
    const inline = { mimeType: 'image/png', data: 'aGk=' }
    expect(inlineToolImageUri(inline)).toBe('data:image/png;base64,aGk=')
    expect(loader.peek(inline, 'thumb')).toBe('data:image/png;base64,aGk=')
    await expect(loader.load(inline, 'full')).resolves.toBe('data:image/png;base64,aGk=')
    expect(fake.calls).toEqual([])
  })

  test('shares one download per image and variant and keeps the result', async () => {
    const fake = fakeClient()
    const loader = createToolImageLoader(fake.client)
    const a = loader.load(ref(1), 'thumb')
    const b = loader.load(ref(1), 'thumb')
    expect(fake.calls).toEqual(['/api/sessions/s/tool-images/toolu_1/0?thumb'])
    fake.release('/api/sessions/s/tool-images/toolu_1/0?thumb')
    expect(await a).toBe(await b)
    expect(loader.peek(ref(1), 'thumb')).toBe(await a)
    expect(loader.peek(ref(1), 'full')).toBeUndefined()
    await loader.load(ref(1), 'thumb')
    expect(fake.calls).toHaveLength(1)
  })

  test('a failed download is retried on the next request', async () => {
    const key = '/api/sessions/s/tool-images/toolu_2/0?thumb'
    const fake = fakeClient(new Set([key]))
    const loader = createToolImageLoader(fake.client)
    const first = loader.load(ref(2), 'thumb')
    fake.release(key)
    await expect(first).rejects.toThrow('offline')
    expect(loader.peek(ref(2), 'thumb')).toBeUndefined()
    void loader.load(ref(2), 'thumb').catch(() => {})
    expect(fake.calls).toEqual([key, key])
  })

  test('keeps only the most recent originals', async () => {
    const fake = fakeClient()
    const loader = createToolImageLoader(fake.client)
    for (const n of [1, 2, 3, 4]) {
      const loading = loader.load(ref(n), 'full')
      fake.release(`/api/sessions/s/tool-images/toolu_${n}/0?full`)
      await loading
    }
    expect(loader.peek(ref(1), 'full')).toBeUndefined()
    expect(loader.peek(ref(4), 'full')).toBeDefined()
    expect(loader.peek(ref(2), 'full')).toBeDefined()
  })
})
test('a late image from before a memory warning cannot repopulate the cache', async () => {
  let release!: (value: string) => void
  const loader = createToolImageLoader({ image: () => new Promise<string>(resolve => { release = resolve }) })
  const image = { mimeType: 'image/jpeg', url: '/api/sessions/one/tool-images/img/1' }
  const download = loader.load(image, 'full')
  loader.clear()
  release('memory-only')
  expect(await download).toBe('memory-only')
  expect(loader.peek(image, 'full')).toBeUndefined()
})
