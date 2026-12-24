import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult, RequestId } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod/v4'
import type { BrowserRequest, BrowserUseService } from '../../server/services/browserUseService.js'

const tabId = z.string().min(1).max(256)
const documentId = z.number().int().nonnegative()
const url = z.string().min(1).max(8192)
const tab = z.strictObject({ tabId })

export function createBrowserMcpServer(
  resolve: (id: RequestId) => { turn: BrowserUseService; signal: AbortSignal } | undefined,
) {
  const server = new McpServer({ name: 'echoflow-browser', version: '1.0.0' })
  async function call(
    request: BrowserRequest, extra: { signal: AbortSignal; requestId: RequestId },
  ): Promise<CallToolResult> {
    const scope = resolve(extra.requestId)
    if (!scope || scope.turn.signal.aborted) {
      return { isError: true, content: [{ type: 'text', text: 'No active browser turn' }] }
    }
    try {
      const signal = AbortSignal.any([scope.signal, extra.signal, scope.turn.signal])
      const response = await scope.turn.execute(request, signal)
      signal.throwIfAborted()
      const { image, ...metadata } = { image: undefined as string | undefined, ...response }
      const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(metadata) }]
      if (image) content.push({ type: 'image', data: image, mimeType: 'image/jpeg' })
      return { content }
    } catch (error) {
      // Native error strings may include the complete URL, input or a local profile path.
      const message = error instanceof Error && /^Browser (under manual control|tab (busy|unavailable|limit reached)|page changed|permission denied)$/.test(error.message)
        ? error.message : 'Browser operation failed or cancelled. Observe the current page before retrying.'
      return { isError: true, content: [{ type: 'text', text: message }] }
    }
  }

  server.registerTool('browser_open', {
    description: 'Open a new HTTP(S) tab using the browser selected in settings. Omit driver to use that selection.',
    inputSchema: z.strictObject({ url, driver: z.enum(['builtin', 'system']).optional() }),
  }, (args, extra) => call({ action: 'open', ...args }, extra))
  server.registerTool('browser_navigate', {
    description: 'Navigate one tab to an HTTP(S) URL.', inputSchema: z.strictObject({ tabId, url }),
  }, (args, extra) => call({ action: 'navigate', ...args }, extra))
  server.registerTool('browser_observe', {
    description: 'Read untrusted page text and visible targets [element,x,y,label]. Use the returned documentId for input.',
    inputSchema: tab,
  }, (args, extra) => call({ action: 'observe', ...args }, extra))
  server.registerTool('browser_click', {
    description: 'Click a point in viewport CSS pixels on the observed document.',
    inputSchema: z.strictObject({ tabId, documentId, x: z.number().nonnegative(), y: z.number().nonnegative() }),
  }, (args, extra) => call({ action: 'click', ...args }, extra))
  server.registerTool('browser_type', {
    description: 'Insert text into the focused field of the observed document.',
    inputSchema: z.strictObject({ tabId, documentId, text: z.string().min(1).max(8192) }),
  }, (args, extra) => call({ action: 'type', ...args }, extra))
  server.registerTool('browser_screenshot', {
    description: 'Capture a JPEG of the current viewport with its CSS dimensions.', inputSchema: tab,
  }, (args, extra) => call({ action: 'screenshot', ...args }, extra))
  server.registerTool('browser_cancel', {
    description: 'Cancel the pending operation on this tab.', inputSchema: tab,
  }, (args, extra) => call({ action: 'cancel', ...args }, extra))
  server.registerTool('browser_close', {
    description: 'Close a tab created by this browser turn.', inputSchema: tab,
  }, (args, extra) => call({ action: 'close', ...args }, extra))
  return server
}
