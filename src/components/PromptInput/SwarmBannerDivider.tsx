import React from 'react'
import { Text } from '../../ink.js'
import { stringWidth } from '../../ink/stringWidth.js'
import type { Theme } from '../../utils/theme.js'
import { Divider } from '../design-system/Divider.js'

type Props = {
  text: string
  bgColor: keyof Theme
}

export function SwarmBannerDivider({ text, bgColor }: Props) {
  if (!text) return <Divider color={bgColor} />

  // Reserve two spaces around the label and two trailing line cells.
  return (
    <Text color={bgColor}>
      <Divider color={bgColor} padding={stringWidth(text) + 4} />
      <Text backgroundColor={bgColor} color="inverseText"> {text} </Text>
      {'──'}
    </Text>
  )
}
