import { OAuthProvider } from '@cloudflare/workers-oauth-provider'
import { InMemoryTransport, type JSONRPCMessage } from '@modelcontextprotocol/server'

import { BACKGROUND, BackgroundTasks, ENV, type Bindings } from '../context'
import { Container, provide } from '../di'
import { MCP_PATH } from './auth/context'
import { googleAccountSchema } from './auth/google'
import { askProvider, buildProviderOptions, CLOSED_SIGN_IN, DETACHED_CONTEXT, type SignIn } from './auth/provider'
import type { ToolCatalog } from './catalog'
import type { McpApi, PrimeResult } from './handler'
import { describeError, REQUEST_LOG } from './log'
import type { McpApp, McpContext, McpOptions, McpUser, PrimeOptions } from './options'
import { Outcome, type ToolLog } from './register'
import { buildMcpServer } from './server'
import { parseToolOutput, ToolKind, type ToolContract } from './tool'
import type { RequestTrace } from './trace'
import { buildUserContext } from './user-context'

enum PrimeStep {
    Auth = 'auth',
    Server = 'server',
    Initialize = 'initialize',
    ListTools = 'tools/list',
    CallTool = 'tools/call',
}

interface PrimeFailure {
    readonly step: PrimeStep
    readonly errorClass: string
}

interface PrimeRun {
    readonly catalog: ToolCatalog
    readonly enter: (step: PrimeStep) => void
}

const PRIME_ORIGIN = 'https://prime.invalid'
const PRIME_ACCOUNT = { googleSub: '0', email: 'prime' }
const PRIME_TRACE: RequestTrace = { requestId: 'prime', isolate: 'prime', n: 0 }
const PRIME_ERROR_CLASS = 'PrimeError'
const UNSETTLED_CLASS = 'PrimeUnsettled'
const REFUSED_CLASS = 'ToolError'
const PRIME_HEADERS: readonly Record<string, string>[] = [{}, { Authorization: 'Bearer prime:prime:prime' }]
const INITIALIZE_PARAMS = {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'prime', version: '0.0.0' },
}
const EMPTY_BINDINGS: Bindings = { OAUTH_KV: { get: () => Promise.resolve(null) } }
const REFUSING_API: McpApi = {
    fetch: () => Promise.reject(new PrimeError('The prime reached the MCP API')),
}

export class Priming {
    #step = PrimeStep.Auth
    #settled = false
    #failure: PrimeFailure | undefined
    #reported = false
    #taken = false
    readonly #done: Promise<void>

    private constructor(walk: (enter: (step: PrimeStep) => void) => Promise<void>) {
        this.#done = this.#follow(walk)
    }

    async reportFailure(): Promise<void> {
        if (this.#reported) return

        this.#reported = true
        if (!this.#settled) await Promise.race([this.#done, waitForNextTask()])
        const failure = this.#settled ? this.#failure : { step: this.#step, errorClass: UNSETTLED_CLASS }
        if (failure) REQUEST_LOG.error({ event: 'prime_failed', ...failure })
    }

    takeResult(): PrimeResult | undefined {
        if (this.#taken) return undefined

        this.#taken = true
        if (!this.#settled) return false

        return this.#failure ? 'failed' : true
    }

    async #follow(walk: (enter: (step: PrimeStep) => void) => Promise<void>): Promise<void> {
        try {
            await walk(step => {
                this.#step = step
            })
        } catch (error) {
            this.#failure = { step: this.#step, errorClass: classifyFailure(error) }
        }
        this.#settled = true
    }

    static start<U extends McpUser>(options: McpOptions<U>, prime: PrimeOptions<U>, catalog: ToolCatalog): Priming {
        return new Priming(async enter => {
            enter(PrimeStep.Auth)
            await primeAuth(options)
            enter(PrimeStep.Server)
            await primeServer(options, prime, { catalog, enter })
        })
    }
}

async function primeAuth(app: McpApp): Promise<void> {
    const signIn: SignIn = { ...CLOSED_SIGN_IN, app: { name: app.name, title: app.title } }
    const provider = new OAuthProvider<Bindings>({
        ...buildProviderOptions({ origin: PRIME_ORIGIN, api: REFUSING_API, signIn }),
        onError: ({ status, headers }) => new Response(null, { status, headers }),
    })
    const requests = PRIME_HEADERS.map(headers => new Request(PRIME_ORIGIN + MCP_PATH, { method: 'POST', headers }))
    const responses = await Promise.all(
        requests.map(request => askProvider(provider, { request, env: EMPTY_BINDINGS, context: DETACHED_CONTEXT })),
    )
    const unexpected = responses.find(({ status }) => status !== 401)
    if (unexpected) throw new PrimeError(`The OAuth provider answered the prime with ${unexpected.status}`)

    googleAccountSchema.parse(PRIME_ACCOUNT)
}

async function primeServer<U extends McpUser>(
    options: McpOptions<U>,
    prime: PrimeOptions<U>,
    { catalog, enter }: PrimeRun,
): Promise<void> {
    const context = openPrimeContext(options, prime)
    const log = new PrimeLog()
    const server = buildMcpServer(options, catalog, {
        context,
        trace: PRIME_TRACE,
        log,
        runTool: async ({ contract, tool }, input) => {
            const returned = await tool.run(input, context)
            return parseToolOutput(contract, returned)
        },
    })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    const client = new PrimeClient(clientSide)
    const ask = async (step: PrimeStep, params: Record<string, unknown>): Promise<void> => {
        enter(step)
        const answer = await client.ask(step, params)
        const succeeded = isSuccess(answer)
        if (!succeeded) throw new PrimeError(`The prime got no result for ${step}`, log.firstCause)
    }
    await server.connect(serverSide)
    await clientSide.start()
    try {
        await ask(PrimeStep.Initialize, INITIALIZE_PARAMS)
        await client.notify('notifications/initialized')
        await ask(PrimeStep.ListTools, {})
        const readTool = catalog.collectTools(context.container).find(({ contract }) => readsWithoutArguments(contract))
        if (readTool) await ask(PrimeStep.CallTool, { name: readTool.contract.name, arguments: {} })
    } finally {
        await server.close()
    }
}

function openPrimeContext<U extends McpUser>(options: McpOptions<U>, { module, env, user }: PrimeOptions<U>): McpContext {
    const values = [provide(ENV).useValue(env), provide(BACKGROUND).useValue(new BackgroundTasks())]
    const container = Container.create(module, { values })
    return buildUserContext(container, options, { user, request: undefined, now: new Date(0) })
}

function readsWithoutArguments({ kind, input }: ToolContract): boolean {
    return kind === ToolKind.Read && input.safeParse({}).success
}

function isSuccess(answer: JSONRPCMessage): boolean {
    return 'result' in answer && answer.result['isError'] !== true
}

function classifyFailure(error: unknown): string {
    return error instanceof PrimeError ? error.errorClass : describeError(error).errorClass
}

function waitForNextTask(): Promise<void> {
    return new Promise(resolve => {
        setTimeout(resolve, 0)
    })
}

class PrimeLog implements ToolLog {
    firstCause: string | undefined

    info(line: object): void {
        if ('outcome' in line && line.outcome === Outcome.Refused) this.firstCause ??= REFUSED_CLASS
    }

    error(line: object): void {
        if ('errorClass' in line) this.firstCause ??= String(line.errorClass)
    }
}

class PrimeClient {
    readonly #transport: InMemoryTransport
    readonly #answers = new Map<number, (message: JSONRPCMessage) => void>()
    #lastId = 0

    constructor(transport: InMemoryTransport) {
        this.#transport = transport
        // oxlint-disable-next-line unicorn/prefer-add-event-listener
        transport.onmessage = message => {
            if ('id' in message && typeof message.id === 'number') this.#answers.get(message.id)?.(message)
        }
    }

    async ask(method: string, params: Record<string, unknown>): Promise<JSONRPCMessage> {
        this.#lastId++
        const id = this.#lastId
        const answered = new Promise<JSONRPCMessage>(resolve => {
            this.#answers.set(id, resolve)
        })
        await this.#transport.send({ jsonrpc: '2.0', id, method, params })
        return answered
    }

    async notify(method: string): Promise<void> {
        await this.#transport.send({ jsonrpc: '2.0', method })
    }
}

class PrimeError extends Error {
    override readonly name = 'PrimeError'

    constructor(
        message: string,
        readonly errorClass = PRIME_ERROR_CLASS,
    ) {
        super(message)
    }
}
