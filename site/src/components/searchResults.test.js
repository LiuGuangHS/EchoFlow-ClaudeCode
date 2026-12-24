import assert from 'node:assert/strict'
import { test } from 'node:test'
import searchIndex from '../generated/search-index.js'
import { highlightParts, queryTerms, searchEntries, shouldOpenSearchResult } from './searchResults.js'

const index = [
  { l: 'en', p: '/en/body', t: 'Overview', x: 'Configure desktop agents and models.' },
  { l: 'en', p: '/en/title', t: 'Desktop agents', d: 'Configure a model.' },
  { l: 'zh', p: '/zh', t: 'Desktop agents' },
  { l: 'en', p: '/en/partial', t: 'Desktop' }
]

test('search keeps locale, requires every term and ranks title matches above body', () => {
  const result = searchEntries(index, 'en', queryTerms('  Desktop agents desktop  '), 1)
  assert.equal(result.total, 2)
  assert.equal(result.results.length, 1)
  assert.equal(result.results[0].path, '/en/title')
  assert.deepEqual(searchEntries(index, 'en', []), { results: [], total: 0 })
})

test('body-only matches expose the matched context without an unnecessary trailing ellipsis', () => {
  const result = searchEntries(index, 'en', ['models'])
  assert.equal(result.results[0].excerpt, 'Configure desktop agents and models.')
})

test('highlights literal punctuation, preserves case and merges overlapping terms', () => {
  assert.deepEqual(highlightParts('Use C++ and desktop agents.', ['c++', 'desktop', 'desktop agents']), [
    { text: 'Use ', match: false },
    { text: 'C++', match: true },
    { text: ' and ', match: false },
    { text: 'desktop agents', match: true },
    { text: '.', match: false }
  ])
  assert.equal(highlightParts('<script>安全</script>', ['安全']).map((part) => part.text).join(''), '<script>安全</script>')
})

test('Enter opens selected results only from the combobox or an option, never close or clear controls', () => {
  const target = (role) => ({ getAttribute: () => role })
  assert.equal(shouldOpenSearchResult('Enter', target('combobox')), true)
  assert.equal(shouldOpenSearchResult('Enter', target('option')), true)
  assert.equal(shouldOpenSearchResult('Enter', target('listbox')), false)
  assert.equal(shouldOpenSearchResult('Enter', target('button')), false)
  assert.equal(shouldOpenSearchResult('Enter', target(null)), false)
  assert.equal(shouldOpenSearchResult('Escape', target('combobox')), false)
})

test('typing a space or confirming an IME composition keeps the search open', () => {
  const input = { getAttribute: () => 'combobox' }
  assert.equal(shouldOpenSearchResult(' ', input), false)
  assert.equal(shouldOpenSearchResult('Enter', input, true), false)
})

test('Chinese tutorial aliases rank the intended guide first', () => {
  const queries = [
    ['账号', '/start/account'],
    ['帐号', '/start/account'],
    ['登录失败', '/start/troubleshooting'],
    ['授权失败', '/start/troubleshooting'],
    ['401', '/start/troubleshooting'],
    ['403', '/start/troubleshooting'],
    ['API Key invalid', '/start/troubleshooting'],
    ['模型配置', '/start/models'],
    ['服务商', '/start/models'],
    ['API Key', '/start/models'],
    ['手机连接', '/mobile'],
    ['扫码', '/mobile'],
    ['H5', '/desktop/remote'],
    ['技能', '/desktop/skills'],
    ['记忆', '/internals/memory']
  ]
  for (const [query, path] of queries) {
    const result = searchEntries(searchIndex, 'zh', queryTerms(query), 5)
    assert.ok(result.total > 0, query)
    assert.equal(result.results[0].path, path, query)
  }
})

test('English tutorial aliases mirror the Chinese ranking', () => {
  const queries = [
    ['account', '/en/start/account'],
    ['login failed', '/en/start/troubleshooting'],
    ['authorization failed', '/en/start/troubleshooting'],
    ['401', '/en/start/troubleshooting'],
    ['403', '/en/start/troubleshooting'],
    ['API Key invalid', '/en/start/troubleshooting'],
    ['model settings', '/en/start/models'],
    ['provider', '/en/start/models'],
    ['API Key', '/en/start/models'],
    ['phone connection', '/en/mobile'],
    ['scan QR', '/en/mobile'],
    ['H5', '/en/desktop/remote'],
    ['skills', '/en/desktop/skills'],
    ['memory', '/en/internals/memory']
  ]
  for (const [query, path] of queries) {
    const result = searchEntries(searchIndex, 'en', queryTerms(query), 5)
    assert.ok(result.total > 0, query)
    assert.equal(result.results[0].path, path, query)
  }
})

test('authentication failure queries surface both account and troubleshooting guides', () => {
  for (const query of ['登录失败', '授权失败', '401', '403']) {
    const paths = searchEntries(searchIndex, 'zh', queryTerms(query)).results.map((result) => result.path)
    assert.ok(paths.includes('/start/account'), query)
    assert.ok(paths.includes('/start/troubleshooting'), query)
  }
  for (const query of ['login failed', 'authorization failed', '401', '403']) {
    const paths = searchEntries(searchIndex, 'en', queryTerms(query)).results.map((result) => result.path)
    assert.ok(paths.includes('/en/start/account'), query)
    assert.ok(paths.includes('/en/start/troubleshooting'), query)
  }
})

test('alias searches keep multi-word requirements, limit, total and excerpt', () => {
  assert.equal(searchEntries(searchIndex, 'zh', queryTerms('模型配置 服务商')).results[0].path, '/start/models')
  assert.equal(searchEntries(searchIndex, 'zh', queryTerms('手机连接 扫码')).results[0].path, '/mobile')
  assert.equal(searchEntries(searchIndex, 'en', queryTerms('model settings provider')).results[0].path, '/en/start/models')
  assert.deepEqual(searchEntries(searchIndex, 'zh', queryTerms('登录失败 区块链')), { results: [], total: 0 })

  const all = searchEntries(searchIndex, 'zh', queryTerms('登录失败'))
  const limited = searchEntries(searchIndex, 'zh', queryTerms('登录失败'), 1)
  assert.ok(all.total >= 2)
  assert.equal(limited.total, all.total)
  assert.equal(limited.results.length, 1)
  assert.equal(limited.results[0].path, '/start/troubleshooting')
  assert.ok(limited.results[0].excerpt.length > 0)
})

test('literal title matches still outrank alias matches', () => {
  assert.equal(searchEntries(searchIndex, 'zh', queryTerms('H5')).results[0].path, '/desktop/remote')
  assert.equal(searchEntries(searchIndex, 'en', queryTerms('H5')).results[0].path, '/en/desktop/remote')
  assert.equal(searchEntries(searchIndex, 'zh', queryTerms('技能')).results[0].path, '/desktop/skills')
  assert.equal(searchEntries(searchIndex, 'en', queryTerms('memory')).results[0].path, '/en/internals/memory')
})

test('aliases stay inside the requested locale and unrelated words do not match', () => {
  assert.ok(searchEntries(searchIndex, 'zh', queryTerms('账号')).results.every((result) => !result.path.startsWith('/en')))
  assert.ok(searchEntries(searchIndex, 'en', queryTerms('account')).results.every((result) => result.path.startsWith('/en')))
  assert.equal(searchEntries(searchIndex, 'en', queryTerms('帐号')).total, 0)
  assert.equal(searchEntries(searchIndex, 'zh', queryTerms('authorization failed')).total, 0)
  for (const [locale, query] of [['zh', '区块链'], ['zh', '量子计算'], ['en', 'blockchain'], ['en', 'quantum computing']]) {
    assert.deepEqual(searchEntries(searchIndex, locale, queryTerms(query)), { results: [], total: 0 }, query)
  }
})

test('connection aliases rank the page that owns the topic', () => {
  assert.equal(searchEntries(searchIndex, 'zh', queryTerms('远程连接')).results[0].path, '/desktop/remote')
  assert.equal(searchEntries(searchIndex, 'en', queryTerms('remote')).results[0].path, '/en/desktop/remote')
  assert.equal(searchEntries(searchIndex, 'zh', queryTerms('手机连接')).results[0].path, '/mobile')
  assert.equal(searchEntries(searchIndex, 'en', queryTerms('phone connection')).results[0].path, '/en/mobile')
  assert.equal(searchEntries(searchIndex, 'zh', queryTerms('im 接力')).results[0].path, '/desktop/remote')
  assert.equal(searchEntries(searchIndex, 'en', queryTerms('im relay')).results[0].path, '/en/desktop/remote')
})

test('trimmed aliases stop injecting unrelated tutorial pages', () => {
  for (const query of ['limit', 'image']) {
    const paths = searchEntries(searchIndex, 'en', queryTerms(query), 20).results.map((result) => result.path)
    assert.ok(!paths.includes('/en/desktop/remote'), query)
    assert.ok(!paths.includes('/en/desktop/skills'), query)
    assert.ok(!paths.includes('/en/internals/memory'), query)
  }
  const browserPaths = searchEntries(searchIndex, 'en', queryTerms('browser'), 20).results.map((result) => result.path)
  assert.ok(browserPaths.includes('/en/desktop/remote'))
  assert.ok(!browserPaths.includes('/en/start/account'))
})
