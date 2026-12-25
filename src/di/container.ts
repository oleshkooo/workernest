import { describeKey, DiError, isScopeToken } from './errors'
import { buildGraph, type Graph, type GraphOptions } from './graph'
import type { Module } from './module'
import type { Provider } from './provider'
import type { Key, Resolved } from './token'

export type ContainerOptions = GraphOptions

export class Container<Controllers = unknown> {
    readonly #graph: Graph
    readonly #parent: Container<Controllers> | undefined
    readonly #values: ReadonlyMap<Key, Provider<'value'>>
    readonly #instances = new Map<Key, unknown>()

    private constructor(graph: Graph, parent: Container<Controllers> | undefined, values: ReadonlyMap<Key, Provider<'value'>>) {
        this.#graph = graph
        this.#parent = parent
        this.#values = values
    }

    static create<C>(root: Module<C>, options: ContainerOptions = {}): Container<C> {
        const graph = buildGraph(root, options)
        return new Container<C>(graph, undefined, graph.values)
    }

    scope(...values: readonly Provider<'value'>[]): Container<Controllers> {
        for (const value of values) {
            if (this.#graph.providers.has(value.key))
                throw new DiError(`${describeKey(value.key)} is a module provider, not a scope value`)
        }
        return new Container(this.#graph, this, new Map(values.map(value => [value.key, value])))
    }

    get<K extends Key>(key: K): Resolved<K>
    get(key: Key): unknown {
        return this.#resolve(key)
    }

    controllers(): Controllers
    controllers(): unknown {
        return Object.fromEntries(this.#graph.controllers.map(([route, provider]) => [route, this.#resolve(provider.key)]))
    }

    #root(): Container<Controllers> {
        return this.#parent ? this.#parent.#root() : this
    }

    #value(key: Key): Provider<'value'> | undefined {
        return this.#values.get(key) ?? (this.#parent ? this.#parent.#value(key) : undefined)
    }

    #resolve(key: Key): unknown {
        const value = this.#value(key)
        if (value) return value.create([])
        const provider = this.#graph.providers.get(key)
        if (!provider) {
            if (isScopeToken(key)) throw new DiError(`${describeKey(key)} is not provided in this scope`)
            throw new DiError(`No provider for ${describeKey(key)}`)
        }
        if (provider.lifetime === 'singleton') return this.#root().#cached(provider)
        if (provider.lifetime === 'transient') return this.#create(provider)
        if (!this.#parent) throw new DiError(`${describeKey(key)} is request-scoped: resolve it from container.scope()`)
        return this.#cached(provider)
    }

    #cached(provider: Provider): unknown {
        if (this.#instances.has(provider.key)) return this.#instances.get(provider.key)
        const instance = this.#create(provider)
        this.#instances.set(provider.key, instance)
        return instance
    }

    #create(provider: Provider): unknown {
        return provider.create(provider.deps().map(dep => this.#resolve(dep)))
    }
}

export const createContainer = <C>(root: Module<C>, options?: ContainerOptions): Container<C> => Container.create(root, options)
