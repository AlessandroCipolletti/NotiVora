/** Diagnostic MCP helpers. Importing this module does not load the optional MCP peer and does not send a notification. */
export { PACKAGE_VERSION } from '../version.js'
export { MCP_INSTALL_HINT, MCP_PEER_MISSING, MCP_PEER_PACKAGE, MCP_TOOL_NAMES, loadMcpPeer } from './peer.js'
export { mcpCli } from './cli.js'
export { callMcpTool, MCP_TOOL_DESCRIPTIONS } from './tools.js'
