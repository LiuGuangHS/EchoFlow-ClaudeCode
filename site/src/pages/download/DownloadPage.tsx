import { useEffect, useState } from 'react'
import { Download, ExternalLink } from 'lucide-react'

import SiteHeader from '../../components/SiteHeader'
import { Brand } from '../../components/navigation/Brand'
import { PlatformSelector, type Platform } from '../../components/download/PlatformSelector'
import { Button, ButtonLink } from '../../components/ui/Button'
import { setPageMeta } from '../../lib/meta'
import { toSiteHref } from '../../content/docs'
import {
  GITHUB_RELEASES_URL,
  PLATFORM_ARCHES,
  buildDownloadCandidates,
  downloadPagePath,
  loadDownloadManifest,
  resolveDownloadTarget,
  resolveExtraDownloads,
  resolveInitialSelection,
  selectionForPlatform,
  startDirectDownload,
} from '../../lib/releaseDownload'
import '../../docs/doc-wandor.css'
import './download.css'

type Locale = 'zh' | 'en'
type Arch = (typeof PLATFORM_ARCHES)[Platform][number]
type Manifest = {
  version: string
  tag: string
  assets: Record<string, string>
  extras?: Record<string, string>
  summary?: string
}

const ARCH_LABEL: Record<Arch, string> = {
  arm64: 'ARM64',
  x64: 'x64',
  x86_64: 'x86_64',
}

const copy = {
  zh: {
    title: '下载 EchoFlow',
    platform: '操作系统',
    arch: '处理器架构',
    download: '下载安装包',
    loading: '正在加载安装包…',
    downloading: '正在准备下载…',
    version: '最新版本',
    releaseNotes: '本次更新',
    otherFormats: '其他格式',
    unavailable: '暂时无法加载安装包列表。',
    missing: '该版本暂无对应安装包。',
    releases: '前往 GitHub Releases',
    sources: '优先使用加速线路，连接失败时自动切换到 GitHub。',
    updating: '已安装？在应用内打开「设置 → 关于 → 检查更新」。',
    macHint: 'Apple 芯片选 ARM64，Intel 芯片选 x64。',
  },
  en: {
    title: 'Download EchoFlow',
    platform: 'Operating system',
    arch: 'Architecture',
    download: 'Download installer',
    loading: 'Loading installers…',
    downloading: 'Preparing download…',
    version: 'Latest version',
    releaseNotes: 'Release notes',
    otherFormats: 'Other formats',
    unavailable: 'Couldn’t load the installer list.',
    missing: 'This release has no installer for your selection.',
    releases: 'Open GitHub Releases',
    sources: 'If the mirrors are unavailable, EchoFlow downloads from GitHub.',
    updating: 'Already installed? Use Settings → About → Check for updates in the app.',
    macHint: 'Choose ARM64 for Apple silicon or x64 for Intel.',
  },
} as const

export default function DownloadPage({ locale = 'en' }: { locale?: Locale }) {
  const en = locale === 'en'
  const c = copy[locale]
  const [manifest, setManifest] = useState<Manifest | null>()
  const [selection, setSelection] = useState<{ platform: Platform; arch: Arch }>(resolveInitialSelection)
  const [busy, setBusy] = useState(false)
  const localeHref = downloadPagePath(en ? 'zh' : 'en', selection.platform)

  useEffect(() => {
    setPageMeta({
      alternate: en ? '/download' : '/en/download',
      canonical: en ? '/en/download' : '/download',
      description: en
        ? 'Download EchoFlow for macOS, Windows and Linux.'
        : '下载 EchoFlow 的 macOS、Windows 与 Linux 安装包。',
      lang: en ? 'en' : 'zh-CN',
      title: en ? 'Download · EchoFlow' : '下载 · EchoFlow',
    })
  }, [en])

  useEffect(() => {
    let cancelled = false
    loadDownloadManifest({ baseUrl: import.meta.env.BASE_URL })
      .then((result) => {
        if (!cancelled) setManifest(result)
      })
      .catch(() => { if (!cancelled) setManifest(null) })
    return () => { cancelled = true }
  }, [])

  const candidates = manifest ? buildDownloadCandidates(manifest, selection.platform, selection.arch) : []
  const target = manifest ? resolveDownloadTarget(manifest, selection.platform, selection.arch) : null
  const extras = manifest ? resolveExtraDownloads(manifest) : []
  const loading = manifest === undefined
  const hasTarget = target !== null

  function selectPlatform(platform: Platform) {
    if (platform !== selection.platform) setSelection(selectionForPlatform(platform))
  }

  async function handleDownload(candidatesToTry = candidates, fallbackUrl = target?.fallbackUrl) {
    if (busy) return
    setBusy(true)
    try {
      await startDirectDownload(candidatesToTry, { fallbackUrl })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="docs-site dl-site">
      <a className="u-skip" href="#download-main">{en ? 'Skip to content' : '跳到正文'}</a>
      <SiteHeader locale={locale} localeHref={localeHref} downloadPage />
      <main className="dl-page" id="download-main" tabIndex={-1}>
        <div className="dl-page__inner">
          <header className="dl-page__head">
            <h1>{c.title}</h1>
            {manifest?.version && (
              <a className="dl-version" href={GITHUB_RELEASES_URL} target="_blank" rel="noreferrer">
                {c.version} v{manifest.version}
                <ExternalLink size={15} aria-hidden="true" />
              </a>
            )}
          </header>

          {manifest === null ? (
            <div className="dl-empty">
              <p role="status">{c.unavailable}</p>
              <ButtonLink href={GITHUB_RELEASES_URL} target="_blank" rel="noreferrer">
                {c.releases}
                <ExternalLink size={16} aria-hidden="true" />
              </ButtonLink>
            </div>
          ) : (
            <section className="dl-picker" aria-label={c.download}>
              <div className="dl-field">
                <span className="dl-field__label">{c.platform}</span>
                <PlatformSelector value={selection.platform} onChange={selectPlatform} label={c.platform} />
              </div>

              <div className="dl-field">
                <span className="dl-field__label">{c.arch}</span>
                <div className="dl-arches" role="group" aria-label={c.arch}>
                  {PLATFORM_ARCHES[selection.platform].map((arch) => (
                    <button
                      key={arch}
                      type="button"
                      aria-pressed={selection.arch === arch}
                      onClick={() => setSelection({ platform: selection.platform, arch })}
                    >
                      {ARCH_LABEL[arch]}
                    </button>
                  ))}
                </div>
                {selection.platform === 'mac' && <p className="dl-field__hint">{c.macHint}</p>}
              </div>

              <div className="dl-field">
                <Button
                  type="button"
                  onClick={() => handleDownload()}
                  disabled={busy || !hasTarget}
                  aria-busy={loading || busy}
                >
                  <Download size={18} aria-hidden="true" />
                  {loading ? c.loading : busy ? c.downloading : c.download}
                </Button>
                {!loading && !hasTarget && (
                  <p className="dl-field__hint" role="status">
                    {c.missing}{' '}
                    <a href={GITHUB_RELEASES_URL} target="_blank" rel="noreferrer">{c.releases}</a>
                  </p>
                )}
              </div>

              {extras.length > 0 && (
                <details className="dl-extras">
                  <summary>{c.otherFormats}</summary>
                  <ul>
                    {extras.map((extra) => (
                      <li key={extra.key}>
                        <a
                          href={extra.url}
                          aria-disabled={busy}
                          onClick={(event) => {
                            event.preventDefault()
                            void handleDownload(extra.candidates, extra.fallbackUrl)
                          }}
                        >
                          {extra.fileName}
                        </a>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}

          <div className="dl-content__intro">
            {manifest && <p>{c.sources}</p>}
            <p>{c.updating}</p>
            {!en && manifest?.summary && (
              <p className="dl-release-summary"><strong>{c.releaseNotes}</strong>{manifest.summary}</p>
            )}
          </div>
        </div>
      </main>
      <footer className="dl-footer">
        <Brand href={toSiteHref(en ? '/en' : '/')} />
        <a href={toSiteHref(en ? '/en/start' : '/start')}>{en ? 'Documentation' : '使用文档'}</a>
      </footer>
    </div>
  )
}
