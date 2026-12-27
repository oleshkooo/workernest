import type { Container } from './di'

export interface RouteHandlers<T> {
    readonly route: string
    readonly handlers: readonly (readonly [string, T])[]
}

export function collectHandlers<T>(container: Container, isHandler: (value: unknown) => value is T): readonly RouteHandlers<T>[] {
    const controllers = container.controllers()
    return listEntries(controllers).map(([route, controller]) => ({
        route,
        handlers: listEntries(controller).filter((entry): entry is [string, T] => isHandler(entry[1])),
    }))
}

function listEntries(value: unknown): [string, unknown][] {
    return typeof value === 'object' && value !== null ? Object.entries(value) : []
}
