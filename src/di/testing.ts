import { Container, type ContainerOptions } from './container'
import { defineModule, type ImportedControllers, type Module } from './module'
import { valueProvider, type Provider } from './provider'
import type { Key, Resolved } from './token'

export interface TestingModuleOptions<I extends readonly Module[]> {
    readonly imports: I
    readonly values?: readonly Provider<'value'>[]
}

export class TestingModuleBuilder<Controllers> {
    readonly #root: Module<Controllers>
    readonly #values: readonly Provider<'value'>[]
    readonly #overrides: Provider[] = []

    constructor(root: Module<Controllers>, values: readonly Provider<'value'>[]) {
        this.#root = root
        this.#values = values
    }

    override<K extends Key>(key: K, fake: Partial<Resolved<K>>): this {
        this.#overrides.push(valueProvider(key, fake))
        return this
    }

    overrideProvider(provider: Provider): this {
        this.#overrides.push(provider)
        return this
    }

    compile(): Container<Controllers> {
        const options: ContainerOptions = { values: this.#values, overrides: this.#overrides }
        return Container.create(this.#root, options)
    }
}

export const createTestingModule = <const I extends readonly Module[]>(
    options: TestingModuleOptions<I>,
): TestingModuleBuilder<ImportedControllers<I>> =>
    new TestingModuleBuilder(defineModule('testing', { imports: options.imports }), options.values ?? [])
