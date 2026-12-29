import { McpServer } from '@modelcontextprotocol/server'

import type { ToolCatalog } from './catalog'
import type { McpOptions } from './options'
import { registerTools, type ToolScope } from './register'
import { registerSkill } from './skill'
import { registerViews } from './view'

export function buildMcpServer(
    { name, version, icons, instructions, skill }: Pick<McpOptions, 'name' | 'version' | 'icons' | 'instructions' | 'skill'>,
    catalog: ToolCatalog,
    scope: ToolScope,
): McpServer {
    const { container } = scope.context
    const text = typeof instructions === 'function' ? instructions(container) : instructions
    const server = new McpServer({ name, version, icons }, text === undefined ? {} : { instructions: text })
    const tools = catalog.collectTools(container)
    registerTools(server, tools, scope)
    registerViews(server, tools)
    if (skill) registerSkill(server, skill)
    return server
}
