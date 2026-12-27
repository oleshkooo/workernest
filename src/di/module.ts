import { classProvider, type Provider } from './provider'
import type { Checked, Injectable, Key, Resolved } from './token'

export type ControllerMap = Readonly<Record<string, Injectable>>

export type ControllerInstances<C extends ControllerMap> = string extends keyof C
    ? unknown
    : { readonly [N in keyof C]: Resolved<C[N]> }

export class Module<Controllers = unknown> {
    declare readonly controllerTypes: Controllers

    constructor(
        readonly name: string,
        readonly global: boolean,
        readonly imports: readonly Module[],
        readonly providers: readonly Provider[],
        readonly controllers: readonly (readonly [string, Provider<'class'>])[],
        readonly exports: readonly (Key | Module)[],
    ) {}
}

export type ProviderInput = Provider | Injectable

type ValidProvider<P> = P extends Provider ? P : Checked<P>

export type ImportedControllers<I extends readonly Module[]> = I extends readonly [
    infer Head extends Module,
    ...infer Rest extends readonly Module[],
]
    ? Head['controllerTypes'] & ImportedControllers<Rest>
    : unknown

export interface ModuleOptions<P extends readonly ProviderInput[], C extends ControllerMap, I extends readonly Module[]> {
    readonly global?: boolean
    readonly imports?: I
    readonly providers?: P & { readonly [N in keyof P]: ValidProvider<P[N]> }
    readonly controllers?: C & { readonly [N in keyof C]: Checked<C[N]> }
    readonly exports?: readonly (Key | Module)[]
}

const toProvider = (input: ProviderInput): Provider => ('kind' in input ? input : classProvider(input, input))
export const defineModule = <
    const P extends readonly ProviderInput[] = readonly [],
    const C extends ControllerMap = ControllerMap,
    const I extends readonly Module[] = readonly [],
>(
    name: string,
    options: ModuleOptions<P, C, I>,
): Module<ControllerInstances<C> & ImportedControllers<I>> => {
    const providers: readonly ProviderInput[] = options.providers ?? []
    const controllers: ControllerMap = options.controllers ?? {}
    return new Module(
        name,
        options.global ?? false,
        options.imports ?? [],
        providers.map(input => toProvider(input)),
        Object.entries(controllers).map(([route, injectable]) => [route, classProvider(injectable, injectable)] as const),
        options.exports ?? [],
    )
}
