import { createHash } from 'node:crypto'

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { createApp, defineModule, type ExceptionFilter } from '../index'
import { DETACHED_CONTEXT } from './auth/provider'
import { defineTool, serveMcp } from './index'
import { createThing, listThings, mcpOptions, OLD_GRANT_USER, ThingModule, ThingService } from './test/app'
import { TEST_BINDINGS } from './test/bindings'
import { buildSender, buildRpcRequest, clearStorage, MCP_URL, MEMBER, mintToken, sendToWorker, silenceConsole } from './test/flow'
import { buildToolSchema } from './tool'

const MODERN = { pin: '2026-07-28' }
const clients: Client[] = []

let output: ReturnType<typeof silenceConsole>

async function connect(token: string, mode: 'legacy' | typeof MODERN = MODERN): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
        fetch: (url, init) => exports.default.fetch(new Request(url, init)),
        authProvider: { token: () => Promise.resolve(token) },
    })
    const client = new Client({ name: 'test', version: '0.0.0' }, { versionNegotiation: { mode } })
    await client.connect(transport)
    clients.push(client)
    return client
}

async function call(client: Client, name: string, input: Record<string, unknown> = {}) {
    await client.listTools()
    const { isError = false, content, structuredContent } = await client.callTool({ name, arguments: input })
    const [block] = content
    return { isError, text: block?.type === 'text' ? block.text : undefined, data: structuredContent }
}

async function readRpcResult(response: Response) {
    const text = await response.text()
    const data = text.startsWith('{') ? text : (/^data: (\{.*)$/m.exec(text)?.[1] ?? '{}')
    return JSON.parse(data).result
}

function answerNoThings() {
    return { summary: '', data: { things: [] } }
}

function findToolLines(): unknown[] {
    return output.info.mock.calls.map(([line]) => line).filter(line => line.event === 'tool')
}

beforeEach(async () => {
    await clearStorage()
    output = silenceConsole()
})

afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(clients.splice(0).map(client => client.close()))
})

describe('serveMcp', () => {
    it.each([
        ['2026-07-28', MODERN],
        ['2025', 'legacy' as const],
    ])('serves a %s client the tools of the controllers', async (_, mode) => {
        const client = await connect(await mintToken(), mode)
        const { tools } = await client.listTools()

        expect(tools.map(({ name }) => name)).toEqual(['list_things', 'create_thing', 'delete_thing'])
        expect(tools[1]).toMatchObject({
            title: 'Create thing',
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
        })
        expect(tools.filter(tool => '_meta' in tool)).toEqual([])
        expect(client.getServerVersion()).toMatchObject({
            name: 'things',
            version: '1.2.3',
            icons: [{ src: new URL('/icon.png', MCP_URL).href, mimeType: 'image/png', sizes: ['96x96'] }],
        })
        expect(client.getInstructions()).toBe('Dates are local to UTC.')
        expect(await call(client, 'list_things')).toEqual({ isError: false, text: 'Things: 0.', data: { things: [] } })
    })

    it('gives scoped providers the signed-in user', async () => {
        const member = await connect(await mintToken())
        const neighbour = await connect(await mintToken({ googleSub: '200', email: 'member2@gmail.com' }, 'google-200'))
        await call(member, 'create_thing', { name: 'lamp' })

        expect((await call(member, 'list_things')).data).toEqual({ things: [{ id: 'google-100/lamp', name: 'lamp' }] })
        expect((await call(neighbour, 'list_things')).data).toEqual({ things: [] })
    })

    it('lets the user directory take a grant of an older sign-in', async () => {
        const client = await connect(await mintToken({ legacyId: OLD_GRANT_USER.id }, OLD_GRANT_USER.id))

        expect((await call(client, 'list_things')).isError).toBe(false)
    })

    it.each([
        ['an account the directory does not know', { googleSub: '1', email: 'stranger@gmail.com' }],
        ['props of an unknown shape', { legacyId: 'someone' }],
        ['a Google id that is not a number', { ...MEMBER, googleSub: 'x' }],
    ])('answers 403 to a token with %s', async (_, props) => {
        const response = await sendToWorker(MCP_URL, buildRpcRequest(await mintToken(props), 'tools/list'))

        expect(response.status).toBe(403)
        expect(output.info.mock.calls).toEqual([[{ event: 'forbidden', requestId: expect.any(String) }]])
    })

    it('answers with prepared schemas, and builds the ones that are missing', async () => {
        const input = { type: 'object', description: 'prepared' }
        const { output: listOutput } = buildToolSchema(listThings)
        const send = buildSender({}, { toolSchemas: { list_things: { input, output: listOutput } } })
        const response = await send(MCP_URL, buildRpcRequest(await mintToken(), 'tools/list'))
        const text = await response.text()

        expect(text).toContain('"description":"prepared"')
        expect(text).toContain(JSON.stringify(buildToolSchema(createThing).input['properties']))
    })

    it('serves the skill with the digest of its file', async () => {
        const token = await mintToken()
        const params = { uri: 'skill://team-things/SKILL.md' }
        const read = await sendToWorker(MCP_URL, buildRpcRequest(token, 'resources/read', params))
        const { contents } = await readRpcResult(read)
        const got = await sendToWorker(MCP_URL, buildRpcRequest(token, 'skills/get', params))
        const { skill } = await readRpcResult(got)

        expect(contents[0].text).toContain('description: "Use when testing: covers')
        expect(skill.resources[0].digest).toBe(`sha256:${createHash('sha256').update(contents[0].text).digest('hex')}`)
    })

    it('links tools to the view they share and serves its page', async () => {
        const view = {
            uri: 'ui://things/list.html',
            name: 'Things',
            html: '<!doctype html><p>Things</p>',
            prefersBorder: true,
        } as const
        class ViewController {
            list = defineTool({ ...listThings, name: 'show_things', view }).handler(answerNoThings)
            recent = defineTool({ ...listThings, name: 'show_recent_things', view }).handler(answerNoThings)
        }
        const module = defineModule('views', { imports: [ThingModule], controllers: { views: ViewController } })
        const app = createApp(module, { http: serveMcp(mcpOptions) })
        const token = await mintToken()
        const ask = async (method: string, params?: Record<string, unknown>) => {
            const request = new Request(MCP_URL, buildRpcRequest(token, method, params))
            const response = await app.fetch(request, env, DETACHED_CONTEXT)
            return readRpcResult(response)
        }
        const { tools } = await ask('tools/list')
        const { contents } = await ask('resources/read', { uri: view.uri })
        const toolsWithView = tools.filter((tool: object) => '_meta' in tool)

        expect(toolsWithView).toMatchObject([
            { name: 'show_things', _meta: { ui: { resourceUri: view.uri } } },
            { name: 'show_recent_things', _meta: { ui: { resourceUri: view.uri } } },
        ])
        expect(contents).toEqual([
            {
                uri: view.uri,
                mimeType: 'text/html;profile=mcp-app',
                text: view.html,
                _meta: { ui: { prefersBorder: true } },
            },
        ])
    })

    it('serves signed-in users while the sign-in settings are broken', async () => {
        const send = buildSender(
            {},
            {
                signIn: () => {
                    throw new Error('No Google client')
                },
            },
        )
        const response = await send(MCP_URL, buildRpcRequest(await mintToken(), 'tools/list'))

        expect(response.status).toBe(200)
    })

    it('keeps the providers of the isolate between requests with a fresh env object', async () => {
        const token = await mintToken()
        const send = buildSender({})
        await send(MCP_URL, buildRpcRequest(token, 'tools/call', { name: 'create_thing', arguments: { name: 'lamp' } }))
        const listed = await send(MCP_URL, buildRpcRequest(token, 'tools/call', { name: 'list_things', arguments: {} }))

        expect(await listed.text()).toContain('Things: 1.')
    })

    it('refuses a body over the size limit', async () => {
        const response = await sendToWorker(MCP_URL, buildRpcRequest(await mintToken(), 'ping', { pad: 'x'.repeat(5_000_000) }))

        expect(response.status).toBe(413)
    })
})

describe('tool calls', () => {
    it('answers a ToolError with its message and logs only its reason and field', async () => {
        const client = await connect(await mintToken())
        await call(client, 'create_thing', { name: 'secret-name' })
        const refused = await call(client, 'create_thing', { name: 'secret-name' })

        expect(refused).toMatchObject({ isError: true, text: 'Thing already exists: secret-name' })
        expect(findToolLines().at(-1)).toMatchObject({ outcome: 'domain_error', reason: 'name_taken', field: 'name' })
        expect(JSON.stringify(output.info.mock.calls)).not.toContain('secret-name')
    })

    it('hides an unexpected error behind the request id', async () => {
        const client = await connect(await mintToken())
        const failed = await call(client, 'delete_thing', { id: 'secret-id' })
        const line = output.error.mock.calls[0]?.[0]

        expect(failed).toMatchObject({ isError: true, text: `Unexpected server error, request id ${line.requestId}` })
        expect(line).toMatchObject({ event: 'tool_error', tool: 'delete_thing', errorClass: 'Error' })
        expect(JSON.stringify(output)).not.toContain('secret-id')
    })

    it('hides output that breaks the output schema', async () => {
        vi.spyOn(ThingService.prototype, 'list').mockResolvedValue(JSON.parse('[{ "id": "secret-output" }]'))
        const client = await connect(await mintToken())

        expect((await call(client, 'list_things')).text).toMatch(/^Unexpected server error/)
        expect(output.error.mock.calls[0]?.[0]).toMatchObject({ errorClass: 'OutputValidationError' })
    })

    it('refuses invalid input before the handler runs', async () => {
        const create = vi.spyOn(ThingService.prototype, 'create')
        const client = await connect(await mintToken())
        const refused = await call(client, 'create_thing', { name: 42 })

        expect(refused.isError).toBe(true)
        expect(refused.text).toContain('Input validation error')
        expect(create).not.toHaveBeenCalled()
        expect(findToolLines()).toEqual([expect.objectContaining({ tool: 'create_thing', outcome: 'invalid_input' })])
    })

    it.each([
        ['a guard that refuses', 'forbidden', 'Forbidden'],
        ['an HttpError', 'reserved', 'This name is reserved'],
    ])('answers with the message of %s', async (_, name, text) => {
        const client = await connect(await mintToken())

        expect(await call(client, 'create_thing', { name })).toMatchObject({ isError: true, text })
    })

    it('gives the handler the context of the app', async () => {
        const seen: unknown[] = []
        const show = defineTool({ ...listThings, name: 'show_context' }).handler((_, context) => {
            seen.push(context)
            return { summary: '', data: { things: [] } }
        })
        class ShowController {
            show = show
        }
        const module = defineModule('show', { imports: [ThingModule], controllers: { show: ShowController } })
        const app = createApp(module, { http: serveMcp(mcpOptions), context: base => ({ ...base, tenant: 'acme' }) })
        const request = new Request(
            MCP_URL,
            buildRpcRequest(await mintToken(), 'tools/call', { name: 'show_context', arguments: {} }),
        )
        const response = await app.fetch(request, env, DETACHED_CONTEXT)
        await response.text()

        expect(seen).toEqual([expect.objectContaining({ tenant: 'acme', user: expect.anything() })])
    })

    it('passes output that breaks the schema through the filters', async () => {
        const caught: unknown[] = []
        class RecordingFilter implements ExceptionFilter {
            catch(error: unknown): void {
                caught.push(error)
            }
        }
        vi.spyOn(ThingService.prototype, 'list').mockResolvedValue(JSON.parse('[{}]'))
        const module = defineModule('filtered', { imports: [ThingModule], providers: [RecordingFilter] })
        const app = createApp(module, { http: serveMcp(mcpOptions), filters: [RecordingFilter] })
        const request = new Request(
            MCP_URL,
            buildRpcRequest(await mintToken(), 'tools/call', { name: 'list_things', arguments: {} }),
        )
        const response = await app.fetch(request, env, DETACHED_CONTEXT)
        await response.text()

        expect(caught).toEqual([expect.objectContaining({ name: 'OutputValidationError' })])
    })
})

describe('priming', () => {
    it.each([
        ['succeeds', undefined, true],
        ['fails', () => Promise.reject(new TypeError('secret-prime')), 'failed'],
        ['never settles', () => new Promise<never>(() => undefined), false],
    ])('reports once on the first MCP request when it %s', async (_, breakList, primed) => {
        const token = await mintToken()
        if (breakList) vi.spyOn(ThingService.prototype, 'list').mockImplementationOnce(breakList)
        const send = buildSender(
            {},
            { prime: { module: ThingModule, env: TEST_BINDINGS, user: { id: 'prime', email: 'prime' } } },
        )
        await send(MCP_URL, buildRpcRequest(token, 'tools/list'))
        await send(MCP_URL, buildRpcRequest(token, 'tools/list'))
        const [first, second] = output.info.mock.calls.map(([line]) => line)

        expect(first).toMatchObject({ event: 'mcp', primed })
        expect(second).not.toHaveProperty('primed')
        expect(output.error.mock.calls.length).toBe(primed === true ? 0 : 1)
        expect(JSON.stringify(output.error.mock.calls)).not.toContain('secret-prime')
    })
})
