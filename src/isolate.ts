import {
    BACKGROUND,
    BackgroundTasks,
    buildServerContext,
    ENV,
    type Bindings,
    type ServerContext,
    type WaitUntil,
} from './context'
import { Container, provide, type Module } from './di'
import { collectProviderClasses, isJobClass, isQueueConsumerClass, type JobClass, type QueueConsumerClass } from './events'
import { serveNothing, type HttpServer, type RequestHandler, type WorkerContext } from './http'
import { Pipeline, type Lifecycle } from './lifecycle'

export interface AppOptions<C extends ServerContext = ServerContext> extends Lifecycle<C> {
    readonly http?: HttpServer
}

export class Isolate {
    readonly #env: Bindings
    readonly #container: Container
    readonly #background = new BackgroundTasks()
    readonly #pipeline: Pipeline
    readonly #handleRequest: RequestHandler
    readonly #jobs: readonly JobClass[]
    readonly #consumers: readonly QueueConsumerClass[]

    constructor(root: Module, options: AppOptions, env: Bindings) {
        const values = [provide(ENV).useValue(env), provide(BACKGROUND).useValue(this.#background)]
        this.#env = env
        this.#container = Container.create(root, { values })
        this.#pipeline = new Pipeline(this.#container, options)
        const buildHandler = options.http ?? serveNothing
        this.#handleRequest = buildHandler(this.#container, this.#pipeline)
        this.#jobs = collectProviderClasses(root, isJobClass)
        this.#consumers = collectProviderClasses(root, isQueueConsumerClass)
    }

    hasSameBindings(env: Bindings): boolean {
        const names = Object.keys(env)
        return names.length === Object.keys(this.#env).length && names.every(name => Object.is(this.#env[name], env[name]))
    }

    fetch(request: Request, env: Bindings, context: WorkerContext): Response | Promise<Response> {
        return this.#background.run(context, () => this.#handleRequest(request, env, context))
    }

    async runJobs(cron: string, context: WaitUntil): Promise<void> {
        const due = this.#jobs.filter(job => job.cron === cron)
        const runs = due.map(job => this.#run(context, ['cron', job.name], () => this.#container.get(job).run()))
        const results = await Promise.allSettled(runs)
        const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
        if (failure) throw failure.reason
    }

    async consumeQueue(queue: string, context: WaitUntil): Promise<void> {
        const consumer = this.#consumers.find(candidate => candidate.queue === queue)
        if (!consumer) throw new Error(`No provider consumes the queue ${queue}`)
        await this.#run(context, ['queue', consumer.name], () => this.#container.get(consumer).consume())
    }

    #run(context: WaitUntil, path: readonly string[], task: () => void | Promise<void>): Promise<void> {
        return this.#background.run(context, async () => {
            try {
                await task()
            } catch (error) {
                throw await this.#pipeline.filterError(error, buildServerContext(this.#container), path)
            }
        })
    }
}
