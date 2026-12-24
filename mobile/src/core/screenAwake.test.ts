import { expect, test } from 'bun:test'
import { screenAwake } from './screenAwake'

test('repeated visibility events share one lock and a late acquisition releases only its own tag', async () => {
  const releases: number[] = []
  const pending: (() => void)[] = []
  const reports: string[] = []
  const update = screenAwake(() => new Promise(resolve => {
    const id = pending.length
    pending.push(() => resolve(async () => { releases.push(id) }))
  }), issue => reports.push(issue))
  update(true)
  update(true)
  update(false)
  update(true)
  expect(pending).toHaveLength(2)
  pending[1]!()
  pending[0]!()
  await Promise.resolve()
  expect(reports).toEqual([''])
  expect(releases).toEqual([0])
  update(false)
  update(false)
  expect(releases).toEqual([0, 1])
})

test('browser refusal and spontaneous release are visible and retry on the next foreground', async () => {
  let release!: () => void
  const reports: string[] = []
  const update = screenAwake(async lost => {
    if (!reports.length) throw new Error('not supported')
    release = lost
    return async () => lost()
  }, issue => reports.push(issue))
  update(true)
  await Promise.resolve()
  expect(reports[0]).toContain('未允许')
  update(false)
  update(true)
  await Promise.resolve()
  release()
  expect(reports.at(-1)).toContain('系统已释放')
  update(false)
  update(true)
  await Promise.resolve()
  update(false)
  expect(reports.at(-1)).toBe('')
})
