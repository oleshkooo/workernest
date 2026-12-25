import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { createThing, listThings, OLD_GRANT_USER, ThingModule, ThingService } from './test/app'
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
        expect(client.getServerVersion()).toMatchObject({ name: 'things', version: '1.2.3' })
        expect(client.getInstructions()).toBe('Dates are local to Europe/Kyiv.')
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
        const uri = 'skill://team-things/SKILL.md'
        const read = await sendToWorker(MCP_URL, buildRpcRequest(token, 'resources/read', { uri }))

        expect(await read.text()).toContain('description: \\"Use when testing: covers')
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

    it('runs the guards of the app and shows the message of an HttpError', async () => {
        const client = await connect(await mintToken())

        expect(await call(client, 'create_thing', { name: 'forbidden' })).toMatchObject({ isError: true, text: 'Forbidden' })
        expect(await call(client, 'create_thing', { name: 'reserved' })).toMatchObject({
            isError: true,
            text: 'This name is reserved',
        })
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
