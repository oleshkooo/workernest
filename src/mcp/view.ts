import type { CacheHint, McpServer } from '@modelcontextprotocol/server'

import type { RoutedTool } from './catalog'

export interface ToolView {
    readonly uri: `ui://${string}`
    readonly name: string
    readonly html: string
    readonly prefersBorder?: boolean
}

const VIEW_MIME_TYPE = 'text/html;profile=mcp-app'
const VIEW_CACHE: Required<CacheHint> = { ttlMs: 300_000, cacheScope: 'public' }

export function registerViews(server: McpServer, tools: readonly RoutedTool[]): void {
    const views = new Set(tools.flatMap(({ contract }) => contract.view ?? []))
    for (const { uri, name, html, prefersBorder } of views) {
        server.registerResource(name, uri, { mimeType: VIEW_MIME_TYPE, cacheHint: VIEW_CACHE }, () => ({
            contents: [{ uri, mimeType: VIEW_MIME_TYPE, text: html, _meta: { ui: { prefersBorder } } }],
        }))
    }
}

export function buildViewMeta({ uri }: ToolView): Record<string, unknown> {
    return { ui: { resourceUri: uri } }
}
