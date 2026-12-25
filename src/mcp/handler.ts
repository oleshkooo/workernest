import {
    DEFAULT_MAX_REQUEST_BODY_SIZE,
    readRequestBody,
    type McpRequestContext,
    type McpServer,
} from '@modelcontextprotocol/server'
import { createMcpHandler } from 'agents/mcp/server'

import { MCP_PATH } from './auth/context'
import { describeError, REQUEST_LOG } from './log'
import type { McpContext } from './options'
import { traceRequest, type RequestTrace } from './trace'

export type PrimeResult = boolean | 'failed'

export interface McpApi {
    fetch(request: Request, props: unknown): Promise<Response>
}

export interface McpApiParts {
    readonly openContext: (request: Request, props: unknown) => Promise<McpContext | undefined>
    readonly openServer: (context: McpContext, trace: RequestTrace) => McpServer
    readonly takePrimeResult: () => PrimeResult | undefined
}

const UNKNOWN_METHOD = 'unknown'
const LOGGED_METHODS: ReadonlySet<string> = new Set([
    'initialize',
    'ping',
    'server/discover',
    'subscriptions/listen',
    'tools/list',
    'tools/call',
    'resources/list',
    'resources/templates/list',
    'resources/read',
    'resources/subscribe',
    'resources/unsubscribe',
    'skills/list',
    'skills/get',
    'prompts/list',
    'prompts/get',
    'completion/complete',
    'logging/setLevel',
    'notifications/initialized',
    'notifications/cancelled',
    'notifications/progress',
    'notifications/roots/list_changed',
])

export function createMcpApi({ openContext, openServer, takePrimeResult }: McpApiParts): McpApi {
    const contexts = new WeakMap<Request, McpContext>()
    const openRequestServer = ({ requestInfo }: McpRequestContext): McpServer => {
        const context = requestInfo && contexts.get(requestInfo)
        if (!context) throw new Error('No user for this MCP request')

        return openServer(context, traceRequest(requestInfo))
    }
    const handler = createMcpHandler(openRequestServer, {
        route: MCP_PATH,
        maxRequestBodySize: DEFAULT_MAX_REQUEST_BODY_SIZE,
        onerror: error => REQUEST_LOG.error({ event: 'mcp_error', ...describeError(error) }),
    })
    return {
        fetch: async (request, props) => {
            const { requestId, isolate, n } = traceRequest(request)
            const context = await openContext(request, props)
            if (!context) {
                REQUEST_LOG.info({ event: 'forbidden', requestId })
                return new Response('Forbidden', { status: 403 })
            }

            const body = await readJsonBody(request)
            const line = { event: 'mcp', method: readRpcMethod(body), isolate, n, requestId }
            const primed = takePrimeResult()
            REQUEST_LOG.info(primed === undefined ? line : { ...line, primed })
            contexts.set(request, context)
            return handler.fetch(request, body === undefined ? undefined : { parsedBody: body })
        },
    }
}

async function readJsonBody(request: Request): Promise<unknown> {
    if (request.method !== 'POST') return undefined

    try {
        const read = await readRequestBody(request.clone(), DEFAULT_MAX_REQUEST_BODY_SIZE)
        return read.tooLarge || read.text === '' ? undefined : JSON.parse(read.text)
    } catch {
        return undefined
    }
}

function readRpcMethod(body: unknown): string {
    if (Array.isArray(body)) return 'batch'

    const method = typeof body === 'object' && body !== null && 'method' in body ? body.method : undefined
    return typeof method === 'string' && LOGGED_METHODS.has(method) ? method : UNKNOWN_METHOD
}
