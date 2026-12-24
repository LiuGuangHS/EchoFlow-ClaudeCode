/**
 * Turn raw shell bytes into something a `<pre>` can show honestly.
 *
 * The desktop has no terminal emulator, so control sequences that a real
 * terminal would act on must be resolved or removed rather than printed:
 *   - CRLF is normalised, and a carriage return means "rewrite this line", so
 *     only the text after the last CR on a line survives. Without this, every
 *     progress frame from pip/npm stacks up as its own line.
 *   - CSI and OSC escapes are dropped. Stripping only SGR colour codes left
 *     erase/cursor sequences like `\x1B[2K\x1B[1A` to render as literal junk.
 */
export function sanitizeShellOutput(rawText: string): string {
  if (!rawText) return ''
  const withoutEscapes = stripAnsi(rawText)
  if (!withoutEscapes.includes('\r')) return withoutEscapes.trimEnd()

  return withoutEscapes
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const lastReturn = line.lastIndexOf('\r')
      return lastReturn === -1 ? line : line.slice(lastReturn + 1)
    })
    .join('\n')
    .trimEnd()
}

/**
 * Drop ANSI escapes. Covers the whole CSI family (final byte @-~), not just the
 * SGR `m` colour codes — erase/cursor sequences such as `\x1B[2K` and `\x1B[1A`
 * are common in progress output and used to survive as literal text — plus OSC
 * strings (window titles), which terminate with BEL or ST.
 */
export function stripAnsi(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1B\[[0-9;?]*[ -/]*[@-~]/g, '')
}
