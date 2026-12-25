import type { Bindings, WaitUntil } from './context'
import type { Container } from './di'
import type { Pipeline } from './lifecycle'

export interface WorkerContext extends WaitUntil {
    readonly props: unknown
    passThroughOnException(): void
}

export type RequestHandler = (request: Request, env: Bindings, context: WorkerContext) => Response | Promise<Response>

export type HttpServer = (container: Container, pipeline: Pipeline) => RequestHandler

export function serveNothing(): RequestHandler {
    return () => new Response(null, { status: 404 })
}
