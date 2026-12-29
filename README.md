# workernest

Nest-like modules, typed dependency injection, guards, cron jobs, queues and MCP servers for Cloudflare Workers.
It uses no decorators and no `reflect-metadata`, since esbuild, which bundles Workers, does not emit decorator metadata.

```bash
npm install workernest
```

The package is ESM only.
Install what the parts you import need:

| Import                         | What it holds                                                                   | Also install                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `workernest`                   | modules, containers, `createApp`, guards, filters, errors, config, cron, queues | `zod` for `ConfigService`                                                             |
| `workernest/testing`           | `createTestingModule` for modules without a server                              |                                                                                       |
| `workernest/orpc`              | a REST API from oRPC procedures                                                 | `@orpc/server`, `@orpc/openapi`, `hono`                                               |
| `workernest/orpc/testing`      | the same module testing, plus a typed caller for the procedures                 | `@orpc/server`, `@orpc/openapi`, `hono`                                               |
| `workernest/mcp`               | an MCP server whose tools live in controllers, behind Google sign-in            | `@modelcontextprotocol/server`, `agents`, `@cloudflare/workers-oauth-provider`, `zod` |
| `workernest/mcp/testing`       | `mintAccessToken` for tests of an MCP server                                    | the same as `workernest/mcp`                                                          |
| `workernest/cloudflare-access` | `AccessTokenVerifier` for Cloudflare Access tokens                              | `jose`, `zod`                                                                         |

The Worker needs the `nodejs_compat` or `nodejs_als` compatibility flag, since background tasks use `AsyncLocalStorage`.
`workernest/mcp` also needs `global_fetch_strictly_public`, since it reads the metadata document of each MCP client, and refuses to start without it.

## A small API

```ts
import { oc } from '@orpc/contract'
import { implement } from '@orpc/server'
import { ConfigService, createApp, defineModule, NotFoundError, type ServerContext } from 'workernest'
import { serveProcedures } from 'workernest/orpc'
import * as z from 'zod'

const contract = {
    notes: {
        find: oc
            .route({ method: 'GET', path: '/notes/{id}' })
            .input(z.object({ id: z.string() }))
            .output(z.string()),
    },
}

class AppConfig extends ConfigService(z.object({ GREETING: z.string() })) {}

class NoteService {
    static readonly deps = [AppConfig] as const

    constructor(private readonly config: AppConfig) {}

    find(id: string): string {
        if (id !== '1') throw new NotFoundError('No such note')
        return this.config.values.GREETING
    }
}

const os = implement(contract).$context<ServerContext>()

class NoteController {
    static readonly deps = [NoteService] as const

    constructor(private readonly notes: NoteService) {}

    find = os.notes.find.handler(({ input }) => this.notes.find(input.id))
}

const AppModule = defineModule('app', {
    providers: [AppConfig, NoteService],
    controllers: { notes: NoteController },
})

export default createApp(AppModule, { http: serveProcedures() })
```

## Dependency injection

- A class lists what its constructor needs in `static readonly deps = [Repo, Logger] as const`.
  TypeScript refuses a provider whose `deps` do not match the constructor in type, order and count.
- A value that is not a class has a token, such as `new Token<Settings>('SETTINGS')`.
- `static readonly lifetime` is `'singleton'` (the default, one per isolate), `'scoped'` (one per request) or `'transient'` (new each time).
- `defineModule(name, { imports, providers, controllers, exports, global })` works like Nest's `@Module`.
- `provide(key)` ends in `.useValue()`, `.useFactory({ inject, factory })`, `.useClass()` or `.useExisting()`.
- The container checks the whole graph once and throws a `DiError` that names the module and the missing provider, the cycle, or the singleton that depends on a scoped provider.

## Server

- `createApp(AppModule, { context, guards, interceptors, filters, http })` returns `{ fetch, scheduled, queue }`.
  Without `http` it answers 404 to every request.
- Guards implement `CanActivate`, interceptors `Interceptor` and filters `ExceptionFilter`, and each is a class in some module's `providers`.
- `useGuard(AdminGuard)` from `workernest/orpc` adds a guard to an oRPC builder: `os.use(useGuard(AdminGuard))`.
- `NotFoundError`, `ForbiddenError` and the other errors extend `HttpError`, which has a code, a status from 400 to 599 and data.
  Any other error answers 500 without its message.
- A provider with `static readonly cron = '0 1 * * *'` and `run()` runs on that Cron Trigger.
- A provider with `static readonly queue = '<name>'` and `consume()` handles the batches of that queue.
- `BackgroundTasks`, injected with the token `BACKGROUND`, passes promises to `ctx.waitUntil`.

`serveProcedures({ cors, routes, maxBodyBytes })` refuses a change whose `Origin` is neither the API's own nor allowed by `cors` (403), and a body over `maxBodyBytes`, 16 MiB by default (413).

## An MCP server

```ts
import { ConfigService, createApp, defineModule, Token } from 'workernest'
import { defineTool, normalizeEmail, serveMcp, ToolError, ToolKind, type GoogleAccount, type UserDirectory } from 'workernest/mcp'
import * as z from 'zod'

interface User {
    readonly id: string
}

const CURRENT_USER = new Token<User>('CURRENT_USER', { lifetime: 'scoped' })

const findNote = defineTool({
    name: 'find_note',
    title: 'Find note',
    description: 'Finds a note of the signed-in user by its id.',
    kind: ToolKind.Read,
    idempotent: true,
    input: z.object({ id: z.string() }),
    output: z.object({ text: z.string() }),
})

class AppConfig extends ConfigService(z.object({ ALLOWED_EMAILS: z.array(z.string()) })) {}

class SignInSecrets extends ConfigService(
    z.object({
        GOOGLE_CLIENT_ID: z.string(),
        GOOGLE_CLIENT_SECRET: z.string(),
        STATE_SECRET: z.string(),
    }),
) {}

class Users implements UserDirectory<User> {
    static readonly deps = [AppConfig] as const

    constructor(private readonly config: AppConfig) {}

    findUser({ googleSub, email }: GoogleAccount): User | undefined {
        const allowedEmails = this.config.values.ALLOWED_EMAILS.map(allowed => normalizeEmail(allowed))
        return allowedEmails.includes(email) ? { id: `google-${googleSub}` } : undefined
    }
}

class NoteService {
    static readonly deps = [CURRENT_USER] as const
    static readonly lifetime = 'scoped'

    constructor(private readonly user: User) {}

    find(id: string): string {
        if (id !== '1') throw new ToolError(`No note ${id}`, { reason: 'not_found', field: 'id' })
        return `The first note of ${this.user.id}`
    }
}

class NoteController {
    static readonly deps = [NoteService] as const
    static readonly lifetime = 'scoped'

    constructor(private readonly notes: NoteService) {}

    find = findNote.handler(({ id }) => {
        const text = this.notes.find(id)
        return { summary: text, data: { text } }
    })
}

const AppModule = defineModule('app', {
    providers: [AppConfig, SignInSecrets, Users, NoteService],
    controllers: { notes: NoteController },
})

export default createApp(AppModule, {
    http: serveMcp({
        name: 'notes',
        title: 'Notes',
        version: '1.0.0',
        users: Users,
        currentUser: CURRENT_USER,
        allowedClientIds: () => ['https://claude.ai/oauth/mcp-oauth-client-metadata'],
        signIn: container => {
            const { values } = container.get(SignInSecrets)
            return {
                googleClientId: values.GOOGLE_CLIENT_ID,
                googleClientSecret: values.GOOGLE_CLIENT_SECRET,
                stateSecret: values.STATE_SECRET,
            }
        },
    }),
})
```

- The server answers at `/mcp`, and OAuth uses `/authorize`, `/callback` and `/oauth/token`.
  Register `https://<your host>/callback` as a redirect URI of the Google client.
- The Worker needs a KV namespace bound as `OAUTH_KV`, where the OAuth provider keeps grants for 90 days.
- `STATE_SECRET` is at least 32 random bytes in base64, such as from `openssl rand -base64 32`.
- `allowedClientIds` lists the MCP clients that may connect, by the URL of their client metadata document.
- `signIn` runs at the first sign-in request of each isolate, never for `/mcp` or a token request.
  Keep its secrets in a config class of their own, so a missing one stops new sign-ins but not `/mcp` or the refresh of a token.
- `users.findUser` runs at sign-in and on every request, so a user you remove loses access at once.
  It gets the email in lower case, so compare it with addresses that went through `normalizeEmail`.
  A user id must not be empty or contain `:`.
  `users.findUserByOldGrant`, when present, gets the stored props of a grant that holds no Google account.
- `currentUser` is a scoped token that holds the user, so a scoped service can depend on it.
- A handler gets the parsed input and `{ container, request, user, now }`, and returns `summary` for the model, `data` that fits `output`, and optional `counts` for the log.
- A `ToolError`, and an `HttpError` below 500, reach the model with their message.
  Any other error answers with a request id only, and the log has its class and stack frames, never its message.
  The log also has the `reason` of a `ToolError` when it is one word of letters, digits and underscores, so give it a fixed code, never text from a user.
- Guards, interceptors and filters of `createApp` run around every tool call, with the path `[<controller route>, <tool name>]`.
- `view: { uri: 'ui://notes/list.html', name, html, prefersBorder }` in `defineTool` shows an HTML page with the result in clients that support MCP Apps, such as Claude.
  The server lists the tool with `_meta.ui.resourceUri` and serves the page as a resource; other clients get the `summary` as before.
  The page gets the call through `postMessage`, and the client blocks every other site, so keep its scripts and styles inline.
  Tools that share a page must share one `view` object, since two pages under one `uri` fail every request.
- `icons: [{ src: '/icon.png', mimeType: 'image/png', sizes: ['96x96'] }]` tells clients the logo of the server.
  A path in `src` becomes a URL on the host of the request, and your Worker must serve the image there.
  Do not put the image itself into `src` as a `data:` URI, since the server info goes out with every result to clients of the 2026-07-28 protocol.
- `toolSchemas` takes the JSON Schemas of the tools from `buildToolSchemas([findNote])`, written to a file ahead of time, which saves CPU at the first request.
  When you use it, keep the file fresh with a test, since the server does not compare it with the zod schemas.
- Import zod as `import * as z from 'zod'`.
  Wrangler cannot drop the unused parts of `import { z } from 'zod'`, so that form adds about 350 KiB of zod locales to the Worker and makes each isolate slower to start.
- `prime: { module: AppModule, env, user }` runs a sign-in check, `tools/list` and one read tool without arguments while the isolate starts, on the stand-in bindings you pass.
  It moves work out of the first request; a failure goes to the log as `prime_failed` and breaks nothing.

`agents` 0.28 asks for `@modelcontextprotocol/sdk` as a peer, which `workernest/mcp` does not use.

## Tests

```ts
import { createTestingModule } from 'workernest/orpc/testing'

const app = createTestingModule({ imports: [AppModule], env: { GREETING: 'Hello' } })
    .override(NoteService, { find: () => 'A fake note' })
    .compile()

await app.caller().notes.find({ id: '1' })
```

`app.findPublicProcedures()` lists the procedures an anonymous caller gets through, so a test can keep that list fixed.

`createTestingModule` from `workernest/testing` also serves the tools of an MCP server: `controllers().notes.find.run(input, context)` calls one without HTTP.
For a test through HTTP, `mintAccessToken({ app, env, origin, userId, props })` from `workernest/mcp/testing` gives a bearer token, where `props` is `{ googleSub, email }`.

## Development

```bash
pnpm install
pnpm check
```

To release, change `version` in `package.json` on `main`.
GitHub Actions publishes every version that npm does not have yet.

## License

MIT
