import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const read = (relative) => readFile(new URL(relative, import.meta.url))

test('public brand icon and social metadata use the official desktop identity', async () => {
  assert.equal(
    (await read('../../../docs/images/app-icon.png')).equals(await read('../../../desktop/public/app-icon.png')),
    true,
    'Refresh the docs compatibility icon from desktop/public/app-icon.png'
  )
  assert.equal(
    String(await read('../../../docs/images/app-icon.svg')),
    String(await read('../../../brand/echoflow-logo.svg')),
    'Regenerate docs/images/app-icon.svg from brand/echoflow-logo.svg'
  )
  const shell = String(await read('../../index.html'))
  assert.match(shell, /rel="icon" href="\/images\/app-icon\.svg"/)
  assert.match(shell, /property="og:image" content="https:\/\/agentmates\.echoflow\.cn\/images\/app-icon\.png"/)
  assert.match(shell, /name="twitter:card" content="summary"/)
})
