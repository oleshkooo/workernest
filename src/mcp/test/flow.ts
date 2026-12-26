import { env, exports } from 'cloudflare:workers'
import { vi } from 'vite-plus/test'
import * as z from 'zod'

import { createApp } from '../../index'
import type { McpOptions } from '../options'
import { mintAccessToken } from '../testing'
import { buildAppOptions, mcpOptions, ThingModule } from './app'
import { TEST_BINDINGS } from './bindings'

type FetchHandler = (request: Request) => Response | undefined | Promise<Response | undefined>
type Send = (url: string, init?: RequestInit) => Promise<Response>

interface Decision {
    readonly handle: string
    readonly decision?: 'approve' | 'deny'
    readonly origin?: string
}

interface GoogleMock {
    readonly claims?: Readonly<Record<string, unknown>>
    readonly tokenError?: string
}

export const ORIGIN = 'https://things.example.com'
export const OTHER_ORIGIN = 'https://other.example.com'
export const MCP_URL = `${ORIGIN}/mcp`
export const CLIENT_ID = 'https://client.example.com/metadata'
export const CLIENT_REDIRECT_URI = 'https://client.example.com/callback'
export const CLIENT_STATE = 'client-state-7f3a'
export const CLIENT_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
export const GOOGLE_CODE = 'google-code-5d1e'
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const MEMBER = { googleSub: '100', email: 'member@gmail.com' }
export const MEMBER_ID = `google-${MEMBER.googleSub}`
const member = { id: MEMBER_ID, email: MEMBER.email }
const CLIENT_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
const LEGACY_VERSION = '2025-11-25'
const HANDLE_REGEX = /name="handle" value="([^"]+)"/
const tokensSchema = z.object({ access_token: z.string(), refresh_token: z.string(), resource: z.string() })

export function silenceConsole() {
    return {
        info: vi.spyOn(console, 'info').mockImplementation(() => undefined),
        warn: vi.spyOn(console, 'warn').mockImplementation(() => undefined),
        error: vi.spyOn(console, 'error').mockImplementation(() => undefined),
    }
}

export async function clearStorage(): Promise<void> {
    const { keys } = await env.OAUTH_KV.list()
    await Promise.all(keys.map(({ name }) => env.OAUTH_KV.delete(name)))
}

export async function listStoredKeys(): Promise<string[]> {
    const { keys } = await env.OAUTH_KV.list()
    return keys.map(({ name }) => name)
}

export function interceptFetch(handler: FetchHandler): void {
    const current = globalThis.fetch
    const next = vi.isMockFunction(current) ? current.getMockImplementation() : undefined
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const request = new Request(input, init)
        const answered = await handler(request.clone())
        if (answered) return answered
        if (next) return next(request)
        throw new TypeError(`Outbound fetch blocked in tests: ${request.url}`)
    })
}

export function mockClient(document: Readonly<Record<string, unknown>> = {}): void {
    interceptFetch(({ url }) => {
        if (url !== CLIENT_ID) return undefined
        return Response.json({
            client_id: CLIENT_ID,
            client_name: 'Test client',
            redirect_uris: [CLIENT_REDIRECT_URI],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
            ...document,
        })
    })
}

export function mockGoogle({ claims = {}, tokenError }: GoogleMock = {}): FormData[] {
    const requests: FormData[] = []
    interceptFetch(async request => {
        if (request.url !== GOOGLE_TOKEN_URL) return undefined
        requests.push(await request.formData())
        if (tokenError) return Response.json({ error: tokenError }, { status: 400 })
        return Response.json({ id_token: buildIdToken(claims) })
    })
    return requests
}

function buildIdToken(claims: Readonly<Record<string, unknown>>): string {
    const payload = {
        iss: 'https://accounts.google.com',
        aud: TEST_BINDINGS.GOOGLE_CLIENT_ID,
        exp: Math.floor(Date.now() / 1000) + 3600,
        sub: MEMBER.googleSub,
        email: MEMBER.email,
        email_verified: true,
        ...claims,
    }
    return ['{}', JSON.stringify(payload), 'signature'].map(part => btoa(part).replaceAll('=', '')).join('.')
}

export function sendToWorker(url: string, init?: RequestInit): Promise<Response> {
    const request = new Request(url, { redirect: 'manual', ...init })
    return exports.default.fetch(request)
}

export function buildSender(bindings: Readonly<Record<string, unknown>>, options?: Partial<McpOptions<typeof member>>): Send {
    const app = createApp(ThingModule, buildAppOptions(options))
    const context = { props: {}, waitUntil: () => undefined, passThroughOnException: () => undefined }
    return (url, init) => app.fetch(new Request(url, { redirect: 'manual', ...init }), { ...env, ...bindings }, context)
}

export class Browser {
    readonly cookies = new Map<string, string>()

    constructor(private readonly send: Send = sendToWorker) {}

    async open(url: string, init: RequestInit = {}): Promise<Response> {
        const headers = new Headers(init.headers)
        headers.set('Cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '))
        const response = await this.send(url, { ...init, headers })
        for (const line of response.headers.getSetCookie()) this.#storeCookie(line)
        return response
    }

    #storeCookie(line: string): void {
        const [pair = ''] = line.split(';')
        const separator = pair.indexOf('=')
        const name = pair.slice(0, separator)
        if (line.includes('Max-Age=0')) this.cookies.delete(name)
        else this.cookies.set(name, pair.slice(separator + 1))
    }
}

export function buildAuthorizeUrl(changes: Readonly<Record<string, string>> = {}): string {
    const params = new URLSearchParams({
        response_type: 'code',
        client_id: CLIENT_ID,
        redirect_uri: CLIENT_REDIRECT_URI,
        state: CLIENT_STATE,
        resource: MCP_URL,
        code_challenge: CLIENT_CHALLENGE,
        code_challenge_method: 'S256',
        ...changes,
    })
    return `${ORIGIN}/authorize?${params.toString()}`
}

export async function openConsent(browser: Browser): Promise<string> {
    mockClient()
    const page = await browser.open(buildAuthorizeUrl())
    const html = await page.text()
    const handle = HANDLE_REGEX.exec(html)?.[1]
    if (!handle) throw new Error(`No consent handle, status ${page.status}`)
    return handle
}

export function decide(browser: Browser, { handle, decision = 'approve', origin = ORIGIN }: Decision): Promise<Response> {
    return browser.open(`${origin}/authorize`, { method: 'POST', body: new URLSearchParams({ handle, decision }) })
}

export async function approve(browser: Browser): Promise<URL> {
    const handle = await openConsent(browser)
    const response = await decide(browser, { handle })
    return readLocation(response)
}

export function returnFromGoogle(browser: Browser, params: Readonly<Record<string, string>>, origin = ORIGIN): Promise<Response> {
    return browser.open(`${origin}/callback?${new URLSearchParams(params).toString()}`)
}

export async function signIn(browser = new Browser()): Promise<Response> {
    const google = await approve(browser)
    return returnFromGoogle(browser, { code: GOOGLE_CODE, state: google.searchParams.get('state') ?? '' })
}

export function readLocation(response: Response): URL {
    const location = response.headers.get('Location')
    if (!location) throw new Error(`No Location header, status ${response.status}`)
    return new URL(location)
}

export async function redeemCode(code: string): Promise<z.infer<typeof tokensSchema>> {
    const response = await postToken({ grant_type: 'authorization_code', code, redirect_uri: CLIENT_REDIRECT_URI })
    return tokensSchema.parse(await response.json())
}

export async function obtainTokens() {
    const response = await signIn()
    const code = readLocation(response).searchParams.get('code') ?? ''
    return redeemCode(code)
}

export function postToken(
    fields: Readonly<Record<string, string>>,
    headers: Readonly<Record<string, string>> = {},
    send: Send = sendToWorker,
) {
    const body = new URLSearchParams({ client_id: CLIENT_ID, code_verifier: CLIENT_VERIFIER, resource: MCP_URL, ...fields })
    return send(`${ORIGIN}/oauth/token`, { method: 'POST', headers, body })
}

export function mintToken(props: unknown = MEMBER, userId = MEMBER_ID): Promise<string> {
    return mintAccessToken({ app: mcpOptions, env, origin: ORIGIN, userId, props })
}

export function buildRpcRequest(token: string, method: string, params: Readonly<Record<string, unknown>> = {}): RequestInit {
    return {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(method === 'initialize' ? {} : { 'MCP-Protocol-Version': LEGACY_VERSION }),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }
}
