export type Lifetime = 'singleton' | 'scoped' | 'transient'

export interface TokenOptions {
    readonly lifetime?: Lifetime
}

export class Token<T> {
    declare readonly type: T
    readonly lifetime: Lifetime

    constructor(
        readonly name: string,
        options: TokenOptions = {},
    ) {
        this.lifetime = options.lifetime ?? 'singleton'
    }
}

type Constructor = abstract new (...args: never[]) => unknown

export type Key = Token<unknown> | Constructor

export type Resolved<K> = K extends Token<infer T> ? T : K extends abstract new (...args: never[]) => infer T ? T : never

export type ResolvedAll<D extends readonly unknown[]> = { -readonly [I in keyof D]: Resolved<D[I]> }

export type Deps = readonly Key[] | (() => readonly Key[])

export interface InjectableStatics {
    readonly deps?: Deps
    readonly lifetime?: Lifetime
}

export type Injectable = (new (...args: never[]) => unknown) & InjectableStatics

type DepsOf<K> = K extends { readonly deps: () => infer D } ? D : K extends { readonly deps: infer D } ? D : readonly []

type ParamsOf<K> = K extends abstract new (...args: infer A) => unknown ? A : never

export interface DepsMismatch<K> {
    readonly error: 'static deps do not match the constructor parameters'
    readonly deps: DepsOf<K> extends infer D extends readonly unknown[] ? ResolvedAll<D> : never
    readonly constructor: ParamsOf<K>
}

export type Checked<K> = K extends abstract new (...args: never[]) => unknown
    ? DepsOf<K> extends infer D extends readonly unknown[]
        ? [ResolvedAll<D>] extends [ParamsOf<K>]
            ? K
            : DepsMismatch<K>
        : DepsMismatch<K>
    : K

export const keyName = (key: Key): string => (key instanceof Token ? key.name : key.name || 'anonymous class')
export const findKeyLifetime = (key: Key): Lifetime => (key instanceof Token ? key.lifetime : 'singleton')
export const listDeps = (injectable: InjectableStatics): readonly Key[] => {
    const deps = injectable.deps ?? []
    return typeof deps === 'function' ? deps() : deps
}
