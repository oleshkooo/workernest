import { describeKey, DiError, isScopeToken } from './errors'
import { Module } from './module'
import type { Provider } from './provider'
import { keyName, type Key } from './token'

export interface GraphOptions {
    readonly values?: readonly Provider<'value'>[]
    readonly overrides?: readonly Provider[]
}

export interface Graph {
    readonly providers: ReadonlyMap<Key, Provider>
    readonly values: ReadonlyMap<Key, Provider<'value'>>
    readonly controllers: readonly (readonly [string, Provider<'class'>])[]
}

export const collectModules = (root: Module): readonly Module[] => {
    const seen = new Set<Module>()
    const visit = (module: Module): void => {
        if (seen.has(module)) return
        seen.add(module)
        module.imports.forEach(imported => visit(imported))
    }
    visit(root)
    return [...seen]
}

class Registry implements Graph {
    readonly modules: readonly Module[]
    readonly providers = new Map<Key, Provider>()
    readonly owners = new Map<Key, Module>()
    readonly values = new Map<Key, Provider<'value'>>()
    readonly controllers: (readonly [string, Provider<'class'>])[] = []
    readonly #routes = new Map<string, Module>()

    constructor(root: Module, options: GraphOptions) {
        this.modules = collectModules(root)
        this.modules.forEach(module => this.#addModule(module))
        options.values?.forEach(value => this.#addValue(value))
        options.overrides?.forEach(provider => this.#override(provider))
    }

    #addModule(module: Module): void {
        module.providers.forEach(provider => this.#addProvider(module, provider))
        for (const [route, provider] of module.controllers) this.#addController(module, route, provider)
    }

    #addValue(value: Provider<'value'>): void {
        if (this.providers.has(value.key))
            throw new DiError(`${describeKey(value.key)} is a container value and a module provider`)
        this.values.set(value.key, value)
    }

    #override(provider: Provider): void {
        if (this.providers.has(provider.key)) {
            this.providers.set(provider.key, provider)
            return
        }
        if (!this.values.has(provider.key))
            throw new DiError(`Cannot override ${describeKey(provider.key)}: no module provides it`)
        if (provider.kind !== 'value') {
            throw new DiError(`Container value ${describeKey(provider.key)} can only be overridden by a value`)
        }
        this.values.set(provider.key, { ...provider, kind: 'value' })
    }

    #addProvider(module: Module, provider: Provider): void {
        const owner = this.owners.get(provider.key)
        if (owner) throw new DiError(`${describeKey(provider.key)} is provided by both "${owner.name}" and "${module.name}"`)
        this.owners.set(provider.key, module)
        this.providers.set(provider.key, provider)
    }

    #addController(module: Module, route: string, provider: Provider<'class'>): void {
        const owner = this.#routes.get(route)
        if (owner) throw new DiError(`Controller route "${route}" is declared in both "${owner.name}" and "${module.name}"`)
        this.#routes.set(route, module)
        this.#addProvider(module, provider)
        this.controllers.push([route, provider])
    }
}

class Visibility {
    readonly #registry: Registry
    readonly #exported = new Map<Module, ReadonlySet<Key>>()
    readonly #globals = new Set<Key>()

    constructor(registry: Registry) {
        this.#registry = registry
        for (const module of registry.modules) {
            const exported = this.collectExports(module)
            if (module.global) exported.forEach(key => this.#globals.add(key))
        }
    }

    collectExports(module: Module): ReadonlySet<Key> {
        const known = this.#exported.get(module)
        if (known) return known
        const keys = new Set<Key>()
        this.#exported.set(module, keys)
        for (const entry of module.exports) {
            if (entry instanceof Module) this.#reexport(module, entry, keys)
            else this.#export(module, entry, keys)
        }
        return keys
    }

    check(module: Module): void {
        const visible = this.#imported(module)
        this.#globals.forEach(key => visible.add(key))
        for (const [key, owner] of this.#registry.owners) {
            if (owner !== module) continue
            for (const dep of this.#registry.providers.get(key)?.deps() ?? []) this.#checkDep(module, visible, key, dep)
        }
    }

    #checkDep(module: Module, visible: ReadonlySet<Key>, key: Key, dep: Key): void {
        const { owners, values } = this.#registry
        if (owners.get(dep) === module || visible.has(dep) || values.has(dep)) return
        if (isScopeToken(dep) && !owners.has(dep)) return
        const hint = owners.has(dep)
            ? `"${module.name}" must import a module that exports it`
            : 'no module provides it and it is not a container value'
        throw new DiError(`${describeKey(key)} in module "${module.name}" needs ${describeKey(dep)}, but ${hint}`)
    }

    #imported(module: Module): Set<Key> {
        const keys = new Set<Key>()
        for (const dependency of module.imports) this.collectExports(dependency).forEach(key => keys.add(key))
        return keys
    }

    #reexport(module: Module, entry: Module, keys: Set<Key>): void {
        if (!module.imports.includes(entry)) {
            throw new DiError(`Module "${module.name}" re-exports module "${entry.name}" without importing it`)
        }
        this.collectExports(entry).forEach(key => keys.add(key))
    }

    #export(module: Module, entry: Key, keys: Set<Key>): void {
        if (this.#registry.owners.get(entry) !== module && !this.#imported(module).has(entry)) {
            throw new DiError(`Module "${module.name}" exports ${describeKey(entry)}, which it neither provides nor imports`)
        }
        keys.add(entry)
    }
}

class LifetimeCheck {
    readonly #graph: Graph
    readonly #needsScope = new Map<Key, boolean>()
    readonly #visiting = new Set<Key>()

    constructor(graph: Graph) {
        this.#graph = graph
    }

    run(): void {
        for (const key of this.#graph.providers.keys()) this.#walk(key, [])
    }

    #walk(key: Key, path: readonly Key[]): boolean {
        const provider = this.#graph.providers.get(key)
        if (!provider) return !this.#graph.values.has(key) && isScopeToken(key)
        const known = this.#needsScope.get(key)
        if (known !== undefined) return known
        if (this.#visiting.has(key)) throw new DiError(`Circular dependency: ${[...path, key].map(keyName).join(' -> ')}`)
        this.#visiting.add(key)
        const scoped = provider
            .deps()
            .reduce((needs, dep) => this.#dep(provider, dep, [...path, key]) || needs, provider.lifetime === 'scoped')
        this.#visiting.delete(key)
        this.#needsScope.set(key, scoped)
        return scoped
    }

    #dep(provider: Provider, dep: Key, path: readonly Key[]): boolean {
        if (!this.#walk(dep, path)) return false
        if (provider.lifetime === 'singleton') {
            throw new DiError(
                `Singleton ${describeKey(provider.key)} depends on request-scoped ${describeKey(dep)}; make it scoped or transient`,
            )
        }
        return true
    }
}

export const buildGraph = (root: Module, options: GraphOptions): Graph => {
    const registry = new Registry(root, options)
    const visibility = new Visibility(registry)
    registry.modules.forEach(module => visibility.check(module))
    new LifetimeCheck(registry).run()
    return registry
}
