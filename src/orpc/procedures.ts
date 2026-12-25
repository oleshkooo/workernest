import { os } from '@orpc/server'
import type { StandardHandlerOptions } from '@orpc/server/standard'

import type { ServerContext } from '../context'
import { activateGuards, type GuardClass, type Pipeline } from '../lifecycle'
import { toHttpError, toOrpcError } from './errors'

export type ProcedureInterceptor = NonNullable<StandardHandlerOptions<ServerContext>['clientInterceptors']>[number]

export function buildProcedureInterceptor(pipeline: Pipeline): ProcedureInterceptor {
    return async options => {
        const { context: base, path, input } = options
        try {
            return await pipeline.run({ context: base, path, input }, async context => {
                try {
                    return await options.next({ ...options, context })
                } catch (error) {
                    throw toHttpError(error)
                }
            })
        } catch (error) {
            throw toOrpcError(error)
        }
    }
}

export const useGuard = <C extends ServerContext>(guard: GuardClass<C>) =>
    os.$context<C>().middleware(async ({ context, path, next }, input) => {
        await activateGuards([context.container.get(guard)], { context, path, input })
        return next()
    })
