import { describe, expect, test } from 'bun:test'
import { readTarGz, ARCHIVE_LIMITS, TarGzError } from './targz.js'
import { makeTarBlock, makePaxEntry, makeGnuLongnameEntry, packTarGz, makeTarHeader } from './testTarBuilder.js'

describe('readTarGz', () => {
  test('reads ./SKILL.md, ustar prefix, PAX path, GNU longname and directory entries', () => {
    const paxName = `references/${'deep-'.repeat(20)}guide.md`
    const gnuName = `assets/${'art-'.repeat(25)}banner.png`
    const entries = readTarGz(packTarGz([
      makeTarBlock({ name: './', typeflag: '5' }),
      makeTarBlock({ name: './SKILL.md', data: 'lead persona' }),
      makeTarBlock({ name: 'sub', typeflag: '5' }),
      makeTarBlock({ name: 'diritem.md', data: 'from-prefix', prefix: 'nested' }),
      makePaxEntry(paxName),
      makeTarBlock({ name: 'placeholder', data: 'pax-content' }),
      makeGnuLongnameEntry(gnuName),
      makeTarBlock({ name: 'placeholder2', data: 'gnu-content' }),
    ]))
    const byPath = new Map(entries.map(entry => [entry.path, entry]))
    expect(byPath.get('SKILL.md')?.body.toString()).toBe('lead persona')
    expect(byPath.get('sub')?.kind).toBe('directory')
    expect(byPath.get('nested/diritem.md')?.body.toString()).toBe('from-prefix')
    expect(byPath.get(paxName)?.body.toString()).toBe('pax-content')
    expect(byPath.get(gnuName)?.body.toString()).toBe('gnu-content')
  })

  test('rejects symbolic and hard links', () => {
    for (const flag of ['1', '2']) {
      const buf = packTarGz([
        makeTarBlock({ name: 'SKILL.md', data: 'ok' }),
        makeTarBlock({ name: 'link', typeflag: flag }),
      ])
      expect(() => readTarGz(buf)).toThrow(TarGzError)
    }
  })

  test('rejects duplicate archive paths', () => {
    const archive = packTarGz([
      makeTarBlock({ name: 'SKILL.md', data: 'first' }),
      makeTarBlock({ name: 'SKILL.md', data: 'second' }),
    ])
    expect(() => readTarGz(archive)).toThrow(/duplicate path/i)
  })

  test('rejects device files and unknown entry types', () => {
    for (const flag of ['3', '4', '6', '7', 'b']) {
      expect(() => readTarGz(packTarGz([makeTarBlock({ name: 'x', typeflag: flag })]))).toThrow(TarGzError)
    }
  })

  test('rejects corrupted header checksum', () => {
    const header = makeTarHeader('SKILL.md', 2)
    header[0] = header[0]! ^ 0xff
    expect(() => readTarGz(packTarGz([header]))).toThrow(/checksum/i)
  })

  test('rejects unsafe paths: traversal, absolute, drive letters, backslashes, reserved names, trailing dots/spaces, control chars', () => {
    const bad = [
      '../SKILL.md',
      '/etc/passwd',
      'C:evil.md',
      'a\\b.md',
      'a//b.md',
      'a/./b.md',
      'CON',
      'con.txt',
      'LPT1.md',
      'name. ',
      'name./x',
      'trailing. ',
      `bad\u0007name.md`,
      `c1\u0085name.md`,
      'a<>b.md',
      'pipe|x.md',
      `${'x'.repeat(256)}.md`,
    ]
    for (const path of bad) {
      const parts: Buffer[] = []
      if (path.includes('//') || path.includes('/./') || Buffer.byteLength(path) > 100) parts.push(makePaxEntry(path))
      parts.push(makeTarBlock({ name: path.slice(0, 90), data: 'x' }))
      expect(() => readTarGz(packTarGz(parts)), `expected rejection for ${JSON.stringify(path)}`).toThrow(TarGzError)
    }
  })

  test('rejects base-256 size fields', () => {
    const header = makeTarHeader('SKILL.md', 4)
    header[124] = 0x80
    header[125] = 4
    header.fill(0, 126, 136)
    header.fill(32, 148, 156)
    let sum = 0
    for (let i = 0; i < 512; i += 1) sum += header[i]!
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    expect(() => readTarGz(packTarGz([header, Buffer.alloc(512)]))).toThrow(TarGzError)
  })

  test('enforces entry count, single-entry and total unpacked limits', () => {
    const many = Array.from({ length: 5 }, (_, i) => makeTarBlock({ name: `f${i}.txt`, data: 'x' }))
    expect(() => readTarGz(packTarGz(many), { ...ARCHIVE_LIMITS, maxEntries: 4 })).toThrow(TarGzError)

    const single = packTarGz([makeTarBlock({ name: 'big.bin', data: Buffer.alloc(2048) })])
    expect(() => readTarGz(single, { ...ARCHIVE_LIMITS, maxEntryBytes: 1024 })).toThrow(TarGzError)

    const total = packTarGz([
      makeTarBlock({ name: 'a.bin', data: Buffer.alloc(800) }),
      makeTarBlock({ name: 'b.bin', data: Buffer.alloc(800) }),
    ])
    expect(() => readTarGz(total, { ...ARCHIVE_LIMITS, maxTotalBytes: 1500 })).toThrow(TarGzError)
  })

  test('rejects non-gzip bytes and sidecar injection', () => {
    expect(() => readTarGz(Buffer.from('not gzip'))).toThrow(TarGzError)
    expect(() => readTarGz(packTarGz([makeTarBlock({ name: '.echoflow-market.json', data: '{}' })]))).toThrow(TarGzError)
  })
})
