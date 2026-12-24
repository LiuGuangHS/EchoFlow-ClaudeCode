import {
  mixThemeColors, parseTheme, themeGround, themePalettes, ThemeValidationError,
  type ThemeBase, type ThemeManifest, type ThemeTokens,
} from '@/api/themes'

const targets: Array<[RegExp, keyof typeof themePalettes.white]> = [
  [/sidebar|侧栏|側欄|侧边|側邊|サイドバー|사이드바/i, '--cc-s0'],
  [/secondary|次要|辅助|輔助|副文|補助|보조/i, '--cc-t2'],
  [/text|foreground|文字|正文|前景|テキスト|글자|텍스트/i, '--cc-t1'],
  [/background|背景|底色|배경/i, '--cc-bg'],
  [/accent|brand|强调|強調|主题色|主題色|主色|アクセント|강조|포인트/i, '--cc-ac'],
]

const colors: Array<[RegExp, string, string]> = [
  [/\bblue\b|蓝|藍|青|파랑|파란|청색/i, '#2456a4', '#e8f2ff'],
  [/\bgreen\b|绿|綠|緑|초록|녹색/i, '#256546', '#e5f3e9'],
  [/\bred\b|红|紅|赤|빨강|빨간|적색/i, '#a33138', '#ffebeb'],
  [/\bpurple\b|紫|보라/i, '#6e3b94', '#f3eaff'],
  [/\bpink\b|粉|ピンク|분홍/i, '#a23566', '#ffeefa'],
  [/\borange\b|橙|オレンジ|주황/i, '#a04a12', '#fff0e1'],
  [/\bgray\b|\bgrey\b|灰|グレー|회색/i, '#4b535e', '#eeeeee'],
  [/\bblack\b|黑|黒|검정|검은/i, '#000000', '#000000'],
  [/\bwhite\b|白|흰색|하얀/i, '#ffffff', '#ffffff'],
]

// Switching ground also switches the reading ramp. Undo restores the full
// previous draft; a same-ground change keeps explicit overrides.
export function tokensForBase(theme: ThemeManifest, base: ThemeBase): ThemeTokens {
  return themeGround(base) === theme.baseGround ? { ...theme.tokens } : {}
}

const darkMode = /dark (mode|theme)|深色(主题|主題|模式)|暗黑模式|ダークモード|다크\s*모드/i
const lightMode = /light (mode|theme)|浅色(主题|模式)|淺色(主題|模式)|ライトモード|라이트\s*모드/i

// Local interpretation keeps uncommitted theme text and pictures in this window.
export function themeFromPrompt(theme: ThemeManifest, prompt: string) {
  const base = darkMode.test(prompt) ? 'dark' : lightMode.test(prompt) ? 'white' : theme.base
  const tokens = tokensForBase(theme, base)
  let changed = base !== theme.base
  for (const clause of prompt.split(/[,，、。;\n；]|\band\b/i)) {
    if (!clause.trim() || darkMode.test(clause) || lightMode.test(clause)) continue
    const key = targets.find(([pattern]) => pattern.test(clause))?.[1] ?? '--cc-ac'
    const surface = key === '--cc-bg' || key === '--cc-s0'
    const hex = clause.match(/#[\da-f]{6}(?![\da-f])/i)?.[0]
    const color = colors.find(([pattern]) => pattern.test(clause))
    const useLight = surface === (themeGround(base) === 'light')
    let value = hex ?? color?.[useLight ? 2 : 1]
    if (!value) {
      const current = tokens[key] ?? themePalettes[base][key]
      if (/darker|darken|暗一|深一|更暗|更深|暗く|어둡/i.test(clause)) value = mixThemeColors(current, '#000000', 0.08)
      if (/lighter|brighten|亮一|浅一|淺一|更亮|更浅|更淺|明るく|밝게/i.test(clause)) value = mixThemeColors(current, '#ffffff', 0.08)
    }
    if (!value) throw new ThemeValidationError()
    tokens[key] = value
    changed = true
  }
  if (!changed) throw new ThemeValidationError()
  const edited = parseTheme({ ...theme, visuals: undefined, base, baseGround: themeGround(base), tokens })
  return { ...edited, visuals: theme.visuals }
}
