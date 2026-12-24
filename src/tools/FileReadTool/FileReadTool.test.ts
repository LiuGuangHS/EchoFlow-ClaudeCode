import { afterAll, beforeAll, afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDF_MAX_PAGES_PER_READ } from '../../constants/apiLimits.js'
import type { ToolUseContext } from '../../Tool.js'
import { getEmptyToolPermissionContext } from '../../Tool.js'
import { decodeShellOutput } from '../../utils/shell/outputEncoding.js'
import { getToolResultsDir } from '../../utils/toolResultStorage.js'
import { getEchoFlowInternalDir } from '../../utils/echoFlowConfigRoot.js'
import { FileReadTool, readImageWithTokenBudget } from './FileReadTool.js'
import { FILE_UNCHANGED_STUB } from './prompt.js'
import { getImageCreator, getImageProcessor } from './imageProcessor.js'
import * as imageResizer from '../../utils/imageResizer.js'

function makeToolUseContext(): ToolUseContext {
  return {
    readFileState: new Map(),
    abortController: new AbortController(),
    getAppState: () => ({
      toolPermissionContext: getEmptyToolPermissionContext(),
    }),
  } as unknown as ToolUseContext
}

const temporaryDirectories: string[] = []
let isolatedConfig: string
const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
beforeAll(async () => {
  isolatedConfig = await mkdtemp(join(tmpdir(), 'file-read-test-config-'))
  process.env.CLAUDE_CONFIG_DIR = isolatedConfig
})
afterAll(async () => {
  if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  await rm(isolatedConfig, { recursive: true, force: true })
})

test.skipIf(process.platform !== 'win32')('Windows Read decodes persisted tool output while leaving project files as UTF-8', async () => {
  const resultsDirectory = getToolResultsDir()
  const result = join(resultsDirectory, 'legacy-output.txt')
  const ordinaryFile = join(isolatedConfig, 'ordinary.txt')
  const raw = Buffer.from([0xd6, 0xd0, 0xce, 0xc4])
  await mkdir(resultsDirectory, { recursive: true })
  await writeFile(result, raw)
  await writeFile(ordinaryFile, raw)
  const read = (path: string) => FileReadTool.call({ file_path: path }, makeToolUseContext())
  expect((await read(result)).data).toMatchObject({ file: { content: decodeShellOutput(raw).content } })
  expect((await read(ordinaryFile)).data).toMatchObject({ file: { content: raw.toString('utf8') } })
})

test('uses the relocated managed upload for permissions and reading, preserving the original path input', async () => {
  const current = await mkdtemp(join(tmpdir(), 'file-read-relocated-'))
  temporaryDirectories.push(current)
  const previous = process.env.CLAUDE_CONFIG_DIR
  const previousSimple = process.env.CLAUDE_CODE_SIMPLE
  process.env.CLAUDE_CONFIG_DIR = current
  process.env.CLAUDE_CODE_SIMPLE = '1'
  try {
    const oldRoot = join(current, 'absent-original')
    const oldPath = join(oldRoot, 'uploads', 'session', 'fixture.txt')
    const newPath = join(current, 'uploads', 'session', 'fixture.txt')
    await mkdir(join(current, 'uploads/session'), { recursive: true })
    await mkdir(getEchoFlowInternalDir(current))
    await writeFile(newPath, 'copied upload')
    await writeFile(join(getEchoFlowInternalDir(current), 'storage-relocations.json'), JSON.stringify({ version: 1, previousRoots: [oldRoot] }))
    expect(FileReadTool.getPath({ file_path: oldPath })).toBe(newPath)
    const result = await FileReadTool.call({ file_path: oldPath }, makeToolUseContext())
    expect(result.data).toMatchObject({ type: 'text', file: { content: 'copied upload' } })
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    if (previousSimple === undefined) delete process.env.CLAUDE_CODE_SIMPLE
    else process.env.CLAUDE_CODE_SIMPLE = previousSimple
  }
})

test('uses the shared image processor for the final image compression fallback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agentmates-read-image-fallback-'))
  temporaryDirectories.push(root)
  const filePath = join(root, 'fixture.png')
  const creator = await getImageCreator()
  const processor = await getImageProcessor()
  const image = await creator({ create: {
    width: 4, height: 3, channels: 3, background: { r: 20, g: 40, b: 60 },
  } }).png().toBuffer()
  await writeFile(filePath, image)
  const resize = spyOn(imageResizer, 'maybeResizeAndDownsampleImageBuffer').mockResolvedValue({
    buffer: image, mediaType: 'png', dimensions: { originalWidth: 1000, originalHeight: 1000, displayWidth: 1000, displayHeight: 1000 },
  })
  const downsample = spyOn(imageResizer, 'downsampleImageBufferToVisionTokenBudget')
    .mockRejectedValue(new Error('fixture downsample failure'))
  const compress = spyOn(imageResizer, 'compressImageBufferWithTokenLimit')
    .mockRejectedValue(new Error('fixture compression failure'))
  try {
    const result = await readImageWithTokenBudget(filePath, 1)
    expect(downsample).toHaveBeenCalledTimes(1)
    expect(compress).toHaveBeenCalledTimes(1)
    expect(result.file.type).toBe('image/jpeg')
    expect(await processor(Buffer.from(result.file.base64, 'base64')).metadata())
      .toMatchObject({ width: 4, height: 3, format: 'jpeg' })
  } finally {
    resize.mockRestore()
    downsample.mockRestore()
    compress.mockRestore()
  }
})

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(path =>
      rm(path, { recursive: true, force: true }),
    ),
  )
})

describe('FileReadTool repeated text ranges', () => {
  test('points to the first unread line without sending the page twice', async () => {
    const context = makeToolUseContext()
    const file_path = join(isolatedConfig, 'pages.txt')
    await writeFile(file_path, 'one\r\ntwo\r\nthree\r\nfour\r\nfive')
    const read = async (offset: number) => (await FileReadTool.call({ file_path, offset, limit: 2 }, context)).data
    for (const [offset, content, nextOffset] of [[0, 'one\ntwo', 3], [3, 'three\nfour', 5]] as const) {
      expect(await read(offset)).toMatchObject({ type: 'text', file: { content } })
      const repeated = await read(offset)
      const block = FileReadTool.mapToolResultToToolResultBlockParam(repeated, 'repeat')
      expect(repeated).toMatchObject({ type: 'file_unchanged', file: { nextOffset } })
      expect(block.content).toContain(FILE_UNCHANGED_STUB)
      expect(block.content).toContain(`offset=${nextOffset}`)
      expect(block.content).not.toContain(content.split('\n')[0]!)
    }
    expect(await read(5)).toMatchObject({ type: 'text', file: { content: 'five' } })
    expect(FileReadTool.mapToolResultToToolResultBlockParam(await read(5), 'end').content).toBe(FILE_UNCHANGED_STUB)
  })

  test('keeps the plain stub at an exact page boundary and after a whole-file read', async () => {
    const context = makeToolUseContext()
    const file_path = join(isolatedConfig, 'exact.txt')
    await writeFile(file_path, 'first\nlast')
    for (const limit of [2, undefined]) {
      const read = () => FileReadTool.call({ file_path, limit }, context)
      expect((await read()).data.type).toBe('text')
      const repeated = (await read()).data
      expect(FileReadTool.mapToolResultToToolResultBlockParam(repeated, 'end').content).toBe(FILE_UNCHANGED_STUB)
    }
  })
})

describe('FileReadTool pages validation', () => {
  test('ignores invalid PDF pages values for non-PDF files', async () => {
    const context = makeToolUseContext()

    await expect(
      FileReadTool.validateInput(
        { file_path: '/tmp/screenshot.png', pages: '0' },
        context,
      ),
    ).resolves.toEqual({ result: true })

    await expect(
      FileReadTool.validateInput(
        { file_path: '/tmp/example.ts', pages: '' },
        context,
      ),
    ).resolves.toEqual({ result: true })

    await expect(
      FileReadTool.validateInput(
        { file_path: 'C:\\tmp\\SCREENSHOT.PNG', pages: '0' },
        context,
      ),
    ).resolves.toEqual({ result: true })
  })

  test('keeps PDF pages validation strict', async () => {
    const context = makeToolUseContext()

    await expect(
      FileReadTool.validateInput(
        { file_path: '/tmp/document.pdf', pages: '0' },
        context,
      ),
    ).resolves.toMatchObject({
      result: false,
      errorCode: 7,
    })

    await expect(
      FileReadTool.validateInput(
        {
          file_path: '/tmp/document.pdf',
          pages: `1-${PDF_MAX_PAGES_PER_READ + 1}`,
        },
        context,
      ),
    ).resolves.toMatchObject({
      result: false,
      errorCode: 8,
    })
  })
})

describe('FileReadTool Windows text fidelity', () => {
  test('preserves Unicode paths and literal tabs in model-facing output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agentmates-read-'))
    temporaryDirectories.push(root)
    const directory = join(root, '中文目录')
    const filePath = join(directory, 'Tab 样例.txt')
    const content = '\t\t中文目标\n    空格目标\n'
    await mkdir(directory)
    await writeFile(filePath, content, 'utf8')

    const result = await FileReadTool.call(
      { file_path: filePath },
      makeToolUseContext(),
    )

    expect(result.data.type).toBe('text')
    if (result.data.type !== 'text') return
    expect(result.data.file.filePath).toBe(filePath)
    expect(result.data.file.content).toContain('\t\t中文目标')

    const block = FileReadTool.mapToolResultToToolResultBlockParam(
      result.data,
      'read-tabs',
    )
    expect(block.content).toContain('1\t\t\t中文目标')
  })
})
