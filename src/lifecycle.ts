import type { ServerContext } from './context'
import type { Container, Injectable, Key, Resolved } from './di'
import { ForbiddenError } from './errors'

export interface ExecutionContext<C extends ServerContext = ServerContext> {
    readonly context: C
    readonly path: readonly string[]
    readonly input: unknown
}

export interface CanActivate<C extends ServerContext = ServerContext> {
    canActivate(execution: ExecutionContext<C>): boolean | Promise<boolean>
}

export type CallHandler = () => Promise<unknown>

export interface Interceptor<C extends ServerContext = ServerContext> {
    intercept(execution: ExecutionContext<C>, next: CallHandler): Promise<unknown>
}

export interface ArgumentsHost<C extends ServerContext = ServerContext> {
    readonly context: C
    readonly path: readonly string[]
}

export interface ExceptionFilter<C extends ServerContext = ServerContext> {
    catch(error: unknown, host: ArgumentsHost<C>): void | Promise<void>
}

type InjectableOf<T> = Injectable & (abstract new (...args: never[]) => T)

export type GuardClass<C extends ServerContext = ServerContext> = InjectableOf<CanActivate<C>>
export type InterceptorClass<C extends ServerContext = ServerContext> = InjectableOf<Interceptor<C>>
export type FilterClass<C extends ServerContext = ServerContext> = InjectableOf<ExceptionFilter<C>>

export interface Lifecycle<C extends ServerContext = ServerContext> {
    readonly context?: (base: ServerContext) => C
    readonly guards?: readonly GuardClass<C>[]
    readonly interceptors?: readonly InterceptorClass<C>[]
    readonly filters?: readonly FilterClass<C>[]
}

export const activateGuards = async <C extends ServerContext>(
    guards: readonly CanActivate<C>[],
    execution: ExecutionContext<C>,
): Promise<void> => {
    await guards.reduce(async (previous: Promise<void>, guard) => {
        await previous
        if (!(await guard.canActivate(execution))) throw new ForbiddenError()
    }, Promise.resolve())
}

export class Pipeline {
    readonly #lifecycle: Lifecycle
    readonly #guards: readonly CanActivate[]
    readonly #interceptors: readonly Interceptor[]
    readonly #filters: readonly ExceptionFilter[]

    constructor(container: Container, lifecycle: Lifecycle) {
        this.#lifecycle = lifecycle
        this.#guards = Pipeline.#resolveAll(container, lifecycle.guards)
        this.#interceptors = Pipeline.#resolveAll(container, lifecycle.interceptors)
        this.#filters = Pipeline.#resolveAll(container, lifecycle.filters)
    }

    async run(
        { context: base, path, input }: ExecutionContext,
        handler: (context: ServerContext) => Promise<unknown>,
    ): Promise<unknown> {
        const context = this.#extendContext(base)
        const execution: ExecutionContext = { context, path, input }
        try {
            await activateGuards(this.#guards, execution)
            return await this.#intercept(execution, () => handler(context))
        } catch (error) {
            throw await this.#applyFilters(error, { context, path })
        }
    }

    filterError(thrown: unknown, base: ServerContext, path: readonly string[]): Promise<unknown> {
        const context = this.#extendContext(base)
        return this.#applyFilters(thrown, { context, path })
    }

    #extendContext(base: ServerContext): ServerContext {
        return this.#lifecycle.context?.(base) ?? base
    }

    #intercept(execution: ExecutionContext, handler: CallHandler): Promise<unknown> {
        const run = this.#interceptors.reduceRight<CallHandler>(
            (next, interceptor) => () => interceptor.intercept(execution, next),
            handler,
        )
        return run()
    }

    #applyFilters(thrown: unknown, host: ArgumentsHost): Promise<unknown> {
        return this.#filters.reduce(async (previous: Promise<unknown>, exceptionFilter) => {
            const current = await previous
            try {
                // oxlint-disable-next-line promise/valid-params
                await exceptionFilter.catch(current, host)
                return current
            } catch (replaced) {
                return replaced
            }
        }, Promise.resolve(thrown))
    }

    static #resolveAll<K extends Key>(container: Container, keys: readonly K[] = []): Resolved<K>[] {
        return keys.map(key => container.get(key))
    }
}
