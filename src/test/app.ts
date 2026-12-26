import { oc } from '@orpc/contract'
import { implement } from '@orpc/server'
import * as z from 'zod'

import { BACKGROUND, type BackgroundTasks, type ServerContext } from '../context'
import { defineModule } from '../di'
import { ForbiddenError, NotFoundError } from '../errors'
import type { CanActivate, ExecutionContext } from '../lifecycle'
import { useGuard } from '../orpc'

const contract = {
    items: {
        list: oc.route({ method: 'GET', path: '/items' }).output(z.array(z.string())),
        find: oc
            .route({ method: 'GET', path: '/items/{name}' })
            .input(z.object({ name: z.string() }))
            .output(z.string()),
        create: oc
            .route({ method: 'POST', path: '/items' })
            .input(z.object({ name: z.string().min(1) }))
            .output(z.string()),
        refuse: oc.route({ method: 'POST', path: '/refuse' }).output(z.string()),
        crash: oc.route({ method: 'POST', path: '/crash' }).output(z.string()),
    },
}

interface TestUser {
    readonly email: string
}

interface TestContext extends ServerContext {
    user?: TestUser
}

export const ADMIN_EMAIL = 'admin@example.com'

export class ItemService {
    static readonly deps = [BACKGROUND] as const
    readonly items: string[] = ['board']
    readonly notified: string[] = []

    constructor(private readonly background: BackgroundTasks) {}

    create(name: string): string {
        this.items.push(name)
        this.background.waitUntil(Promise.resolve().then(() => this.notified.push(name)))
        return name
    }

    find(name: string): string {
        if (!this.items.includes(name)) throw new NotFoundError('No such item')
        return name
    }
}

export class UserService {
    isAdmin(user: TestUser | undefined): boolean {
        return user?.email === ADMIN_EMAIL
    }
}

class AdminGuard implements CanActivate<TestContext> {
    static readonly deps = [UserService] as const
    constructor(private readonly users: UserService) {}

    canActivate({ context }: ExecutionContext<TestContext>): boolean {
        return this.users.isAdmin(context.user)
    }
}

export class HeaderAuthGuard implements CanActivate<TestContext> {
    canActivate({ context }: ExecutionContext<TestContext>): boolean {
        const email = context.request?.headers.get('x-test-user')
        if (email) context.user = { email }
        return true
    }
}

const os = implement(contract).$context<TestContext>()
const pub = os
const admin = os.use(useGuard(AdminGuard))

class ItemController {
    static readonly deps = [ItemService] as const
    constructor(private readonly service: ItemService) {}

    list = pub.items.list.handler(() => this.service.items)
    find = pub.items.find.handler(({ input }) => this.service.find(input.name))
    create = admin.items.create.handler(({ input }) => this.service.create(input.name))
    refuse = pub.items.refuse.handler(() => {
        throw new ForbiddenError()
    })
    crash = pub.items.crash.handler(() => {
        throw new Error('secret detail')
    })
}

class CleanupJob {
    static readonly deps = [ItemService] as const
    static readonly cron = '0 1 * * *'
    constructor(private readonly service: ItemService) {}

    run(): void {
        this.service.items.splice(0)
    }
}

const UserModule = defineModule('user', {
    providers: [UserService, AdminGuard, HeaderAuthGuard],
    exports: [UserService, AdminGuard, HeaderAuthGuard],
})

export const ItemModule = defineModule('item', {
    imports: [UserModule],
    providers: [ItemService, CleanupJob],
    controllers: { items: ItemController },
    exports: [ItemService],
})

export const toTestContext = (base: ServerContext): TestContext => ({ ...base })
