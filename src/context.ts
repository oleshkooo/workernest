import { AsyncLocalStorage } from 'node:async_hooks'

import { Token, type Container } from './di'

export interface WaitUntil {
    waitUntil(promise: Promise<unknown>): void
}

export interface ServerContext {
    readonly container: Container
    readonly request: Request | undefined
}

export type Bindings = Readonly<Record<string, unknown>>

export const ENV: Token<Bindings> = new Token<Bindings>('ENV')

export const buildServerContext = (container: Container, request?: Request): ServerContext => ({
    container: container.scope(),
    request,
})

export class BackgroundTasks {
    readonly #storage = new AsyncLocalStorage<WaitUntil>()
    readonly #pending = new Set<Promise<void>>()
    readonly #errors: unknown[] = []

    run<T>(context: WaitUntil, task: () => T): T {
        return this.#storage.run(context, task)
    }

    waitUntil(promise: Promise<unknown>): void {
        const context = this.#storage.getStore()
        if (context) {
            context.waitUntil(promise)
            return
        }
        const tracked = promise
            .then(
                () => undefined,
                (error: unknown) => {
                    this.#errors.push(error)
                },
            )
            .finally(() => this.#pending.delete(tracked))
        this.#pending.add(tracked)
    }

    async settle(): Promise<void> {
        await this.#drain()
        const errors = this.#errors.splice(0)
        if (errors.length > 0) throw new AggregateError(errors, 'A background task failed')
    }

    async #drain(): Promise<void> {
        if (this.#pending.size === 0) return
        await Promise.all(this.#pending)
        await this.#drain()
    }
}

export const BACKGROUND: Token<BackgroundTasks> = new Token<BackgroundTasks>('BACKGROUND')
