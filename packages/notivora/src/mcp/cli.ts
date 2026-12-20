import { PACKAGE_VERSION } from '../version.js'
import { loadMcpPeer, MCP_INSTALL_HINT, MCP_PEER_MISSING, type McpServerLike } from './peer.js'
import { scrubSecrets } from './redact.js'
import { callMcpTool, MCP_TOOL_DESCRIPTIONS } from './tools.js'

/**
 * Diagnostic MCP server. Tools are manifest_lookup, doctor, and feature_lookup.
 * This command does not send a notification.
 */
export async function mcpCli(options?: { json?: boolean; env?: NodeJS.ProcessEnv }): Promise<number> {
  const env = options?.env ?? process.env
  const peer = loadMcpPeer()
  if (!peer) {
    if (options?.json) {
      process.stdout.write(`${JSON.stringify({ ok: false, code: MCP_PEER_MISSING, hint: MCP_INSTALL_HINT })}\n`)
    } else {
      process.stderr.write(`notivora: ${MCP_PEER_MISSING}\n`)
      process.stderr.write(`${MCP_INSTALL_HINT}\n`)
    }
    return 1
  }
  const server = new peer.server.McpServer(
    { name: 'notivora', version: PACKAGE_VERSION },
    { capabilities: { tools: {} } },
  )
  registerTools(server, env)
  const transport = new peer.stdio.StdioServerTransport()
  if (typeof peer.stdio.serveStdio === 'function') {
    const handle = peer.stdio.serveStdio(() => server, {
      transport,
      onerror: (error) => {
        process.stderr.write(`notivora mcp: ${scrubSecrets(error.message, env)}\n`)
      },
    })
    await waitForClose(transport)
    await handle.close()
    return 0
  }
  if (typeof server.connect === 'function') {
    await server.connect(transport)
    await waitForClose(transport)
    return 0
  }
  process.stderr.write(`notivora: ${MCP_PEER_MISSING}\n`)
  process.stderr.write(`${MCP_INSTALL_HINT}\n`)
  return 1
}

function registerTools(server: McpServerLike, env: NodeJS.ProcessEnv): void {
  server.registerTool(
    'manifest_lookup',
    { description: MCP_TOOL_DESCRIPTIONS.manifest_lookup },
    async () => callMcpTool('manifest_lookup', {}, { env }),
  )
  server.registerTool(
    'doctor',
    { description: MCP_TOOL_DESCRIPTIONS.doctor },
    async () => callMcpTool('doctor', {}, { env }),
  )
  server.registerTool(
    'feature_lookup',
    { description: MCP_TOOL_DESCRIPTIONS.feature_lookup },
    async (args) => {
      const record = args && typeof args === 'object' ? args : {}
      return callMcpTool('feature_lookup', record, { env })
    },
  )
}

function waitForClose(transport: { onclose?: () => void }): Promise<void> {
  return new Promise((resolve) => {
    const previous = transport.onclose
    transport.onclose = () => {
      previous?.()
      resolve()
    }
  })
}
