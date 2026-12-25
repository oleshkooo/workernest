import { AuthorizationError, authorizationErrorRedirect, CimdFetchError } from '@cloudflare/workers-oauth-provider'

import { type AuthContext, EXPIRED_PAGE, buildForbiddenPage, buildGoogleRedirectUri, redirectTo } from './context'
import { CONSENT_COOKIE, buildClearedCookie, readCookie, buildStateCookie, UPSTREAM_COOKIE } from './cookies'
import { GOOGLE_ORIGIN, buildGoogleAuthorizeUrl } from './google'
import { buildConsentPage, buildHtmlResponse, buildMessageResponse, type PageMessage } from './pages'
import { createVerifier, buildChallenge } from './pkce'
import { fitsBrowserCookie, openConsent, sealConsent, sealUpstream } from './state'

const INVALID_REQUEST_PAGE: PageMessage = {
    title: 'Invalid request',
    message: 'This connection request is not valid. Start connecting again.',
}

const UNVERIFIED_CLIENT_PAGE: PageMessage = {
    title: 'Could not verify the app',
    message: 'Could not load the details of the app that asks for access. Try again a bit later.',
}

export async function showConsent(request: Request, auth: AuthContext): Promise<Response> {
    const [clientId, ...extraClientIds] = new URL(request.url).searchParams.getAll('client_id')
    const { allowedClientIds } = auth.config
    if (clientId === undefined || extraClientIds.length > 0 || !allowedClientIds.includes(clientId)) return refuseClient(auth)

    try {
        const authRequest = await auth.oauth.parseAuthRequest(request)
        if (!allowedClientIds.includes(authRequest.clientId)) return await refuseClient(auth)

        const isStorable = fitsBrowserCookie(authRequest)
        if (!isStorable) return await buildMessageResponse(INVALID_REQUEST_PAGE, 400)

        const details = await auth.oauth.describeConsent(authRequest)
        const consent = await sealConsent(auth.sealing, authRequest)
        const cookie = buildStateCookie(CONSENT_COOKIE, consent.cookie)
        const headers = new Headers({ 'Set-Cookie': cookie })
        const page = buildConsentPage({ app: auth.app, details, handle: consent.field })
        return await buildHtmlResponse(page, {
            status: 200,
            headers,
            formTargets: ["'self'", GOOGLE_ORIGIN, new URL(details.redirectUri).origin],
        })
    } catch (error) {
        return answerAuthorizationFailure(error)
    }
}

export async function submitConsent(request: Request, auth: AuthContext): Promise<Response> {
    const clearedCookie = buildClearedCookie(CONSENT_COOKIE)
    const headers = new Headers({ 'Set-Cookie': clearedCookie })
    const fields = await request.formData().catch(() => undefined)
    const cookie = readCookie(request, CONSENT_COOKIE)
    const authRequest = await openConsent(auth.sealing, fields?.get('handle'), cookie)
    if (authRequest === undefined) return buildMessageResponse(EXPIRED_PAGE, 400, headers)

    if (fields?.get('decision') !== 'approve') {
        const denial = authorizationErrorRedirect(authRequest, 'access_denied')
        return redirectTo(denial, headers)
    }

    const verifier = createVerifier()
    const [upstream, codeChallenge] = await Promise.all([
        sealUpstream(auth.sealing, { ...authRequest, scope: [] }, verifier),
        buildChallenge(verifier),
    ])
    const upstreamCookie = buildStateCookie(UPSTREAM_COOKIE, upstream.cookie)
    headers.append('Set-Cookie', upstreamCookie)
    const location = buildGoogleAuthorizeUrl({
        clientId: auth.config.googleClientId,
        redirectUri: buildGoogleRedirectUri(auth),
        state: upstream.state,
        codeChallenge,
    })
    return redirectTo(location, headers)
}

function refuseClient(auth: AuthContext): Promise<Response> {
    const page = buildForbiddenPage(auth.app, 'This app cannot connect to')
    return buildMessageResponse(page, 400)
}

function answerAuthorizationFailure(error: unknown): Response | Promise<Response> {
    if (error instanceof AuthorizationError && error.redirectTo !== undefined) return redirectTo(error.redirectTo)
    if (error instanceof AuthorizationError) return buildMessageResponse(INVALID_REQUEST_PAGE, 400)
    if (error instanceof CimdFetchError) return buildMessageResponse(UNVERIFIED_CLIENT_PAGE, 400)

    throw error
}
