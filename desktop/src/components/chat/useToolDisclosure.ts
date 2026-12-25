import { useState } from 'react'
import { getDisclosure, setDisclosure } from '@/lib/disclosureMemory'

export function useToolDisclosure(key?: string, defaultExpanded = false) {
  const remembered = key ? getDisclosure(key) : undefined
  // Start from the restored value so the first toggle after remount also
  // changes React state, even when it returns to the default.
  const [local, setLocal] = useState({ key, expanded: remembered ?? defaultExpanded })
  const expanded = remembered ?? (local.key === key ? local.expanded : defaultExpanded)

  function toggleExpanded() {
    const next = !expanded
    if (key) setDisclosure(key, next)
    setLocal({ key, expanded: next })
  }

  return { expanded, toggleExpanded }
}
