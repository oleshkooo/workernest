import { describe, expect, it } from 'vite-plus/test'

import { createContainer } from './container'
import { DiError } from './errors'
import { defineModule } from './module'
import { provide } from './provider'
import { Token } from './token'

interface Env {
    readonly greeting: string
}

const ENV = new Token<Env>('ENV')
const REQUEST_ID = new Token<string>('REQUEST_ID', { lifetime: 'scoped' })

class Repo {
    static readonly deps = [ENV] as const
    constructor(readonly env: Env) {}
}

class Service {
    static readonly deps = [Repo] as const
    constructor(readonly repo: Repo) {}
}

class RequestLog {
    static readonly deps = [REQUEST_ID, Service] as const
    static readonly lifetime = 'scoped'
    constructor(
        readonly requestId: string,
        readonly service: Service,
    ) {}
}

class Stamp {
    static readonly lifetime = 'transient'
    readonly at = Symbol('stamp')
}

class Controller {
    static readonly deps = [Service] as const
    constructor(readonly service: Service) {}
}

const env = provide(ENV).useValue({ greeting: 'Hello' })

describe('createContainer', () => {
    it('builds the graph from static deps', () => {
        const container = createContainer(defineModule('app', { providers: [Repo, Service] }), { values: [env] })

        expect(container.get(Service).repo.env.greeting).toBe('Hello')
    })

    it('keeps one singleton per container and a new transient per call', () => {
        const container = createContainer(defineModule('app', { providers: [Repo, Service, Stamp] }), { values: [env] })

        expect(container.get(Service)).toBe(container.get(Service))
        expect(container.get(Stamp)).not.toBe(container.get(Stamp))
    })

    it('keeps one scoped instance per scope and shares singletons with the root', () => {
        const container = createContainer(defineModule('app', { providers: [Repo, Service, RequestLog] }), { values: [env] })
        const first = container.scope(provide(REQUEST_ID).useValue('a'))
        const second = container.scope(provide(REQUEST_ID).useValue('b'))

        expect(first.get(RequestLog)).toBe(first.get(RequestLog))
        expect(first.get(RequestLog)).not.toBe(second.get(RequestLog))
        expect(second.get(RequestLog).requestId).toBe('b')
        expect(first.get(Service)).toBe(container.get(Service))
    })

    it('refuses a scoped provider outside a scope', () => {
        const container = createContainer(defineModule('app', { providers: [Repo, Service, RequestLog] }), { values: [env] })

        expect(() => container.get(RequestLog)).toThrow('RequestLog is request-scoped: resolve it from container.scope()')
        expect(() => container.scope().get(RequestLog)).toThrow('token REQUEST_ID is not provided in this scope')
    })

    it('gives a provider of a scoped token the lifetime of the token', () => {
        let created = 0
        const session = provide(REQUEST_ID).useFactory({ factory: () => `request ${++created}` })
        const container = createContainer(defineModule('app', { providers: [session] }))
        const first = container.scope()

        expect(first.get(REQUEST_ID)).toBe(first.get(REQUEST_ID))
        expect(first.get(REQUEST_ID)).not.toBe(container.scope().get(REQUEST_ID))
    })

    it('refuses a singleton that needs a request value', () => {
        class Leaky {
            static readonly deps = [REQUEST_ID] as const
            constructor(readonly requestId: string) {}
        }

        expect(() => createContainer(defineModule('app', { providers: [Leaky] }))).toThrow(
            'Singleton Leaky depends on request-scoped token REQUEST_ID; make it scoped or transient',
        )
    })

    it('treats a transient over a scoped provider as scoped', () => {
        class PerCall {
            static readonly deps = [RequestLog] as const
            static readonly lifetime = 'transient'
            constructor(readonly log: RequestLog) {}
        }
        class Holder {
            static readonly deps = [PerCall] as const
            constructor(readonly perCall: PerCall) {}
        }

        expect(() =>
            createContainer(defineModule('app', { providers: [Repo, Service, RequestLog, PerCall, Holder] }), { values: [env] }),
        ).toThrow('Singleton Holder depends on request-scoped PerCall')
    })

    it('names the whole path of a cycle', () => {
        class First {
            static readonly deps = (): readonly [typeof Second] => [Second] as const
            constructor(readonly second: unknown) {}
        }
        class Second {
            static readonly deps = [First] as const
            constructor(readonly first: First) {}
        }

        expect(() => createContainer(defineModule('app', { providers: [First, Second] }))).toThrow(
            'Circular dependency: First -> Second -> First',
        )
    })

    it('names the missing provider and who needs it', () => {
        expect(() => createContainer(defineModule('app', { providers: [Service] }))).toThrow(
            'Service in module "app" needs Repo, but no module provides it and it is not a container value',
        )
    })

    it('refuses the same provider in two modules', () => {
        const one = defineModule('one', { providers: [Stamp] })
        const two = defineModule('two', { providers: [Stamp] })

        expect(() => createContainer(defineModule('app', { imports: [one, two] }))).toThrow(
            'Stamp is provided by both "one" and "two"',
        )
    })

    it('resolves value, factory, class and existing providers', () => {
        const GREETING = new Token<string>('GREETING')
        const LOUD = new Token<string>('LOUD')
        const ALIAS = new Token<string>('ALIAS')
        abstract class Clock {
            abstract now(): number
        }
        class FixedClock extends Clock {
            now(): number {
                return 7
            }
        }
        const container = createContainer(
            defineModule('app', {
                providers: [
                    provide(GREETING).useValue('hello'),
                    provide(LOUD).useFactory({ inject: [GREETING], factory: greeting => greeting.toUpperCase() }),
                    provide(ALIAS).useExisting(LOUD),
                    provide(Clock).useClass(FixedClock),
                ],
            }),
        )

        expect(container.get(ALIAS)).toBe('HELLO')
        expect(container.get(Clock).now()).toBe(7)
    })

    it('resolves controllers under their routes', () => {
        const container = createContainer(
            defineModule('app', { providers: [Repo, Service], controllers: { items: Controller } }),
            { values: [env] },
        )
        const { items } = container.scope().controllers()

        expect(items).toBeInstanceOf(Controller)
        expect(items.service).toBe(container.get(Service))
    })

    it('refuses the same controller route in two modules', () => {
        class Other {
            readonly other = true
        }
        const one = defineModule('one', { controllers: { same: Stamp } })
        const two = defineModule('two', { controllers: { same: Other } })

        expect(() => createContainer(defineModule('app', { imports: [one, two] }))).toThrow(
            'Controller route "same" is declared in both "one" and "two"',
        )
    })

    it('throws DiError for an unknown key', () => {
        const container = createContainer(defineModule('app', {}))

        expect(() => container.get(Stamp)).toThrow(DiError)
    })
})

describe('module visibility', () => {
    const data = defineModule('data', { providers: [Repo, Service], exports: [Service] })

    it('lets a module use what its imports export', () => {
        const feature = defineModule('feature', { imports: [data], controllers: { items: Controller } })

        expect(createContainer(feature, { values: [env] }).controllers().items.service).toBeInstanceOf(Service)
    })

    it('hides what an import does not export', () => {
        class UsesRepo {
            static readonly deps = [Repo] as const
            constructor(readonly repo: Repo) {}
        }
        const feature = defineModule('feature', { imports: [data], providers: [UsesRepo] })

        expect(() => createContainer(feature, { values: [env] })).toThrow(
            'UsesRepo in module "feature" needs Repo, but "feature" must import a module that exports it',
        )
    })

    it('does not pass exports on to the importer of an importer', () => {
        const middle = defineModule('middle', { imports: [data] })
        const top = defineModule('top', { imports: [middle], controllers: { items: Controller } })

        expect(() => createContainer(top, { values: [env] })).toThrow('needs Service, but "top" must import a module')
    })

    it('passes on a re-exported module', () => {
        const middle = defineModule('middle', { imports: [data], exports: [data] })
        const top = defineModule('top', { imports: [middle], controllers: { items: Controller } })

        expect(createContainer(top, { values: [env] }).controllers().items).toBeInstanceOf(Controller)
    })

    it('shares the exports of a global module with every module', () => {
        const shared = defineModule('shared', { global: true, providers: [Repo, Service], exports: [Service] })
        const feature = defineModule('feature', { controllers: { items: Controller } })
        const app = defineModule('app', { imports: [shared, feature] })

        expect(createContainer(app, { values: [env] }).controllers().items).toBeInstanceOf(Controller)
    })

    it('refuses to export a provider the module does not have', () => {
        const broken = defineModule('broken', { exports: [Service] })

        expect(() => createContainer(broken)).toThrow('Module "broken" exports Service, which it neither provides nor imports')
    })

    it('refuses to re-export a module that is not imported', () => {
        const broken = defineModule('broken', { exports: [data] })

        expect(() => createContainer(defineModule('app', { imports: [data, broken] }), { values: [env] })).toThrow(
            'Module "broken" re-exports module "data" without importing it',
        )
    })
})
