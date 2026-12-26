import { OAuthProvider } from '@cloudflare/workers-oauth-provider'

import type { Bindings } from '../context'
import type { Container } from '../di'
import type { HttpServer, WorkerContext } from '../http'
import type { Pipeline } from '../lifecycle'
import { googleAccountSchema } from './auth/google'
import { askProvider, buildProviderOptions, type SignIn } from './auth/provider'
import { refuseTokenClient } from './auth/token'
import { ToolCatalog, type RoutedTool } from './catalog'
import { createMcpApi, type McpApi } from './handler'
import { REQUEST_LOG } from './log'
import type { McpContext, McpOptions, McpUser, SignInConfig, UserDirectory } from './options'
import { Priming } from './prime'
import { buildMcpServer } from './server'
import { parseToolOutput, type ToolOutput } from './tool'
import { traceRequest } from './trace'
import { buildUserContext } from './user-context'

interface McpWorkerParts {
    readonly container: Container
    readonly pipeline: Pipeline
    readonly priming: Priming | undefined
}

interface ToolRun {
    readonly input: Record<string, unknown>
    readonly base: McpContext
}

const CLIENT_DOCUMENTS_FLAG = 'global_fetch_strictly_public'

export function serveMcp<U extends McpUser>(options: McpOptions<U>): HttpServer {
    const catalog = new ToolCatalog(options.toolSchemas)
    const priming = options.prime && Priming.start(options, options.prime, catalog)
    return (container, pipeline) => {
        const worker = new McpWorker(options, catalog, { container, pipeline, priming })
        return (request, env, context) => worker.fetch(request, env, context)
    }
}

class McpWorker<U extends McpUser> {
    readonly #options: McpOptions<U>
    readonly #container: Container
    readonly #priming: Priming | undefined
    readonly #users: UserDirectory<U>
    readonly #signIn: SignIn
    readonly #api: McpApi
    readonly #providers = new Map<string, OAuthProvider<Bindings>>()
    #config: SignInConfig | undefined

    constructor(options: McpOptions<U>, catalog: ToolCatalog, { container, pipeline, priming }: McpWorkerParts) {
        checkCompatibilityFlags()
        this.#options = options
        this.#container = container
        this.#priming = priming
        const users: UserDirectory<U> = container.get(options.users)
        this.#users = users
        this.#signIn = {
            app: options,
            readConfig: () => this.#readConfig(),
            readAllowedClientIds: () => this.#readAllowedClientIds(),
            findUser: async account => users.findUser(account),
        }
        this.#api = createMcpApi({
            openContext: (request, props) => this.#openContext(request, props),
            openServer: (context, trace) =>
                buildMcpServer(options, catalog, {
                    context,
                    trace,
                    log: REQUEST_LOG,
                    runTool: (tool, input, base) => runTool(pipeline, tool, { input, base }),
                }),
            takePrimeResult: () => priming?.takeResult(),
        })
    }

    async fetch(request: Request, env: Bindings, context: WorkerContext): Promise<Response> {
        traceRequest(request)
        await this.#priming?.reportFailure()
        const refusal = await refuseTokenClient(request, this.#signIn.readAllowedClientIds)
        if (refusal) return refusal

        const { origin } = new URL(request.url)
        const provider = this.#openProvider(origin)
        return askProvider(provider, { request, env, context })
    }

    #readConfig(): SignInConfig {
        this.#config ??= this.#options.signIn(this.#container)
        return this.#config
    }

    #readAllowedClientIds(): readonly string[] {
        const allowedClientIds = this.#options.allowedClientIds(this.#container)
        const isList: boolean = Array.isArray(allowedClientIds)
        if (!isList) throw new TypeError('allowedClientIds must return an array')

        return allowedClientIds
    }

    #openProvider(origin: string): OAuthProvider<Bindings> {
        const known = this.#providers.get(origin)
        if (known) return known

        const options = buildProviderOptions({ origin, api: this.#api, signIn: this.#signIn })
        const provider = new OAuthProvider(options)
        this.#providers.set(origin, provider)
        return provider
    }

    async #openContext(request: Request, props: unknown): Promise<McpContext | undefined> {
        const user = await this.#findGrantUser(props)
        return user && buildUserContext(this.#container, this.#options, { user, request, now: new Date() })
    }

    async #findGrantUser(props: unknown): Promise<U | undefined> {
        const account = googleAccountSchema.safeParse(props)
        return account.success ? this.#users.findUser(account.data) : this.#users.findUserByOldGrant?.(props)
    }
}

async function runTool(
    pipeline: Pipeline,
    { route, contract, tool }: RoutedTool,
    { input, base }: ToolRun,
): Promise<ToolOutput<Record<string, unknown>>> {
    const path = [route, contract.name]
    const returned = await pipeline.run({ context: base, path, input }, context => tool.run(input, { ...base, ...context }))
    try {
        return parseToolOutput(contract, returned)
    } catch (error) {
        throw await pipeline.filterError(error, base, path)
    }
}

function checkCompatibilityFlags(): void {
    if (Cloudflare.compatibilityFlags[CLIENT_DOCUMENTS_FLAG] !== true) {
        throw new Error(`serveMcp needs the ${CLIENT_DOCUMENTS_FLAG} compatibility flag, or no client can sign in`)
    }
}
