import { getOAuthApi, type OAuthProvider, type OAuthProviderOptions } from '@cloudflare/workers-oauth-provider'

import type { Bindings } from '../../context'
import type { WorkerContext } from '../../http'
import type { McpApi } from '../handler'
import { describeError, REQUEST_LOG } from '../log'
import type { SignInConfig } from '../options'
import { showConsent, submitConsent } from './authorize'
import { finishSignIn } from './callback'
import { AUTHORIZE_PATH, CALLBACK_PATH, MCP_PATH, TOKEN_PATH, type AuthContext } from './context'
import { buildClearedCookie, CONSENT_COOKIE, UPSTREAM_COOKIE } from './cookies'
import { buildMessageResponse, type PageMessage } from './pages'
import { openStateKey, readClock, StateSecretError } from './seal'

export interface SignIn extends Pick<AuthContext, 'app' | 'findUser'> {
    readonly readConfig: () => SignInConfig
    readonly readAllowedClientIds: () => readonly string[]
}

export interface WorkerCall {
    readonly request: Request
    readonly env: Bindings
    readonly context: WorkerContext
}

interface AuthRequestParts extends SignIn, Pick<AuthContext, 'origin' | 'oauth'> {}

interface ProviderInput {
    readonly origin: string
    readonly api: McpApi
    readonly signIn: SignIn
}

interface AuthRoute {
    readonly handle: (request: Request, auth: AuthContext) => Promise<Response>
    readonly cookie: string
}

export const CLOSED_SIGN_IN: Omit<SignIn, 'app'> = {
    readConfig: () => ({ googleClientId: '', googleClientSecret: '', stateSecret: '' }),
    readAllowedClientIds: () => [],
    findUser: () => Promise.resolve(undefined),
}
export const DETACHED_CONTEXT: WorkerContext = {
    props: {},
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
}
const GRANT_TTL_SECONDS = 90 * 24 * 60 * 60
const NOT_FOUND_PAGE: PageMessage = {
    title: 'Page not found',
    message: 'There is nothing at this address.',
}
const FAILURE_PAGE: PageMessage = {
    title: 'Something went wrong',
    message: 'Could not finish connecting. Try again a bit later.',
}
const AUTH_ROUTES: ReadonlyMap<string, AuthRoute> = new Map([
    [`GET ${AUTHORIZE_PATH}`, { handle: showConsent, cookie: CONSENT_COOKIE }],
    [`POST ${AUTHORIZE_PATH}`, { handle: submitConsent, cookie: CONSENT_COOKIE }],
    [`GET ${CALLBACK_PATH}`, { handle: finishSignIn, cookie: UPSTREAM_COOKIE }],
])

export function buildProviderOptions({ origin, api, signIn }: ProviderInput): OAuthProviderOptions<Bindings> {
    const options: OAuthProviderOptions<Bindings> = {
        apiRoute: MCP_PATH,
        apiHandler: { fetch: (request, _env, context) => api.fetch(request, context.props) },
        defaultHandler: {
            fetch: (request, env) => handleAuthRequest(request, { ...signIn, origin, oauth: getOAuthApi(options, env) }),
        },
        authorizeEndpoint: AUTHORIZE_PATH,
        tokenEndpoint: TOKEN_PATH,
        clientIdMetadataDocumentEnabled: true,
        clientIdMetadataDocumentFallback: false,
        refreshTokenTTL: GRANT_TTL_SECONDS,
        refreshTokenIdleTTL: GRANT_TTL_SECONDS,
        resourceMetadata: {
            resource: origin + MCP_PATH,
            authorization_servers: [origin],
            bearer_methods_supported: ['header'],
            resource_name: signIn.app.name,
        },
        onError: ({ status, code, internal: { category, reason } }) => {
            REQUEST_LOG.warn({ event: 'oauth_error', status, code, category, reason })
        },
    }
    return options
}

export function askProvider(provider: OAuthProvider<Bindings>, { request, env, context }: WorkerCall): Promise<Response> {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return provider.fetch(request, { ...env }, context as ExecutionContext)
}

async function handleAuthRequest(
    request: Request,
    { readConfig, readAllowedClientIds, ...parts }: AuthRequestParts,
): Promise<Response> {
    const route = AUTH_ROUTES.get(`${request.method} ${new URL(request.url).pathname}`)
    if (!route) return buildMessageResponse(NOT_FOUND_PAGE, 404)

    try {
        const config = readConfig()
        const allowedClientIds = readAllowedClientIds()
        const key = await openStateKey(config.stateSecret)
        const sealing = { key, origin: parts.origin, now: readClock() }
        return await route.handle(request, { ...parts, config, allowedClientIds, sealing })
    } catch (error) {
        const line =
            error instanceof StateSecretError
                ? { event: 'state_secret_invalid' }
                : { event: 'auth_error', ...describeError(error) }
        REQUEST_LOG.error(line)
        const headers = new Headers({ 'Set-Cookie': buildClearedCookie(route.cookie) })
        return buildMessageResponse(FAILURE_PAGE, 500, headers)
    }
}
