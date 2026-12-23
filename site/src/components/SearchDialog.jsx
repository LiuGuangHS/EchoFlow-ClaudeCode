import { useEffect, useMemo, useRef, useState } from 'react'
import { Autocomplete } from '@base-ui/react/autocomplete'
import { ArrowRight, ArrowUpDown, CircleAlert, CircleX, CornerDownLeft, Search } from 'lucide-react'
import { findDoc, getSections, toSiteHref } from '../content/docs'
import { highlightParts, queryTerms, searchEntries, shouldOpenSearchResult } from './searchResults'
import { IconButton } from './ui/Button'
import { Modal } from './ui/Modal'
import './search-dialog.css'

const copy = {
  zh: {
    close: '关闭搜索',
    clear: '清空搜索',
    loading: '正在加载搜索索引…',
    failed: '搜索索引加载失败，请刷新页面后重试。',
    popular: '热门文档',
    count: (total, shown) => total > shown ? `显示前 ${shown} 篇 · 共 ${total} 篇` : `${total} 篇文档`,
    empty: '没有匹配的文档，试试更短的关键词。',
    label: '搜索文档',
    placeholder: '搜索标题、摘要或正文',
    results: '搜索结果',
    move: '选择',
    open: '打开'
  },
  en: {
    close: 'Close search',
    clear: 'Clear search',
    loading: 'Loading search index…',
    failed: 'Couldn’t load the search index. Refresh the page and try again.',
    popular: 'Popular docs',
    count: (total, shown) => {
      if (total > shown) return `Top ${shown} of ${total} results`
      return total === 1 ? '1 result' : `${total} results`
    },
    empty: 'No matching docs. Try a shorter search.',
    label: 'Search docs',
    placeholder: 'Title, summary or text',
    results: 'Search results',
    move: 'Move',
    open: 'Open'
  }
}

// Base UI also selects on Space in an empty input and Enter on the list itself.
function guardResultActivation(event) {
  if (event.key !== 'Enter' && event.key !== ' ') return
  if (!shouldOpenSearchResult(event.key, event.target, event.nativeEvent.isComposing)) {
    event.preventBaseUIHandler()
  }
}

function Highlight({ text, terms }) {
  return highlightParts(text, terms).map((part, index) => part.match
    ? <mark key={index}>{part.text}</mark>
    : part.text)
}

export default function SearchDialog({ locale = 'zh', onClose }) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const inputRef = useRef(null)
  const c = copy[locale] || copy.zh

  const sectionLabels = useMemo(() => {
    const map = new Map()
    for (const section of getSections()) map.set(section.id, section[locale] || section.id)
    return map
  }, [locale])

  useEffect(() => {
    let cancelled = false
    import('../generated/search-index').then((module) => {
      if (!cancelled) setIndex(module.default)
    }).catch(() => {
      if (!cancelled) setLoadFailed(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const terms = useMemo(() => queryTerms(query), [query])
  const searching = terms.length > 0
  const matches = useMemo(() => searchEntries(index, locale, terms), [index, locale, terms])
  const suggestions = useMemo(() => {
    const routes = ['/start/install', '/start/first-session', '/desktop', '/desktop/computer-use']
    const prefix = locale === 'en' ? '/en' : ''
    return routes.map((route) => findDoc(prefix + route))
      .filter(Boolean)
      .map((doc) => ({ path: doc.path, title: doc.title, section: doc.section, excerpt: doc.description || '' }))
  }, [locale])
  const results = searching ? matches.results : suggestions

  function open(path) {
    window.history.pushState({}, '', toSiteHref(path))
    window.dispatchEvent(new PopStateEvent('popstate'))
    onClose()
  }

  return (
    <Modal title={c.label} closeLabel={c.close} onClose={onClose} initialFocus={inputRef} className="search-dialog">
      <Autocomplete.Root
        inline
        open
        autoHighlight="always"
        keepHighlight
        items={results}
        filter={null}
        itemToStringValue={(result) => result.title}
        value={query}
        onValueChange={setQuery}
      >
        <Autocomplete.InputGroup className="search-dialog__field">
          <Search aria-hidden="true" size={19} />
          <Autocomplete.Input
            aria-label={c.label}
            enterKeyHint="go"
            inputMode="search"
            onKeyDown={guardResultActivation}
            placeholder={c.placeholder}
            ref={inputRef}
          />
          <Autocomplete.Clear render={<IconButton aria-label={c.clear} />} tabIndex={0}>
            <CircleX aria-hidden="true" size={18} />
          </Autocomplete.Clear>
        </Autocomplete.InputGroup>

        <div className="search-dialog__info">
          <Autocomplete.Status>
            {loadFailed && (
              <span className="search-dialog__error"><CircleAlert aria-hidden="true" size={16} />{c.failed}</span>
            )}
            {!searching && c.popular}
            {searching && !index && !loadFailed && c.loading}
            {searching && index && (matches.total ? c.count(matches.total, results.length) : c.empty)}
          </Autocomplete.Status>
          {results.length > 0 && !loadFailed && (
            <span aria-hidden="true" className="search-dialog__keys">
              <ArrowUpDown size={14} />{c.move}
              <CornerDownLeft size={14} />{c.open}
            </span>
          )}
        </div>

        <Autocomplete.List
          aria-label={searching ? c.results : c.popular}
          className="search-dialog__list"
          onKeyDown={guardResultActivation}
        >
          {(result, position) => (
            <Autocomplete.Item
              className="search-result"
              index={position}
              key={result.path}
              onClick={() => open(result.path)}
              value={result}
            >
              <span className="search-result__heading">
                <span className="search-result__title"><Highlight text={result.title} terms={terms} /></span>
                <span className="search-result__section">{sectionLabels.get(result.section) || result.section}</span>
              </span>
              {result.excerpt && (
                <span className="search-result__excerpt"><Highlight text={result.excerpt} terms={terms} /></span>
              )}
              <ArrowRight aria-hidden="true" className="search-result__arrow" size={18} />
            </Autocomplete.Item>
          )}
        </Autocomplete.List>
      </Autocomplete.Root>
    </Modal>
  )
}
