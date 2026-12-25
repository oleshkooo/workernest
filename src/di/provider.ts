import {
    findKeyLifetime,
    listDeps,
    type Checked,
    type Injectable,
    type Key,
    type Lifetime,
    type Resolved,
    type ResolvedAll,
} from './token'

export type ProviderKind = 'class' | 'value' | 'factory' | 'existing'

export interface Provider<Kind extends ProviderKind = ProviderKind> {
    readonly kind: Kind
    readonly key: Key
    readonly lifetime: Lifetime
    readonly deps: () => readonly Key[]
    readonly create: (args: readonly unknown[]) => unknown
}

export interface FactoryOptions<K extends Key, D extends readonly Key[]> {
    readonly inject?: D
    readonly factory: (...deps: ResolvedAll<D>) => Resolved<K>
    readonly lifetime?: Lifetime
}

type AssignableKey<K extends Key, E extends Key> = Resolved<E> extends Resolved<K> ? E : never

export interface ProviderBuilder<K extends Key> {
    useValue(value: Resolved<K>): Provider<'value'>
    useClass<C extends Injectable & (new (...args: never[]) => Resolved<K>)>(injectable: C & Checked<C>): Provider<'class'>
    useFactory<const D extends readonly Key[] = readonly []>(options: FactoryOptions<K, D>): Provider<'factory'>
    useExisting<E extends Key>(existing: AssignableKey<K, E>): Provider<'existing'>
}

const construct = (injectable: Injectable, args: readonly unknown[]): unknown => {
    const instance: unknown = Reflect.construct(injectable, args)
    return instance
}

export const classProvider = (key: Key, injectable: Injectable): Provider<'class'> => ({
    kind: 'class',
    key,
    lifetime: injectable.lifetime ?? findKeyLifetime(key),
    deps: () => listDeps(injectable),
    create: args => construct(injectable, args),
})

export const valueProvider = (key: Key, value: unknown): Provider<'value'> => ({
    kind: 'value',
    key,
    lifetime: 'singleton',
    deps: () => [],
    create: () => value,
})

const callFactory = (factory: (...deps: never[]) => unknown, args: readonly unknown[]): unknown => {
    const result: unknown = Reflect.apply(factory, undefined, args)
    return result
}

export const provide = <K extends Key>(key: K): ProviderBuilder<K> => ({
    useValue: value => valueProvider(key, value),
    useClass: injectable => classProvider(key, injectable),
    useFactory: ({ inject = [], factory, lifetime = findKeyLifetime(key) }) => ({
        kind: 'factory',
        key,
        lifetime,
        deps: () => inject,
        create: args => callFactory(factory, args),
    }),
    useExisting: existing => ({
        kind: 'existing',
        key,
        lifetime: 'transient',
        deps: () => [existing],
        create: ([target]) => target,
    }),
})
