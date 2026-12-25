import {
    createProcedureClient,
    createRouterClient,
    ORPCError,
    Procedure,
    type InferRouterInitialContext,
    type RouterClient,
} from '@orpc/server'

import { BACKGROUND, BackgroundTasks, buildServerContext, ENV, type Bindings, type ServerContext } from '../context'
import { provide, type Container, type ImportedControllers, type Key, type Module, type Resolved } from '../di'
import { createTestingModule as createDiTestingModule, type TestingModuleBuilder } from '../di/testing'
import { Pipeline, type Lifecycle } from '../lifecycle'
import { buildProcedureInterceptor, type ProcedureInterceptor } from './procedures'
import { buildRouter, type RouterOf } from './router'

export interface ServerTestingOptions<I extends readonly Module[], C extends ServerContext> extends Lifecycle<C> {
    readonly imports: I
    readonly env?: Bindings
}

type ExtraContext<Controllers> = Omit<InferRouterInitialContext<RouterOf<Controllers>>, keyof ServerContext>

const isDenial = (error: unknown): boolean =>
    error instanceof ORPCError && (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN')

export class TestingApp<Controllers> {
    readonly container: Container<Controllers>
    readonly #background: BackgroundTasks
    readonly #interceptProcedure: ProcedureInterceptor

    constructor(container: Container<Controllers>, background: BackgroundTasks, pipeline: Pipeline) {
        this.container = container
        this.#background = background
        this.#interceptProcedure = buildProcedureInterceptor(pipeline)
    }

    caller(extra?: Partial<ExtraContext<Controllers>>): RouterClient<RouterOf<Controllers>>
    caller(extra: object = {}): unknown {
        return createRouterClient(buildRouter(this.container), {
            context: () => ({ ...buildServerContext(this.container), ...extra }),
            interceptors: [this.#interceptProcedure],
        })
    }

    async findPublicProcedures(): Promise<readonly string[]> {
        const procedures = Object.entries(buildRouter(this.container)).flatMap(([route, routeProcedures]) =>
            Object.entries(routeProcedures).map(([name, procedure]) => ({ path: [route, name], procedure })),
        )
        const checks = procedures.map(async ({ path, procedure }) => {
            const unhandled = new Procedure({ ...procedure['~orpc'], handler: () => undefined })
            const client = createProcedureClient(unhandled, {
                context: buildServerContext(this.container),
                path,
                interceptors: [this.#interceptProcedure],
            })
            const denied = await client({}).then(
                () => false,
                (error: unknown) => isDenial(error),
            )
            return denied ? [] : [path.join('.')]
        })
        return (await Promise.all(checks)).flat().toSorted()
    }

    settle(): Promise<void> {
        return this.#background.settle()
    }
}

export class ServerTestingModuleBuilder<Controllers, C extends ServerContext> {
    readonly #builder: TestingModuleBuilder<Controllers>
    readonly #options: ServerTestingOptions<readonly Module[], C>
    readonly #background: BackgroundTasks

    constructor(
        builder: TestingModuleBuilder<Controllers>,
        options: ServerTestingOptions<readonly Module[], C>,
        background: BackgroundTasks,
    ) {
        this.#builder = builder
        this.#options = options
        this.#background = background
    }

    override<K extends Key>(key: K, fake: Partial<Resolved<K>>): this {
        this.#builder.override(key, fake)
        return this
    }

    compile(): TestingApp<Controllers> {
        const container = this.#builder.compile()
        return new TestingApp(container, this.#background, new Pipeline(container, this.#options))
    }
}

export const createTestingModule = <const I extends readonly Module[], C extends ServerContext = ServerContext>(
    options: ServerTestingOptions<I, C>,
): ServerTestingModuleBuilder<ImportedControllers<I>, C> => {
    const background = new BackgroundTasks()
    const values = [provide(ENV).useValue(options.env ?? {}), provide(BACKGROUND).useValue(background)]
    return new ServerTestingModuleBuilder(createDiTestingModule({ imports: options.imports, values }), options, background)
}
