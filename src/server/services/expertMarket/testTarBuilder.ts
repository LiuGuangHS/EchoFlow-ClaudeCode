import { gzipSync } from 'node:zlib'

export type TestTarEntryInput = {
  name: string
  data?: Buffer | string
  typeflag?: string | number
  prefix?: string
}

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, '0') + '\0'
  buf.write(text, offset, 'ascii')
}

export function makeTarHeader(name: string, size: number, typeflag = '0', prefix = ''): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  writeOctal(header, 100, 8, 0o644)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeOctal(header, 124, 12, size)
  writeOctal(header, 136, 12, 1700000000)
  header.fill(32, 148, 156)
  header.write(typeflag, 156, 1, 'utf8')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  header.write(prefix, 345, 155, 'utf8')
  let sum = 0
  for (let i = 0; i < 512; i += 1) sum += header[i]!
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

export function makeTarBlock(entry: TestTarEntryInput): Buffer {
  const body = entry.data === undefined ? Buffer.alloc(0) : Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
  const header = makeTarHeader(entry.name, body.length, String(entry.typeflag ?? '0'), entry.prefix ?? '')
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512)
  body.copy(padded)
  return Buffer.concat([header, padded])
}

export function makePaxEntry(pathName: string): Buffer {
  const recordBody = `path=${pathName}\n`
  let len = Buffer.byteLength(recordBody) + 3
  for (;;) {
    const next = `${len} ${recordBody}`
    const byteLen = Buffer.byteLength(next)
    if (byteLen === len) break
    len = byteLen
  }
  return makeTarBlock({ name: 'PaxHeaders/path', data: `${len} ${recordBody}`, typeflag: 'x' })
}

export function makeGnuLongnameEntry(pathName: string): Buffer {
  return makeTarBlock({ name: './@LongLink', data: `${pathName}\0`, typeflag: 'L' })
}

export function packTarGz(blocks: Buffer[], compress = true): Buffer {
  const end = Buffer.alloc(1024)
  const tar = Buffer.concat([...blocks, end])
  return compress ? gzipSync(tar) : tar
}

export function buildSimpleArchive(files: Array<{ path: string; content: string | Buffer }>): Buffer {
  return packTarGz(files.map(file => makeTarBlock({ name: file.path, data: file.content })))
}
