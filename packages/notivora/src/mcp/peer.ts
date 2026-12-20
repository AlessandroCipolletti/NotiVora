import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

export const MCP_PEER_PACKAGE = '@modelcontextprotocol/server'
export const MCP_PEER_MISSING = 'MCP_PEER_MISSING'
export const MCP_INSTALL_HINT = 'npm install @modelcontextprotocol/server'

export const MCP_TOOL_NAMES = ['manifest_lookup', 'doctor', 'feature_lookup'] as const

type ToolResult = { content: Array<{ type: 'text'; text: string }> }

export type McpServerLike = {
  registerTool: (
    name: string,
    config: { description: string; inputSchema?: unknown },
    handler: (args: Record<string, unknown>) => Promise<ToolResult>,
  ) => void
  connect?: (transport: unknown) => Promise<void>
}

export type McpPeer = {
  server: {
    McpServer: new (
      info: { name: string; version: string },
      options?: { capabilities?: { tools?: Record<string, unknown> } },
    ) => McpServerLike
  }
  stdio: {
    StdioServerTransport: new () => { onclose?: () => void }
    serveStdio?: (
      factory: () => McpServerLike,
      options?: { transport?: unknown; onerror?: (error: Error) => void },
    ) => { close: () => Promise<void> }
  }
}

function loadNamed(name: string): unknown {
  const require = createRequire(pathToImport())
  return require(name)
}

function pathToImport(): string {
  return fileURLToPath(import.meta.url)
}

/** The optional peer, or undefined when it is not installed. */
export function loadMcpPeer(): McpPeer | undefined {
  try {
    return {
      server: loadNamed(MCP_PEER_PACKAGE) as McpPeer['server'],
      stdio: loadNamed(`${MCP_PEER_PACKAGE}/stdio`) as McpPeer['stdio'],
    }
  } catch {
    return undefined
  }
}
