import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import {
    approve,
    Browser,
    buildAuthorizeUrl,
    buildRpcRequest,
    buildSender,
    clearStorage,
    CLIENT_REDIRECT_URI,
    CLIENT_STATE,
    decide,
    GOOGLE_CODE,
    GOOGLE_TOKEN_URL,
    interceptFetch,
    listStoredKeys,
    MCP_URL,
    mintToken,
    mockClient,
    mockGoogle,
    obtainTokens,
    openConsent,
    ORIGIN,
    OTHER_ORIGIN,
    postToken,
    readLocation,
    redeemCode,
    returnFromGoogle,
    sendToWorker,
    signIn,
    silenceConsole,
} from './test/flow'

interface ReturnChange {
    readonly browser?: Browser
    readonly state?: string
    readonly origin?: string
    readonly delayMs?: number
}

const METADATA_PATH = '/.well-known/oauth-protected-resource/mcp'
const TEN_MINUTES_MS = 600_000
const EXPIRED = 'This link has expired'

let output: ReturnType<typeof silenceConsole>

function expectClientError(response: Response, error: string): void {
    const { origin, pathname, searchParams } = readLocation(response)

    expect(origin + pathname).toBe(CLIENT_REDIRECT_URI)
    expect(searchParams.get('error')).toBe(error)
    expect(searchParams.get('state')).toBe(CLIENT_STATE)
    expect(searchParams.has('code')).toBe(false)
}

function buildBasicHeader(clientId: string): Record<string, string> {
    return { Authorization: `Basic ${btoa(`${encodeURIComponent(clientId)}:secret`)}` }
}

function buildSenderWithBrokenAllowlist() {
    const allowedClientIds = JSON.parse('"https://client.example.com/metadata-of-another-client"')
    return buildSender({}, { allowedClientIds: () => allowedClientIds })
}

async function expectPage(response: Response, status: number, text: string): Promise<void> {
    expect(response.status).toBe(status)
    expect(response.headers.get('Location')).toBeNull()
    expect(await response.text()).toContain(text)
}

beforeEach(async () => {
    await clearStorage()
    output = silenceConsole()
    interceptFetch(() => undefined)
})

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

describe('discovery', () => {
    it('names the resource by the origin of the request', async () => {
        const metadata = await sendToWorker(OTHER_ORIGIN + METADATA_PATH)

        expect(await metadata.json()).toMatchObject({
            resource: `${OTHER_ORIGIN}/mcp`,
            authorization_servers: [OTHER_ORIGIN],
            resource_name: 'things',
        })
    })

    it('points a request without a token at the metadata', async () => {
        const response = await sendToWorker(MCP_URL, { method: 'POST', body: '{}' })

        expect(response.status).toBe(401)
        expect(response.headers.get('WWW-Authenticate')).toContain(ORIGIN + METADATA_PATH)
    })

    it('refuses a token of another origin', async () => {
        const token = await mintToken()
        const response = await sendToWorker(`${OTHER_ORIGIN}/mcp`, buildRpcRequest(token, 'tools/list'))

        expect(response.status).toBe(401)
    })

    it('answers an unknown path with a 404 page', async () => {
        await expectPage(await sendToWorker(ORIGIN), 404, 'Page not found')
    })
})

describe('consent', () => {
    it('names the app and the client, escapes client text and forbids framing', async () => {
        mockClient({ client_name: '<b>Client</b>' })
        const page = await sendToWorker(buildAuthorizeUrl())
        const html = await page.text()
        const policy = page.headers.get('Content-Security-Policy')

        expect(html).toContain('Things of a team')
        expect(html).toContain('&lt;b&gt;Client&lt;/b&gt;')
        expect(html).not.toContain('<b>Client</b>')
        expect(policy).toContain("default-src 'none'")
        expect(policy).toContain("frame-ancestors 'none'")
        expect(policy).toContain("form-action 'self' https://accounts.google.com https://client.example.com")
        expect(page.headers.get('Cache-Control')).toBe('no-store')
    })

    it('refuses a client outside the allowlist before any fetch', async () => {
        const fetched = vi.mocked(globalThis.fetch)
        const response = await sendToWorker(buildAuthorizeUrl({ client_id: 'https://evil.example/metadata' }))

        await expectPage(response, 400, 'cannot connect to')
        expect(fetched).not.toHaveBeenCalled()
    })

    it('refuses a redirect the client did not register without following it', async () => {
        mockClient()
        const response = await sendToWorker(buildAuthorizeUrl({ redirect_uri: 'https://evil.example/callback' }))

        await expectPage(response, 400, 'Invalid request')
    })

    it('sends an approval to Google with a fresh challenge', async () => {
        const { origin, searchParams } = await approve(new Browser())

        expect(origin).toBe('https://accounts.google.com')
        expect(searchParams.get('redirect_uri')).toBe(`${ORIGIN}/callback`)
        expect(searchParams.get('scope')).toBe('openid email')
        expect(searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/)
        expect(searchParams.get('code_challenge')).not.toBe(new URL(buildAuthorizeUrl()).searchParams.get('code_challenge'))
    })

    it('sends a denial back to the client', async () => {
        const browser = new Browser()
        const response = await decide(browser, { handle: await openConsent(browser), decision: 'deny' })

        expectClientError(response, 'access_denied')
    })

    it.each([
        ['another browser', async (handle: string) => decide(new Browser(), { handle })],
        [
            'another browser with a consent of its own',
            async (handle: string) => {
                const other = new Browser()
                await openConsent(other)
                return decide(other, { handle })
            },
        ],
    ])('refuses a consent posted from %s', async (_, post) => {
        const handle = await openConsent(new Browser())

        await expectPage(await post(handle), 400, EXPIRED)
    })

    it.each([
        ['to another origin', (handle: string) => ({ handle, origin: OTHER_ORIGIN }), 0],
        ['with a changed handle', (handle: string) => ({ handle: `${handle.slice(0, -4)}AAAA` }), 0],
        ['too late', (handle: string) => ({ handle }), TEN_MINUTES_MS + 1000],
    ])('refuses a consent posted %s', async (_, buildDecision, delayMs) => {
        const browser = new Browser()
        const handle = await openConsent(browser)
        vi.setSystemTime(Date.now() + delayMs)

        await expectPage(await decide(browser, buildDecision(handle)), 400, EXPIRED)
    })

    it('takes a consent only once', async () => {
        const browser = new Browser()
        const handle = await openConsent(browser)
        await decide(browser, { handle })

        await expectPage(await decide(browser, { handle }), 400, EXPIRED)
    })
})

describe('sign-in', () => {
    it('gives the client a token that works, and keeps only the account in the grant', async () => {
        const google = mockGoogle()
        const signedIn = readLocation(await signIn())
        const tokens = await redeemCode(signedIn.searchParams.get('code') ?? '')
        const listed = await sendToWorker(MCP_URL, buildRpcRequest(tokens.access_token, 'tools/list'))

        expect(signedIn.searchParams.get('state')).toBe(CLIENT_STATE)
        expect(tokens.resource).toBe(MCP_URL)
        expect(listed.status).toBe(200)
        expect(google).toHaveLength(1)
        expect(google[0]?.get('code_verifier')).toMatch(/^[\w-]{64}$/)
        expect((await listStoredKeys()).some(key => key.startsWith('grant:google-100:'))).toBe(true)
        expect(JSON.stringify([output.info.mock.calls, output.warn.mock.calls])).not.toContain('member@gmail.com')
    })

    it('writes nothing to KV before Google confirms a known account', async () => {
        mockGoogle({ claims: { sub: '1', email: 'stranger@gmail.com' } })
        const response = await signIn()

        await expectPage(response, 403, 'does not have access to')
        expect(await listStoredKeys()).toEqual([])
        expect(output.info.mock.calls).toEqual([[{ event: 'sign_in_refused' }]])
    })

    it.each([
        ['an email Google did not verify', { email_verified: false }, 403],
        ['an email of a domain Google does not run', { email: 'member@example.com' }, 403],
        ['a token for another client', { aud: 'another-client' }, 302],
        ['a token that has expired', { exp: 1 }, 302],
    ])('refuses %s', async (_, claims, status) => {
        mockGoogle({ claims })
        const response = await signIn()

        expect(response.status).toBe(status)
        if (status === 302) expectClientError(response, 'server_error')
        expect(await listStoredKeys()).toEqual([])
    })

    it('tells the client that Google refused the code and logs only a known reason', async () => {
        mockGoogle({ tokenError: 'something new' })

        expectClientError(await signIn(), 'server_error')
        expect(output.error.mock.calls).toEqual([[{ event: 'google_error', status: 400, reason: 'other' }]])
    })

    it('tells the client that Google could not be reached', async () => {
        interceptFetch(({ url }) => (url === GOOGLE_TOKEN_URL ? Promise.reject(new TypeError('connection lost')) : undefined))

        expectClientError(await signIn(), 'server_error')
        expect(output.error.mock.calls).toEqual([[{ event: 'google_error', status: null, reason: 'network' }]])
    })

    it.each([
        ['from another browser', { browser: new Browser() }],
        ['with another state', { state: 'another-state' }],
        ['to another origin', { origin: OTHER_ORIGIN }],
        ['too late', { delayMs: TEN_MINUTES_MS + 1000 }],
    ])('refuses a return %s', async (_, { browser, state, origin, delayMs = 0 }: ReturnChange) => {
        const google = mockGoogle()
        const own = new Browser()
        const approved = await approve(own)
        vi.setSystemTime(Date.now() + delayMs)
        const params = { code: GOOGLE_CODE, state: state ?? approved.searchParams.get('state') ?? '' }

        await expectPage(await returnFromGoogle(browser ?? own, params, origin), 400, EXPIRED)
        expect(google).toEqual([])
    })

    it('fails closed when the state secret is too short', async () => {
        const send = buildSender({ STATE_SECRET: btoa('short') })

        await expectPage(await send(buildAuthorizeUrl()), 500, 'Something went wrong')
        expect(output.error.mock.calls).toEqual([[{ event: 'state_secret_invalid' }]])
    })

    it('fails closed when the allowed clients are not a list', async () => {
        const send = buildSenderWithBrokenAllowlist()

        await expectPage(await send(buildAuthorizeUrl()), 500, 'Something went wrong')
    })

    it('clears the cookie and hides the cause when the grant cannot be written', async () => {
        mockGoogle()
        const broken = { get: env.OAUTH_KV.get.bind(env.OAUTH_KV), put: () => Promise.reject(new Error('KV limit exceeded')) }
        const response = await signIn(new Browser(buildSender({ OAUTH_KV: broken })))

        expect(response.headers.getSetCookie()[0]).toContain('Max-Age=0')
        await expectPage(response, 500, 'Something went wrong')
        expect(JSON.stringify(output.error.mock.calls)).not.toContain('limit exceeded')
    })
})

describe('token endpoint', () => {
    it('answers server_error when the allowed clients are not a list', async () => {
        const send = buildSenderWithBrokenAllowlist()
        const response = await postToken({ grant_type: 'authorization_code', code: 'any' }, {}, send)
        const body = await response.json()

        expect(response.status).toBe(500)
        expect(body).toEqual({ error: 'server_error' })
        expect(output.error).toHaveBeenCalledWith(expect.objectContaining({ event: 'auth_error', errorClass: 'TypeError' }))
    })

    it.each([
        ['a client outside the allowlist', { client_id: 'https://evil.example/metadata' }, {}, 'client_not_allowed'],
        ['no client', { client_id: '' }, {}, 'client_id_missing'],
        ['a client assertion', { client_assertion: 'x' }, {}, 'client_assertion'],
        ['two different clients', {}, buildBasicHeader('https://desktop.example.com/metadata'), 'client_id_mismatch'],
        [
            'a Basic client outside the allowlist',
            { client_id: '' },
            buildBasicHeader('https://evil.example/metadata'),
            'client_not_allowed',
        ],
    ])('refuses %s', async (_, fields, headers, reason) => {
        const response = await postToken({ grant_type: 'refresh_token', refresh_token: 'x', ...fields }, headers)

        expect(response.status).toBe(401)
        expect(await response.json()).toMatchObject({ error: 'invalid_client' })
        expect(output.warn.mock.calls).toEqual([[expect.objectContaining({ event: 'oauth_error', reason })]])
    })

    it('refreshes a grant of an allowed client', async () => {
        mockGoogle()
        const tokens = await obtainTokens()
        const response = await postToken({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })

        expect(response.status).toBe(200)
    })

    it('refreshes a grant while a sign-in secret is missing', async () => {
        mockGoogle()
        const tokens = await obtainTokens()
        const send = buildSender({ GOOGLE_CLIENT_SECRET: undefined })
        const response = await postToken({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }, {}, send)

        expect(response.status).toBe(200)
    })
})
