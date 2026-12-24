import { test } from 'bun:test'
import { phoneScreen } from '../test/phoneScreen'

test('a new draft or session cannot reuse a suggestion from an earlier request', () => {
  phoneScreen(`
    const { DraftTools } = require('./src/ui/compose/DraftTools')
    const requests = []
    const client = { post: (_, body, {signal}) => new Promise(resolve => requests.push({resolve, signal})) }
    const props = { tool: { kind: 'optimize', client, draft: 'first' }, sessionId: 'first' }
    const page = screen(DraftTools)
    page.render(props)
    await tick()
    requests[0].resolve({ text: 'previous result' })
    await tick()
    assert.ok(find(page.render(props), 'Button', '替换输入框中的草稿'))
    props.tool = { ...props.tool, draft: 'next' }
    assert.equal(find(page.render(props), 'Button', '替换输入框中的草稿'), undefined)
    await tick()
    requests[1].resolve({ text: 'other result' })
    await tick()
    props.sessionId = 'next'
    assert.equal(find(page.render(props), 'Button', '替换输入框中的草稿'), undefined)
    page.dispose()
  `)
})

test('draft optimization uses the computer character and time limits and explains authentication and busy results', () => {
  phoneScreen(`
    const { DraftTools } = require('./src/ui/compose/DraftTools')
    const { ApiError } = require('./src/core/client')
    for (const [status, code, hint] of [
      [400, 'BAD_REQUEST', '草稿'], [401, 'PROMPT_OPTIMIZE_AUTH', '模型服务'],
      [401, 'UNAUTHORIZED', '配对'], [409, 'CONFLICT', '稍后'],
      [404, 'NOT_FOUND', '更新电脑端'], [504, 'PROMPT_OPTIMIZE_TIMEOUT', '超时'],
    ]) {
      let options
      const client = { async post(_, __, request) {
        options = request
        throw new ApiError('raw error', status, code)
      } }
      const page = screen(DraftTools)
      const props = { tool: { kind: 'optimize', client, scope: 'host', draft: '字'.repeat(25000) } }
      page.render(props)
      await tick()
      assert.ok(options?.timeoutMs >= 120000)
      assert.ok(find(page.render(props), 'Callout').props.children.includes(hint))
      page.dispose()
    }
  `)
})

test('draft tools send only text, preview before replacement, abort on close and scope sessions to the current host', () => {
  phoneScreen(`
    const { DraftTools } = require('./src/ui/compose/DraftTools')
    const requests = [], applied = [], selected = []
    const client = {
      host: { id: 'a' },
      post: (path, body, { signal }) => new Promise(resolve => requests.push({ path, body, signal, resolve })),
      async get(path) {
        assert.equal(path, '/api/sessions?limit=100')
        return { sessions: [{ id: 'a#1' }, { id: 'next', title: 'Other' }, { id: 'next' }] }
      },
    }
    const props = { tool: { kind: 'optimize', client, scope: 'here', draft: 'draft' }, sessionId: 'a#1',
      onApply: text => applied.push(text), onSelect: ref => selected.push(ref), onClose() {} }
    const replay = screen(DraftTools)
    replay.render(props)
    replay.dispose()
    const page = screen(DraftTools)
    page.render(props)
    await tick()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].path, '/api/sessions/a%231/optimize-draft')
    assert.deepEqual(requests[0].body, { text: 'draft' })
    requests[0].resolve({ text: 'improved' })
    await tick()
    assert.deepEqual(applied, [])
    find(page.render(props), 'Button', '替换输入框中的草稿').props.onPress()
    assert.deepEqual(applied, ['improved'])
    page.dispose()
    const fresh = screen(DraftTools)
    fresh.render({ ...props, sessionId: undefined, workDir: '/private' })
    await tick()
    assert.equal(requests[1].path, '/api/sessions/optimize-draft')
    assert.deepEqual(requests[1].body, { text: 'draft' })
    fresh.dispose()
    assert.ok(requests[1].signal.aborted)
    requests[1].resolve({ text: 'late' })
    const picked = screen(DraftTools)
    const target = { providerId: 'selected', modelId: 'large', effortLevel: 'high' }
    picked.render({ ...props, sessionId: undefined, tool: { ...props.tool, target } })
    await tick()
    assert.deepEqual(requests[2].body, { text: 'draft', providerId: 'selected', modelId: 'large' })
    picked.dispose()
    const bound = screen(DraftTools)
    bound.render({ ...props, tool: { ...props.tool, target } })
    await tick()
    assert.deepEqual(requests[3].body, { text: 'draft' })
    bound.dispose()
    const sessions = screen(DraftTools)
    const input = { ...props, tool: { ...props.tool, kind: 'sessions' } }
    sessions.render(input)
    await tick()
    const card = find(sessions.render(input), 'Card')
    assert.equal(card.props.children.length, 1)
    find(card, 'Pressable').props.onPress()
    assert.equal(selected[0].id, 'next')
    assert.equal(selected[0].hostId, 'a')
    assert.deepEqual(applied, ['improved'])
    sessions.dispose()
  `)
})
