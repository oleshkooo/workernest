import { describe, expect, it } from 'vite-plus/test'

import { defineModule } from './module'
import { provide } from './provider'
import { createTestingModule } from './testing'
import { Token } from './token'

const ENV = new Token<{ readonly admins: readonly string[] }>('ENV')

class UserService {
    static readonly deps = [ENV] as const
    readonly #admins: readonly string[]

    constructor(env: { readonly admins: readonly string[] }) {
        this.#admins = env.admins
    }

    isAdmin(email: string): boolean {
        return this.#admins.includes(email)
    }
}

class AdminController {
    static readonly deps = [UserService] as const
    constructor(readonly users: UserService) {}

    check(email: string): boolean {
        return this.users.isAdmin(email)
    }
}

const UserModule = defineModule('user', { providers: [UserService], controllers: { admin: AdminController } })
const env = provide(ENV).useValue({ admins: ['admin@example.com'] })

describe('createTestingModule', () => {
    it('builds the real module', () => {
        const app = createTestingModule({ imports: [UserModule], values: [env] }).compile()

        expect(app.controllers().admin.check('admin@example.com')).toBe(true)
    })

    it('replaces a provider with a fake', () => {
        const app = createTestingModule({ imports: [UserModule], values: [env] })
            .override(UserService, { isAdmin: () => false })
            .compile()

        expect(app.controllers().admin.check('admin@example.com')).toBe(false)
    })

    it('replaces a container value', () => {
        const app = createTestingModule({ imports: [UserModule], values: [env] })
            .overrideProvider(provide(ENV).useValue({ admins: ['other@example.com'] }))
            .compile()

        expect(app.get(UserService).isAdmin('other@example.com')).toBe(true)
    })

    it('refuses to override what no module provides', () => {
        class Unknown {
            readonly unknown = true
        }

        expect(() =>
            createTestingModule({ imports: [UserModule], values: [env] })
                .override(Unknown, {})
                .compile(),
        ).toThrow('Cannot override Unknown: no module provides it')
    })
})
