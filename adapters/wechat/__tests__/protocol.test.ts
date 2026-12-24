import { afterEach, describe, expect, it } from 'bun:test'
import { buildClientVersion, extractWechatText, getWechatUpdates, sendWechatText, sendWechatTyping } from '../protocol.js'
import { collectWechatMediaCandidates, WechatMediaService } from '../media.js'
import { AttachmentStore } from '../../common/attachment/attachment-store.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCipheriv } from 'node:crypto'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('WeChat protocol helpers', () => {
  it('uses the encoded CDN parameter and the original media key for quoted images, videos and files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wechat-cdn-'))
    try {
      const key = Buffer.alloc(16, 12)
      const cipher = createCipheriv('aes-128-ecb', key, null)
      const encrypted = Buffer.concat([cipher.update('sample'), cipher.final()])
      const media = { encrypt_query_param: 'abc+/=xyz', aes_key: key.toString('base64') }
      const image = { type: 2, image_item: { media, aeskey: key.toString('hex') } }
      const candidates = collectWechatMediaCandidates([
        image, { type: 1, ref_msg: { message_item: image } }, { type: 5, video_item: { media } },
        { type: 4, file_item: { media, file_name: 'sample.txt' } },
      ])
      expect(candidates.map(c => c.kind)).toEqual(['image', 'file', 'file'])
      expect(collectWechatMediaCandidates([{ type: 1, ref_msg: { message_item: image } }])).toHaveLength(1)
      globalThis.fetch = (async input => {
        const url = new URL(String(input))
        expect(url.origin + url.pathname).toBe('https://novac2c.cdn.weixin.qq.com/c2c/download')
        expect(url.searchParams.get('encrypted_query_param')).toBe('abc+/=xyz')
        return new Response(encrypted)
      }) as typeof fetch
      const service = new WechatMediaService(new AttachmentStore({ root }))
      for (const candidate of candidates) expect((await service.downloadCandidate(candidate, 's')).buffer.toString()).toBe('sample')
      await expect(service.downloadCandidate({ ...candidates[0]!, url: 'http://127.0.0.1/private' }, 's')).rejects.toThrow(/CDN/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('cancels a stalled send receipt even after the HTTP headers arrived', async () => {
    let cancelled = false
    const body = new ReadableStream({
      start(controller) { setTimeout(() => { if (!cancelled) controller.close() }, 150) },
      cancel() { cancelled = true },
    })
    globalThis.fetch = (async () => new Response(body)) as unknown as typeof fetch
    await expect(sendWechatText({ baseUrl: 'https://fixture.invalid', token: 'fixture', to: 'chat', text: 'test', timeoutMs: 20 }))
      .rejects.toThrow(/timed out/i)
    expect(cancelled).toBe(true)
  })
  it('encodes iLink client versions like the OpenClaw Weixin plugin', () => {
    expect(buildClientVersion('2.1.7')).toBe((2 << 16) | (1 << 8) | 7)
    expect(buildClientVersion('1.0.11')).toBe(65547)
  })

  it('extracts plain text from WeChat message items', () => {
    expect(extractWechatText([
      { type: 1, text_item: { text: 'hello' } },
    ])).toBe('hello')
  })

  it('extracts voice transcription when text items are absent', () => {
    expect(extractWechatText([
      { type: 3, voice_item: { text: 'voice text' } },
    ])).toBe('voice text')
  })

  it('preserves quoted text context', () => {
    expect(extractWechatText([
      {
        type: 1,
        text_item: { text: 'reply' },
        ref_msg: {
          title: 'quote title',
          message_item: { type: 1, text_item: { text: 'quoted body' } },
        },
      },
    ])).toBe('[引用: quote title | quoted body]\nreply')
  })

  it('collects image and file media candidates from message items', () => {
    expect(collectWechatMediaCandidates([
      {
        type: 2,
        msg_id: 'img-1',
        image_item: {
          aeskey: '00112233445566778899aabbccddeeff',
          media: {
            full_url: 'https://cdn.example.com/image',
            encrypt_query_param: 'enc=1',
          },
        },
      },
      {
        type: 4,
        msg_id: 'file-1',
        file_item: {
          file_name: 'report.pdf',
          media: {
            full_url: 'https://cdn.example.com/file',
            aes_key: Buffer.from('00112233445566778899aabbccddeeff').toString('base64'),
          },
        },
      },
    ])).toMatchObject([
      {
        kind: 'image',
        name: 'wechat-image-img-1.jpg',
        url: 'https://cdn.example.com/image',
      },
      {
        kind: 'file',
        name: 'report.pdf',
        url: 'https://cdn.example.com/file',
        mimeType: 'application/pdf',
      },
    ])
  })

  it('distinguishes poll cancellation from a normal long-poll timeout', async () => {
    globalThis.fetch = ((_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      return new Promise<Response>((_, reject) => {
        const signal = init!.signal!
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    }) as typeof fetch
    const params = { baseUrl: 'http://127.0.0.1', token: 'fixture-token', getUpdatesBuf: 'cursor', timeoutMs: 25 }
    const stop = new AbortController()
    const cancelled = getWechatUpdates({ ...params, signal: stop.signal })
    stop.abort()
    await expect(cancelled).rejects.toBe(stop.signal.reason)
    await expect(getWechatUpdates({ ...params, signal: new AbortController().signal })).resolves.toEqual({
      ret: 0, msgs: [], get_updates_buf: 'cursor',
    })
  })

  it('throws when sendmessage returns a non-zero WeChat ret code', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ ret: 40001, errmsg: 'bad context_token' }), { status: 200 })) as unknown as typeof fetch

    await expect(sendWechatText({
      baseUrl: 'https://api.example.com',
      token: 'token',
      to: 'user',
      text: 'hello',
      contextToken: 'stale-context',
    })).rejects.toThrow('wechatSendMessage returned 40001: bad context_token')
  })

  it('allows successful sendmessage responses', async () => {
    const requests: string[] = []
    globalThis.fetch = (async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      requests.push(String(init?.body ?? ''))
      return new Response(JSON.stringify({ ret: 0 }), { status: 200 })
    }) as unknown as typeof fetch

    await sendWechatText({
      baseUrl: 'https://api.example.com',
      token: 'token',
      to: 'user',
      text: 'hello',
      contextToken: 'ctx',
    })

    expect(requests).toHaveLength(1)
    expect(JSON.parse(requests[0]!).msg.context_token).toBe('ctx')
  })

  it('throws when sendtyping returns a non-zero WeChat ret code', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ ret: 42001, errmsg: 'typing ticket expired' }), { status: 200 })) as unknown as typeof fetch

    await expect(sendWechatTyping({
      baseUrl: 'https://api.example.com',
      token: 'token',
      ilinkUserId: 'user',
      typingTicket: 'ticket',
      status: 'typing',
    })).rejects.toThrow('wechatSendTyping returned 42001: typing ticket expired')
  })
})
