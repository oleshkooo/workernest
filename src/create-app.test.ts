import { describe, expect, it, vi } from 'vite-plus/test'

import type { Bindings } from './context'
import { createApp } from './create-app'
import { defineModule } from './di'
import { ConflictError, NotFoundError } from './errors'
import type { QueueConsumer } from './events'
import type { ArgumentsHost, CallHandler, ExceptionFilter, Interceptor, ExecutionContext as GuardExecution } from './lifecycle'
import { serveProcedures } from './orpc'
import { ADMIN_EMAIL, HeaderAuthGuard, ItemModule, toTestContext } from './test/app'

const SITE_ORIGIN = 'https://site.example.com'
const calls: string[] = []
const filtered = vi.fn<(path: string) => void>()

class RecordingInterceptor implements Interceptor {
    async intercept({ path }: GuardExecution, next: CallHandler): Promise<unknown> {
        calls.push(`before ${path.join('.')}`)
        const result = await next()
        calls.push(`after ${path.join('.')}`)
        return result
    }
}

class NotFoundToConflictFilter implements ExceptionFilter {
    catch(error: unknown, host: ArgumentsHost): void {
        filtered(host.path.join('.'))
        if (error instanceof NotFoundError) throw new ConflictError('Renamed by the filter')
    }
}

class BrokenConsumer implements QueueConsumer {
    static readonly queue = 'broken'

    consume(): void {
        throw new Error('The queue broke')
    }
}

const NIGHTLY_CRON = '0 3 * * *'
const finishedJobs: string[] = []

class BrokenNightlyJob {
    static readonly cron = NIGHTLY_CRON

    run(): void {
        throw new Error('The nightly job broke')
    }
}

class SlowNightlyJob {
    static readonly cron = NIGHTLY_CRON

    async run(): Promise<void> {
        await new Promise(resolve => {
            setTimeout(resolve, 0)
        })
        finishedJobs.push('slow')
    }
}

const NightlyModule = defineModule('nightly', { providers: [BrokenNightlyJob, SlowNightlyJob] })

const AppModule = defineModule('app', {
    imports: [ItemModule],
    providers: [RecordingInterceptor, NotFoundToConflictFilter, BrokenConsumer],
    exports: [NotFoundToConflictFilter],
})

const env = {}

const executionContext = () => ({
    waitUntil: vi.fn<(promise: Promise<unknown>) => void>(),
    passThroughOnException: vi.fn<() => void>(),
    props: {},
})

const app = createApp(AppModule, {
    context: toTestContext,
    guards: [HeaderAuthGuard],
    interceptors: [RecordingInterceptor],
    filters: [NotFoundToConflictFilter],
    http: serveProcedures({
        cors: () => ({ origin: [SITE_ORIGIN], allowHeaders: ['authorization', 'content-type'] }),
        routes: hono => {
            hono.get('/health', c => c.json({ status: 'ok' }))
            hono.get('/broken', () => {
                throw new Error('secret detail')
            })
            hono.get('/shared', c => c.body(null, 200, { 'cross-origin-resource-policy': 'cross-origin' }))
        },
    }),
})

const request = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`https://api.test${path}`, init), env, executionContext())

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })

const submitForm = (origin: string) =>
    request('/items', {
        method: 'POST',
        body: new URLSearchParams({ name: 'arch' }),
        headers: { origin, 'x-test-user': ADMIN_EMAIL },
    })

describe('createApp', () => {
    it('serves contract routes over REST', async () => {
        const response = await request('/items')

        expect(response.status).toBe(200)
        await expect(response.json()).resolves.toEqual(['board'])
    })

    it('runs global guards before route guards', async () => {
        const anonymous = await post('/items', { name: 'arch' })
        const admin = await post('/items', { name: 'arch' }, { 'x-test-user': ADMIN_EMAIL })

        expect(anonymous.status).toBe(403)
        await expect(anonymous.json()).resolves.toMatchObject({ code: 'FORBIDDEN', status: 403, message: 'Forbidden' })
        expect(admin.status).toBe(200)
    })

    it('answers input issues in data.issues', async () => {
        const response = await post('/items', { name: '' }, { 'x-test-user': ADMIN_EMAIL })

        await expect(response.json()).resolves.toMatchObject({
            code: 'BAD_REQUEST',
            status: 400,
            data: { issues: [{ path: 'name' }] },
        })
    })

    it('wraps the handler in interceptors', async () => {
        calls.length = 0
        await request('/items')

        expect(calls).toEqual(['before items.list', 'after items.list'])
    })

    it('lets a filter replace an error', async () => {
        const response = await request('/items/missing')

        expect(response.status).toBe(409)
        await expect(response.json()).resolves.toMatchObject({ code: 'CONFLICT', message: 'Renamed by the filter' })
    })

    it('hides the message of an unexpected error', async () => {
        const response = await post('/crash', {})
        const body = await response.text()

        expect(response.status).toBe(500)
        expect(body).not.toContain('secret detail')
    })

    it('keeps custom routes, CORS and secure headers', async () => {
        const health = await request('/health')
        const preflight = await request('/items', {
            method: 'OPTIONS',
            headers: { origin: SITE_ORIGIN, 'access-control-request-method': 'POST' },
        })

        await expect(health.json()).resolves.toEqual({ status: 'ok' })
        expect(health.headers.get('x-content-type-options')).toBe('nosniff')
        expect(health.headers.get('x-request-id')).toBeTruthy()
        expect(preflight.headers.get('access-control-allow-origin')).toBe(SITE_ORIGIN)
    })

    it('keeps a secure header that a custom route sets itself', async () => {
        const shared = await request('/shared')

        expect(shared.headers.get('cross-origin-resource-policy')).toBe('cross-origin')
        expect(shared.headers.get('x-content-type-options')).toBe('nosniff')
    })

    it('answers a crashed custom route in the error shape after the filters saw it', async () => {
        const response = await request('/broken', { headers: { origin: SITE_ORIGIN } })

        expect(response.status).toBe(500)
        await expect(response.json()).resolves.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: 'Internal Server Error' })
        expect(response.headers.get('access-control-allow-origin')).toBe(SITE_ORIGIN)
        expect(filtered).toHaveBeenCalledWith('route./broken')
    })

    it('refuses a change that a page on another site sends without a preflight', async () => {
        expect((await submitForm('https://evil.test')).status).toBe(403)
        expect((await submitForm(SITE_ORIGIN)).status).toBe(200)
    })

    it('refuses a body too large for the memory of an isolate', async () => {
        const response = await post('/items', { name: 'x'.repeat(17 * 1024 * 1024) }, { 'x-test-user': ADMIN_EMAIL })

        expect(response.status).toBe(413)
        await expect(response.json()).resolves.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' })
    })

    it('takes the body limit from the options', async () => {
        const smallApp = createApp(AppModule, { http: serveProcedures({ maxBodyBytes: 10 }) })
        const large = new Request('https://api.test/refuse', { method: 'POST', body: 'x'.repeat(11) })

        expect((await smallApp.fetch(large, env, executionContext())).status).toBe(413)
    })

    it('answers 404 for an unknown path', async () => {
        expect((await request('/nowhere')).status).toBe(404)
    })

    it('answers 404 to every request without an HTTP server', async () => {
        const jobsApp = createApp(NightlyModule)

        expect((await jobsApp.fetch(new Request('https://api.test/items'), env, executionContext())).status).toBe(404)
    })

    it('hands background work to the request context', async () => {
        const context = executionContext()
        await app.fetch(
            new Request('https://api.test/items', {
                method: 'POST',
                body: JSON.stringify({ name: 'pillar' }),
                headers: { 'content-type': 'application/json', 'x-test-user': ADMIN_EMAIL },
            }),
            env,
            context,
        )

        expect(context.waitUntil).toHaveBeenCalledOnce()
    })

    it('runs the jobs of a cron schedule', async () => {
        const jobEnv = {}
        const scheduledApp = createApp(AppModule, { http: serveProcedures() })
        await scheduledApp.fetch(new Request('https://api.test/items'), jobEnv, executionContext())
        await scheduledApp.scheduled({ cron: '0 2 * * *' }, jobEnv, executionContext())
        const before = await (await scheduledApp.fetch(new Request('https://api.test/items'), jobEnv, executionContext())).json()
        await scheduledApp.scheduled({ cron: '0 1 * * *' }, jobEnv, executionContext())
        const after = await (await scheduledApp.fetch(new Request('https://api.test/items'), jobEnv, executionContext())).json()

        expect(before).toEqual(['board'])
        expect(after).toEqual([])
    })

    it('lets every job of a cron schedule finish before it reports a failed one', async () => {
        const nightlyApp = createApp(NightlyModule)

        await expect(nightlyApp.scheduled({ cron: NIGHTLY_CRON }, {}, executionContext())).rejects.toThrow(
            'The nightly job broke',
        )
        expect(finishedJobs).toEqual(['slow'])
    })

    it('hands a queue batch to its consumer and fails it after the filters saw the error', async () => {
        const queueApp = createApp(AppModule, { filters: [NotFoundToConflictFilter] })

        await expect(queueApp.queue({ queue: 'broken' }, {}, executionContext())).rejects.toThrow('The queue broke')
        expect(filtered).toHaveBeenCalledWith('queue.BrokenConsumer')
        await expect(queueApp.queue({ queue: 'unknown' }, {}, executionContext())).rejects.toThrow('unknown')
    })

    it('keeps one container while the bindings stay the same, even behind a new env wrapper per request', async () => {
        const secret = 'first'
        const isolateApp = createApp(AppModule, {
            context: toTestContext,
            guards: [HeaderAuthGuard],
            http: serveProcedures(),
        })
        const send = (isolateEnv: Bindings, init?: RequestInit) =>
            isolateApp.fetch(new Request('https://api.test/items', init), new Proxy(isolateEnv, {}), executionContext())
        await send(
            { SECRET: secret },
            {
                method: 'POST',
                body: JSON.stringify({ name: 'arch' }),
                headers: { 'content-type': 'application/json', 'x-test-user': ADMIN_EMAIL },
            },
        )
        const sameBindings = await send({ SECRET: secret })
        const rotatedSecret = await send({ SECRET: 'second' })

        await expect(sameBindings.json()).resolves.toEqual(['board', 'arch'])
        await expect(rotatedSecret.json()).resolves.toEqual(['board'])
    })
})
