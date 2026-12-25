import { OpenAPIHandler } from '@orpc/openapi/fetch'
import { ORPCError } from '@orpc/server'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { requestId } from 'hono/request-id'
import { routePath } from 'hono/route'
import { secureHeaders } from 'hono/secure-headers'

import { buildServerContext, type ServerContext } from '../context'
import type { Container } from '../di'
import { ForbiddenError, PayloadTooLargeError } from '../errors'
import type { HttpServer } from '../http'
import type { Pipeline } from '../lifecycle'
import { toHttpError, toOrpcError } from './errors'
import { buildProcedureInterceptor } from './procedures'
import { buildRouter } from './router'

type CorsOptions = NonNullable<Parameters<typeof cors>[0]>

export interface ProcedureServerOptions {
    readonly maxBodyBytes?: number
    readonly cors?: (container: Container) => CorsOptions
    readonly routes?: (app: Hono, container: Container) => void
}

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS'])
const DEFAULT_MAX_BODY_BYTES = 16 * 1024 * 1024

export function serveProcedures(options: ProcedureServerOptions = {}): HttpServer {
    return (container, pipeline) => {
        const hono = buildHono(container, pipeline, options)
        return (request, env, context) => hono.fetch(request, env, context)
    }
}

const isForeignMutation = (c: Context): boolean => {
    const origin = c.req.header('origin')
    if (origin === undefined || SAFE_METHODS.has(c.req.method)) return false
    const isAllowedByCors = c.res.headers.has('access-control-allow-origin')
    return !isAllowedByCors && origin !== new URL(c.req.url).origin
}

const refuseForeignMutations: MiddlewareHandler = async (c, next) => {
    if (isForeignMutation(c)) throw new ForbiddenError()
    await next()
}

const refuseBodiesOver = (maxSize: number): MiddlewareHandler =>
    bodyLimit({
        maxSize,
        onError: () => {
            throw new PayloadTooLargeError()
        },
    })

const answerError = (error: unknown): Response => {
    const converted = toOrpcError(error)
    const known = converted instanceof ORPCError ? converted : new ORPCError('INTERNAL_SERVER_ERROR')
    return Response.json(known.toJSON(), { status: known.status })
}

const buildHono = (container: Container, pipeline: Pipeline, options: ProcedureServerOptions): Hono => {
    const router = buildRouter(container)
    const interceptProcedure = buildProcedureInterceptor(pipeline)
    const handler = new OpenAPIHandler<ServerContext>(router, {
        clientInterceptors: [interceptProcedure],
    })
    const hono = new Hono()
    hono.onError(async (error, c) => {
        const base = buildServerContext(container, c.req.raw)
        const thrown = toHttpError(error)
        const filtered = await pipeline.filterError(thrown, base, ['route', routePath(c)])
        return answerError(filtered)
    })
    hono.use(requestId())
    hono.use(secureHeaders({ overwrite: false }))
    if (options.cors) hono.use(cors(options.cors(container)))
    hono.use(refuseForeignMutations)
    hono.use(refuseBodiesOver(options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES))
    options.routes?.(hono, container)
    hono.use(async (c, next) => {
        const base = buildServerContext(container, c.req.raw)
        const { matched, response } = await handler.handle(c.req.raw, { context: base })
        if (matched) return c.newResponse(response.body, response)
        return next()
    })
    return hono
}
