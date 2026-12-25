import { OAuthProvider } from '@cloudflare/workers-oauth-provider'

import type { Bindings } from '../context'
import type { Container } from '../di'
import type { HttpServer, WorkerContext } from '../http'
import type { Pipeline } from '../lifecycle'
import { googleAccountSchema } from './auth/google'
import { askProvider, buildProviderOptions, type SignIn } from './auth/provider'
import { refuseTokenClient } from './auth/token'
import { ToolCatalog } from './catalog'
import { createMcpApi, type McpApi } from './handler'
import { REQUEST_LOG } from './log'
import type { McpContext, McpOptions, McpUser, UserDirectory } from './options'
import { Priming } from './prime'
import { buildMcpServer } from './server'
import { traceRequest } from './trace'
import { buildUserContext } from './user-context'

interface McpWorkerParts {
    readonly container: Container
    readonly pipeline: Pipeline
    readonly priming: Priming | undefined
}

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

    constructor(options: McpOptions<U>, catalog: ToolCatalog, { container, pipeline, priming }: McpWorkerParts) {
        this.#options = options
        this.#container = container
        this.#priming = priming
        const users: UserDirectory<U> = container.get(options.users)
        this.#users = users
        this.#signIn = {
            app: options,
            config: options.signIn(container),
            findUser: async account => users.findUser(account),
        }
        this.#api = createMcpApi({
            openContext: (request, props) => this.#openContext(request, props),
            openServer: (context, trace) =>
                buildMcpServer(options, catalog, {
                    context,
                    trace,
                    log: REQUEST_LOG,
                    runTool: ({ route, contract, tool }, input, base) =>
                        pipeline.run({ context: base, path: [route, contract.name], input }, () => tool.run(input, base)),
                }),
            takePrimeResult: () => priming?.takeResult(),
        })
    }

    async fetch(request: Request, env: Bindings, context: WorkerContext): Promise<Response> {
        traceRequest(request)
        await this.#priming?.reportFailure()
        const refusal = await refuseTokenClient(request, this.#signIn.config.allowedClientIds)
        if (refusal) return refusal

        const { origin } = new URL(request.url)
        const provider = this.#openProvider(origin)
        return askProvider(provider, request, env, context)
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
