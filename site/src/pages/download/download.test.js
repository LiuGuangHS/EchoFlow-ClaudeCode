import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, test } from 'node:test'

const pageSource = await readFile(new URL('./DownloadPage.tsx', import.meta.url), 'utf8')
const styleSource = await readFile(new URL('./download.css', import.meta.url), 'utf8')

describe('download page theme contract', () => {
  test('does not pass the React click event as the candidate list', () => {
    assert.match(pageSource, /onClick=\{\(\) => handleDownload\(\)\}/)
  })

  test('uses the shared documentation theme shell and theme stylesheet', () => {
    assert.match(pageSource, /import ['"]\.\.\/\.\.\/docs\/doc-wandor\.css['"]/)
    assert.match(pageSource, /className="docs-site dl-site"/)
    assert.match(pageSource, /className="u-skip"/)
    assert.doesNotMatch(styleSource, /\.(site-header|site-nav|brand|header-download)\b/)
  })

  test('passes the selected platform to the shared picker and localized header link', () => {
    assert.match(pageSource, /<PlatformSelector\s+value=\{selection\.platform\}/)
    assert.match(pageSource, /localeHref = downloadPagePath\(en \? 'zh' : 'en', selection\.platform\)/)
    assert.match(pageSource, /<SiteHeader\s+locale=\{locale\} localeHref=\{localeHref\} downloadPage/)
  })

  test('keeps loading, disabled and fallback actions on shared controls', () => {
    assert.match(pageSource, /<Button\s[\s\S]*?disabled=\{busy \|\| !hasTarget\}\s+aria-busy=\{loading \|\| busy\}/)
    assert.match(pageSource, /<ButtonLink\s+href=\{GITHUB_RELEASES_URL\}/)
  })

  test('places the download picker beside the introduction on desktop and stacks it first on narrow screens', () => {
    assert.match(styleSource, /grid-template-columns: minmax\(0, 0\.9fr\) minmax\(0, 1\.1fr\)/)
    assert.match(styleSource, /\.dl-page__head\s*\{[^}]*grid-column: 1;[^}]*grid-row: 1;/s)
    assert.match(styleSource, /\.dl-picker,\s*\.dl-empty\s*\{[^}]*grid-column: 2;[^}]*grid-row: 1 \/ span 2;/s)
    assert.match(styleSource, /@media \(max-width: 900px\)[\s\S]*?\.dl-picker,\s*\.dl-empty\s*\{\s*grid-column: 1;\s*grid-row: 2;/)
    assert.match(styleSource, /\.dl-content__intro\s*\{[^}]*grid-row: 3;/s)
    assert.match(pageSource, /!en && manifest\?\.summary/)
    assert.match(pageSource, /className="dl-release-summary"/)
  })

  test('tightens the first-screen spacing while retaining shared breakpoints and theme tokens', () => {
    assert.match(styleSource, /padding: clamp\(44px, 5vw, 72px\).*56px;/)
    assert.match(styleSource, /@media \(max-width: 1180px\)/)
    assert.match(styleSource, /@media \(max-width: 900px\)/)
    assert.match(styleSource, /@media \(max-width: 620px\)/)
    assert.match(styleSource, /var\(--brand\)/)
    assert.match(styleSource, /var\(--surface\)/)
    assert.match(styleSource, /var\(--ink\)/)
  })
})
