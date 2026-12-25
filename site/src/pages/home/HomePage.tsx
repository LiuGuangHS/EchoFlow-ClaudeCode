import { useEffect, useState } from 'react'
import {
  ArrowUpRight, BookOpen, ChevronRight, Download, Layers, MessageCircleQuestion,
  MonitorSmartphone, MousePointer2, PanelsTopLeft, Pause, Play, Plus, Send, ShieldCheck,
  Store, UsersRound, Wifi, ZoomIn
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import SiteHeader from '@/components/SiteHeader'
import { GITHUB_URL, LocaleLink } from '@/components/navigation/HeaderActions'
import { Brand } from '@/components/navigation/Brand'
import { GitHubIcon } from '@/components/icons'
import { ButtonLink, IconButton } from '@/components/ui/Button'
import { PlatformSelector, type Platform } from '@/components/download/PlatformSelector'
import ImageViewer from '@/components/ImageViewer'
import { toSiteHref } from '@/content/docs'
import { setPageMeta } from '@/lib/meta'
import { currentDesktopPlatform } from '@/lib/platform'
import { DEFAULT_PLATFORM, downloadPagePath, normalizeDownloadPlatform, platformLabel } from '@/lib/releaseDownload'
import { landingContent, MOBILE_LINKS } from './landingContent'
import type { FeatureId, LandingLocale } from './landingContent'
import { ChoiceTabs, DesktopDownload, GuideLink } from './LandingControls'
import TaskDemo from './TaskDemo'
import AmbientScene from './AmbientScene'
import poster from './assets/wandor-poster.webp'
import landscape from './assets/quiet-landscape.webp'
import stillLife from './assets/quiet-moments.webp'
import heroDesktop from './assets/real/hero-desktop.webp'
import phoneHome from './assets/real/phone-home.webp'
import phoneApproval from './assets/real/phone-approval.webp'
import phoneReply from './assets/real/phone-reply.webp'
import teamsShot from './assets/real/agent-teams.webp'
import computerUseShot from './assets/real/computer-use.webp'
import modelsShot from './assets/real/models.webp'
import workbenchShot from './assets/real/workbench.webp'
import skillsShot from './assets/real/skills.webp'
import './home.css'

const VIDEO = 'https://pollen-batch-41236914.figma.site/_components/v2/f0ee2dae7671c170c34f12e31c4cb41418976c98/769c564298c132f7919405cd9f17c1b1231f341d.769c5642.mp4'
const featureIcons: Record<FeatureId, LucideIcon> = {
  teams: UsersRound,
  'computer-use': MousePointer2,
  models: Layers,
  workbench: PanelsTopLeft,
  skills: Store
}

// Both locales share the Chinese desktop and H5 captures with synthetic or recorded examples.
const featureImages: Record<FeatureId, string> = {
  teams: teamsShot,
  'computer-use': computerUseShot,
  models: modelsShot,
  workbench: workbenchShot,
  skills: skillsShot
}
const phoneScreens = [phoneHome, phoneApproval, phoneReply]
const DESKTOP_SHOT_SIZE = { width: 2000, height: 1250 }
const PHONE_SHOT_SIZE = { width: 2000, height: 4350 }
const abilityIcons = [ShieldCheck, MessageCircleQuestion, Send]

type LocaleProps = { locale: LandingLocale }
type EnlargedImage = { src: string; alt: string; opener: HTMLElement }
type GalleryProps = LocaleProps & {
  enlarge: (image: EnlargedImage) => void
}

type ScreenshotButtonProps = {
  src: string
  alt: string
  label: string
  phone?: boolean
  enlarge: GalleryProps['enlarge']
}

function ScreenshotButton({ src, alt, label, phone, enlarge }: ScreenshotButtonProps) {
  const size = phone ? PHONE_SHOT_SIZE : DESKTOP_SHOT_SIZE
  return (
    <button
      type="button"
      className={phone ? 'wander-shot wander-phone' : 'wander-shot'}
      aria-label={label}
      onClick={event => enlarge({ src, alt, opener: event.currentTarget })}
    >
      <img key={src} src={src} alt={alt} width={size.width} height={size.height} loading="lazy" />
      {!phone && <ZoomIn size={20} />}
    </button>
  )
}

function Hero({ locale, platform }: LocaleProps & { platform: Platform | null }) {
  const { hero } = landingContent[locale]
  const [paused, setPaused] = useState(false)
  const en = locale === 'en'
  const playbackLabel = paused ? (en ? 'Play scenery' : '播放风景') : (en ? 'Pause scenery' : '暂停风景')

  return (
    <section className="wander-hero" aria-labelledby="wander-title">
      <AmbientScene src={VIDEO} poster={poster} paused={paused} />
      <div className="wander-hero__body">
        <h1 id="wander-title">{hero.headline}<em>{hero.accent}</em></h1>
        <p className="wander-hero__description">
          {hero.description.map(sentence => <span key={sentence}>{sentence}</span>)}
        </p>
        <div className="wander-hero__actions">
          <DesktopDownload locale={locale} platform={platform} />
          <ButtonLink variant="soft" href={toSiteHref(en ? '/en/start' : '/start')}>
            <BookOpen size={18} />{en ? 'Docs' : '使用文档'}
          </ButtonLink>
        </div>
      </div>
      <TaskDemo locale={locale} platform={platform} />
      <IconButton
        className="wander-scenery"
        aria-label={playbackLabel}
        title={playbackLabel}
        aria-pressed={paused}
        onClick={() => setPaused(!paused)}
      >
        {paused ? <Play size={16} /> : <Pause size={16} />}
      </IconButton>
    </section>
  )
}

function Discover({ locale, enlarge }: GalleryProps) {
  const c = landingContent[locale]
  const en = locale === 'en'
  const [active, setActive] = useState(0)
  const feature = active === 0 ? null : c.features[active - 1]
  const item = feature ?? c.overview
  const options = [
    { label: c.overview.tab, icon: MonitorSmartphone },
    ...c.features.map(entry => ({ label: entry.tab, icon: featureIcons[entry.id] }))
  ]

  return (
    <section className="wander-section wander-discover" id="discover" aria-label={en ? 'Product features' : '产品功能'}>
      <ChoiceTabs
        id="feature"
        label={en ? 'Explore capabilities' : '探索产品能力'}
        options={options}
        selected={active}
        onSelect={setActive}
      />
      <div className="wander-showcase" role="tabpanel" id="feature-panel" aria-labelledby={`feature-${active}`}>
        <div className="wander-showcase__copy">
          <h2>{item.title}</h2>
          <p>{item.body}</p>
          <GuideLink href={item.route}>{en ? 'Read the guide' : '查看使用说明'}</GuideLink>
        </div>
        <figure>
          {feature ? (
            <ScreenshotButton
              src={featureImages[feature.id]}
              alt={feature.alt}
              label={en ? 'Enlarge this image' : '放大查看这张图'}
              enlarge={enlarge}
            />
          ) : (
            <div className="wander-overview">
              <ScreenshotButton
                src={heroDesktop}
                alt={c.hero.desktopAlt}
                label={en ? 'Enlarge the desktop view' : '放大查看桌面端'}
                enlarge={enlarge}
              />
              <ScreenshotButton
                phone
                src={phoneApproval}
                alt={c.hero.phoneAlt}
                label={en ? 'Enlarge the phone view' : '放大查看手机端'}
                enlarge={enlarge}
              />
            </div>
          )}
          <figcaption><p>{c.screenshotNote}</p></figcaption>
        </figure>
      </div>
    </section>
  )
}

function Mobile({ locale, enlarge }: GalleryProps) {
  const { mobile, downloads } = landingContent[locale]
  const en = locale === 'en'

  // Unverified channels point to the pairing guide. Keep that guide in the visitor's language.
  function channelHref(url: string) {
    const { pathname } = new URL(url)
    if (pathname === landingContent.zh.mobile.route || pathname === landingContent.en.mobile.route) {
      return toSiteHref(mobile.route)
    }
    return url
  }

  return (
    <section className="wander-mobile" id="mobile" aria-labelledby="mobile-title">
      <div className="wander-section">
        <div className="wander-mobile__copy">
          <h2 id="mobile-title">{en ? 'Step away from your desk.' : '离开电脑，手机接力。'}</h2>
          <p>{mobile.description}</p>
          <ul className="wander-mobile__abilities">
            {mobile.abilities.map((ability, index) => {
              const Symbol = abilityIcons[index]
              return (
                <li key={ability.title}>
                  <Symbol size={21} />
                  <div><strong>{ability.title}</strong><p>{ability.body}</p></div>
                </li>
              )
            })}
          </ul>
          <GuideLink href={mobile.route}>{mobile.docs}</GuideLink>
        </div>
        <div className="wander-mobile__screens">
          {mobile.screens.map((screen, index) => (
            <figure key={screen.caption}>
              <ScreenshotButton
                phone
                src={phoneScreens[index]}
                alt={screen.alt}
                label={en ? `Enlarge ${screen.caption}` : `放大查看${screen.caption}`}
                enlarge={enlarge}
              />
              <figcaption>{screen.caption}</figcaption>
            </figure>
          ))}
        </div>
        <div className="wander-mobile__access">
          <p><Wifi size={18} />{mobile.connection}</p>
          <div>
            <a href={channelHref(MOBILE_LINKS.android)} aria-label={downloads.androidLabel}>{downloads.android}<ArrowUpRight size={15} /></a>
            <a href={channelHref(MOBILE_LINKS.testFlight)} aria-label={downloads.iphoneLabel}>{downloads.iphone}<ArrowUpRight size={15} /></a>
          </div>
          <p>{downloads.requirement}</p>
        </div>
      </div>
    </section>
  )
}

function Journey({ locale }: LocaleProps) {
  const { workflowSteps } = landingContent[locale]
  const en = locale === 'en'
  return (
    <section className="wander-section wander-journey" id="how-it-works" aria-labelledby="journey-title">
      <div>
        <h2 id="journey-title">{en ? 'Your first task' : '开始第一个任务'}</h2>
        <GuideLink href={en ? '/en/cases' : '/cases'}>{en ? 'Explore real examples' : '浏览实战案例'}</GuideLink>
        <img className="wander-stilllife" src={stillLife} alt="" width={900} height={600} loading="lazy" />
      </div>
      <ol className="wander-steps">
        {workflowSteps.map((step, index) => (
          <li key={step.route}>
            <details name="workflow" open={index === 0}>
              <summary>{step.title}<ChevronRight size={20} /></summary>
              <p>{step.body}</p>
              <GuideLink href={step.route}>{en ? 'View instructions' : '查看步骤'}</GuideLink>
            </details>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Faq({ locale }: LocaleProps) {
  const en = locale === 'en'
  return (
    <section className="wander-section wander-faq" id="faqs" aria-labelledby="faqs-title">
      <div>
        <h2 id="faqs-title">{en ? 'Common questions' : '常见问题'}</h2>
        <GuideLink href={en ? '/en/start' : '/start'}>{en ? 'More in the docs' : '查看完整文档'}</GuideLink>
      </div>
      <div>
        {landingContent[locale].faqs.map(item => (
          <details name="faqs" key={item.question}>
            <summary>{item.question}<Plus size={20} /></summary>
            <p>{item.answer}</p>
          </details>
        ))}
      </div>
    </section>
  )
}

function Closing({ locale, platform, onPlatformChange }: LocaleProps & {
  platform: Platform
  onPlatformChange: (platform: Platform) => void
}) {
  const en = locale === 'en'
  const name = platformLabel(platform)
  const downloadHref = toSiteHref(downloadPagePath(locale, platform))
  return (
    <footer className="wander-closing" id="download">
      <img className="wander-landscape" src={landscape} alt="" loading="lazy" />
      <div className="wander-closing__content">
        <h2>{en ? 'Get EchoFlow AgentMates' : '下载 EchoFlow AgentMates'}</h2>
        <PlatformSelector
          value={platform}
          onChange={onPlatformChange}
          label={en ? 'Choose your operating system' : '选择你的操作系统'}
        />
        <ButtonLink href={downloadHref}>
          <Download size={18} />{en ? `Download for ${name}` : `下载 ${name} 版`}
        </ButtonLink>
        <p>
          {en ? 'Source available · See ' : '源码可查 · 使用条款见 '}
          <a href={`${GITHUB_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer">LICENSE</a>
        </p>
      </div>
      <div className="wander-footer">
        <Brand href="#top" />
        <nav aria-label={en ? 'Footer navigation' : '页脚导航'}>
          <a href={toSiteHref(en ? '/en/start' : '/start')}>{en ? 'Docs' : '文档'}</a>
          <a href="#how-it-works">{en ? 'Get started' : '快速上手'}</a>
          <a href="#mobile">{en ? 'Phone access' : '手机连接'}</a>
          <a href={toSiteHref(en ? '/en/start/privacy' : '/start/privacy')}>{en ? 'Privacy' : '隐私'}</a>
          <a href={GITHUB_URL} target="_blank" rel="noreferrer"><GitHubIcon />GitHub</a>
          <LocaleLink locale={locale} />
        </nav>
      </div>
    </footer>
  )
}

export default function HomePage({ locale = 'en' }: { locale?: LandingLocale }) {
  const [image, setImage] = useState<EnlargedImage | null>(null)
  const [platform, setPlatform] = useState<Platform | null>(() => normalizeDownloadPlatform(currentDesktopPlatform()))

  useEffect(() => {
    const en = locale === 'en'
    setPageMeta({
      alternate: en ? '/' : '/en',
      canonical: en ? '/en' : '/',
      description: landingContent[locale].hero.description.join(en ? ' ' : ''),
      lang: en ? 'en' : 'zh-CN',
      title: en ? 'EchoFlow AgentMates — One workspace, on your desktop and in your pocket' : 'EchoFlow AgentMates — 同一个工作台，在桌面，也在口袋'
    })
    const section = window.location.hash.slice(1)
    if (section) document.getElementById(section)?.scrollIntoView({ behavior: 'instant' })
  }, [locale])

  return (
    <div id="top" className="wander-page">
      <a className="u-skip" href="#main">{locale === 'en' ? 'Skip to content' : '跳到正文'}</a>
      <SiteHeader key={locale} locale={locale} homePage platform={platform} />
      <main id="main" tabIndex={-1}>
        <Hero locale={locale} platform={platform} />
        <Discover locale={locale} enlarge={setImage} />
        <Mobile locale={locale} enlarge={setImage} />
        <Journey locale={locale} />
        <Faq locale={locale} />
      </main>
      <Closing locale={locale} platform={platform ?? DEFAULT_PLATFORM} onPlatformChange={setPlatform} />
      {image && <ImageViewer image={image} locale={locale} onClose={() => setImage(null)} />}
    </div>
  )
}
