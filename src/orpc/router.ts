import { isProcedure, type AnyProcedure } from '@orpc/server'

import { collectHandlers } from '../controllers'
import type { Container } from '../di'

type ProceduresOf<T> = { readonly [K in keyof T as T[K] extends AnyProcedure ? K : never]: T[K] }

export type RouterOf<Controllers> = { readonly [Route in keyof Controllers]: ProceduresOf<Controllers[Route]> }

type AnyRouter = Readonly<Record<string, Readonly<Record<string, AnyProcedure>>>>

export const buildRouter = (container: Container): AnyRouter => {
    const routes = collectHandlers(container, value => isProcedure(value))
    return Object.fromEntries(routes.map(({ route, handlers }) => [route, Object.fromEntries(handlers)]))
}
