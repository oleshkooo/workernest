import * as z from 'zod'

import {
    ConfigService,
    defineModule,
    HttpError,
    Token,
    type AppOptions,
    type CanActivate,
    type ExecutionContext,
} from '../../index'
import { defineTool, serveMcp, ToolError, ToolKind, type GoogleAccount, type McpOptions, type UserDirectory } from '../index'

interface TestUser {
    readonly id: string
    readonly email: string
}

export const OLD_GRANT_USER: TestUser = { id: 'old-1', email: 'member@gmail.com' }
export const CURRENT_USER = new Token<TestUser>('CURRENT_USER', { lifetime: 'scoped' })
const thingSchema = z.object({ id: z.string(), name: z.string() })
const oldGrantSchema = z.strictObject({ legacyId: z.literal(OLD_GRANT_USER.id) })

export const listThings = defineTool({
    name: 'list_things',
    title: 'List things',
    description: 'Lists the things of the signed-in user.',
    kind: ToolKind.Read,
    idempotent: true,
    input: z.object({}),
    output: z.object({ things: z.array(thingSchema) }),
})

export const createThing = defineTool({
    name: 'create_thing',
    title: 'Create thing',
    description: 'Creates a thing with the given name.',
    kind: ToolKind.Write,
    idempotent: false,
    input: z.object({ name: z.string() }),
    output: thingSchema,
})

export const deleteThing = defineTool({
    name: 'delete_thing',
    title: 'Delete thing',
    description: 'Deletes the thing with the given id.',
    kind: ToolKind.Destructive,
    idempotent: true,
    input: z.object({ id: z.string() }),
    output: z.object({ deleted: z.boolean() }),
})

export class AppConfig extends ConfigService(z.object({ ALLOWED_CLIENT_IDS: z.array(z.string()), TIME_ZONE: z.string() })) {}

export class SignInSecrets extends ConfigService(
    z.object({
        GOOGLE_CLIENT_ID: z.string(),
        GOOGLE_CLIENT_SECRET: z.string(),
        STATE_SECRET: z.string(),
    }),
) {}

export class Users implements UserDirectory<TestUser> {
    findUser({ googleSub, email }: GoogleAccount): TestUser | undefined {
        return email.startsWith('member') ? { id: `google-${googleSub}`, email } : undefined
    }

    findUserByOldGrant(props: unknown): TestUser | undefined {
        return oldGrantSchema.safeParse(props).success ? OLD_GRANT_USER : undefined
    }
}

export class ThingStore {
    readonly namesByUser = new Map<string, string[]>()
}

export class ThingService {
    static readonly deps = [CURRENT_USER, ThingStore] as const
    static readonly lifetime = 'scoped'

    constructor(
        private readonly user: TestUser,
        private readonly store: ThingStore,
    ) {}

    list(): Promise<z.infer<typeof thingSchema>[]> {
        const names = this.store.namesByUser.get(this.user.id) ?? []
        const things = names.map(name => ({ id: `${this.user.id}/${name}`, name }))
        return Promise.resolve(things)
    }

    create(name: string): z.infer<typeof thingSchema> {
        const names = this.store.namesByUser.get(this.user.id) ?? []
        if (names.includes(name)) throw new ToolError(`Thing already exists: ${name}`, { reason: 'name_taken', field: 'name' })

        this.store.namesByUser.set(this.user.id, [...names, name])
        return { id: `${this.user.id}/${name}`, name }
    }

    delete(id: string): boolean {
        throw new Error(`Storage failed for thing ${id}`)
    }
}

export class ThingController {
    static readonly deps = [ThingService] as const
    static readonly lifetime = 'scoped'

    constructor(private readonly things: ThingService) {}

    list = listThings.handler(async () => {
        const things = await this.things.list()
        return { summary: `Things: ${things.length}.`, data: { things }, counts: { things: things.length } }
    })
    create = createThing.handler(({ name }) => ({ summary: `Created ${name}.`, data: this.things.create(name) }))
    delete = deleteThing.handler(({ id }) => ({ summary: 'Deleted.', data: { deleted: this.things.delete(id) } }))
}

export class ReservedNameGuard implements CanActivate {
    canActivate({ path, input }: ExecutionContext): boolean {
        if (path.join('.') !== 'things.create_thing') return true
        const { name } = createThing.input.parse(input)
        if (name === 'reserved') throw new HttpError('RESERVED', { status: 409, message: 'This name is reserved' })
        return name !== 'forbidden'
    }
}

export const ThingModule = defineModule('thing', {
    providers: [AppConfig, SignInSecrets, Users, ThingStore, ThingService, ReservedNameGuard],
    controllers: { things: ThingController },
})

export const mcpOptions: McpOptions<TestUser> = {
    name: 'things',
    title: 'Things of a team',
    version: '1.2.3',
    icons: [{ src: 'data:image/png;base64,AAAA', mimeType: 'image/png', sizes: ['96x96'] }],
    instructions: container => `Dates are local to ${container.get(AppConfig).values.TIME_ZONE}.`,
    skill: { name: 'team-things', description: 'Use when testing: covers "things".', guide: '# Things\n' },
    users: Users,
    currentUser: CURRENT_USER,
    allowedClientIds: container => container.get(AppConfig).values.ALLOWED_CLIENT_IDS,
    signIn: container => {
        const { values } = container.get(SignInSecrets)
        return {
            googleClientId: values.GOOGLE_CLIENT_ID,
            googleClientSecret: values.GOOGLE_CLIENT_SECRET,
            stateSecret: values.STATE_SECRET,
        }
    },
}

export function buildAppOptions(options: Partial<McpOptions<TestUser>> = {}): AppOptions {
    return { guards: [ReservedNameGuard], http: serveMcp({ ...mcpOptions, ...options }) }
}
