import type { Bindings, ServerContext } from './context'
import type { Module } from './di'
import type { WorkerContext } from './http'
import { Isolate, type AppOptions } from './isolate'

export interface ScheduledEvent {
    readonly cron: string
}

export interface QueueEvent {
    readonly queue: string
}

export interface App {
    fetch(request: Request, env: Bindings, context: WorkerContext): Promise<Response>
    scheduled(event: ScheduledEvent, env: Bindings, context: WorkerContext): Promise<void>
    queue(event: QueueEvent, env: Bindings, context: WorkerContext): Promise<void>
}

export function createApp(root: Module, options?: AppOptions): App
export function createApp<C extends ServerContext>(
    root: Module,
    options: AppOptions<C> & { readonly context: (base: ServerContext) => C },
): App
export function createApp(root: Module, options: AppOptions = {}): App {
    let current: Isolate | undefined
    const openIsolate = (env: Bindings): Isolate => {
        if (!current?.hasSameBindings(env)) current = new Isolate(root, options, env)
        return current
    }
    return {
        fetch: async (request, env, context) => {
            const isolate: Isolate = openIsolate(env)
            return isolate.fetch(request, env, context)
        },
        scheduled: async (event, env, context) => {
            const isolate: Isolate = openIsolate(env)
            await isolate.runJobs(event.cron, context)
        },
        queue: async (event, env, context) => {
            const isolate: Isolate = openIsolate(env)
            await isolate.consumeQueue(event.queue, context)
        },
    }
}
