# workernest

Nest-like modules, typed dependency injection, guards, cron jobs and queues for Cloudflare Workers.
It uses no decorators and no `reflect-metadata`, since esbuild, which bundles Workers, does not emit decorator metadata.

```bash
npm install workernest
```

The package is ESM only.
Install what the parts you import need:

| Import                         | What it holds                                                                   | Also install                            |
| ------------------------------ | ------------------------------------------------------------------------------- | --------------------------------------- |
| `workernest`                   | modules, containers, `createApp`, guards, filters, errors, config, cron, queues | `zod` for `ConfigService`               |
| `workernest/testing`           | `createTestingModule` for modules without a server                              |                                         |
| `workernest/orpc`              | a REST API from oRPC procedures                                                 | `@orpc/server`, `@orpc/openapi`, `hono` |
| `workernest/orpc/testing`      | the same module testing, plus a typed caller for the procedures                 | `@orpc/server`, `@orpc/openapi`, `hono` |
| `workernest/cloudflare-access` | `AccessTokenVerifier` for Cloudflare Access tokens                              | `jose`, `zod`                           |

The Worker needs the `nodejs_compat` compatibility flag, since background tasks use `AsyncLocalStorage`.

## A small API

```ts
import { oc } from '@orpc/contract'
import { implement } from '@orpc/server'
import { ConfigService, createApp, defineModule, NotFoundError, type ServerContext } from 'workernest'
import { serveProcedures } from 'workernest/orpc'
import { z } from 'zod'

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

## Tests

```ts
import { createTestingModule } from 'workernest/orpc/testing'

const app = createTestingModule({ imports: [AppModule], env: { GREETING: 'Hello' } })
    .override(NoteService, { find: () => 'A fake note' })
    .compile()

await app.caller().notes.find({ id: '1' })
```

`app.findPublicProcedures()` lists the procedures an anonymous caller gets through, so a test can keep that list fixed.

## Development

```bash
pnpm install
pnpm check
```

To release, change `version` in `package.json` on `main`.
GitHub Actions publishes every version that npm does not have yet.

## License

MIT
