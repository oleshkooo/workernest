import { isProcedure, type AnyProcedure } from '@orpc/server'

import type { Container } from '../di'

type ProceduresOf<T> = { readonly [K in keyof T as T[K] extends AnyProcedure ? K : never]: T[K] }

export type RouterOf<Controllers> = { readonly [Route in keyof Controllers]: ProceduresOf<Controllers[Route]> }

type AnyRouter = Readonly<Record<string, Readonly<Record<string, AnyProcedure>>>>

const collectProcedures = (controller: unknown): Readonly<Record<string, AnyProcedure>> => {
    const procedures: Record<string, AnyProcedure> = {}
    if (typeof controller !== 'object' || controller === null) return procedures
    for (const [name, value] of Object.entries(controller)) if (isProcedure(value)) procedures[name] = value
    return procedures
}

export const buildRouter = (container: Container): AnyRouter => {
    const controllers = container.controllers()
    if (typeof controllers !== 'object' || controllers === null) return {}
    return Object.fromEntries(Object.entries(controllers).map(([route, controller]) => [route, collectProcedures(controller)]))
}
