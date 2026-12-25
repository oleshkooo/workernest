import { AuthorizationError, authorizationErrorRedirect, CimdFetchError } from '@cloudflare/workers-oauth-provider'

import { type AuthContext, EXPIRED_PAGE, buildForbiddenPage, buildGoogleRedirectUri, redirectTo } from './context'
import { CONSENT_COOKIE, clearedCookie, readCookie, stateCookie, UPSTREAM_COOKIE } from './cookies'
import { GOOGLE_ORIGIN, buildGoogleAuthorizeUrl } from './google'
import { buildConsentPage, buildHtmlResponse, buildMessageResponse, type PageMessage } from './pages'
import { createVerifier, buildChallenge } from './pkce'
import { readClock } from './seal'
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
    if (clientId === undefined || extraClientIds.length > 0 || !auth.config.allowedClientIds.includes(clientId)) {
        return refuseClient(auth)
    }
    try {
        const authRequest = await auth.oauth.parseAuthRequest(request)
        if (!auth.config.allowedClientIds.includes(authRequest.clientId)) return await refuseClient(auth)
        if (!fitsBrowserCookie(authRequest)) return await buildMessageResponse(INVALID_REQUEST_PAGE, 400)
        const details = await auth.oauth.describeConsent(authRequest)
        const consent = await sealConsent(auth.sealing, authRequest, readClock())
        const headers = new Headers({ 'Set-Cookie': stateCookie(CONSENT_COOKIE, consent.cookie) })
        return await buildHtmlResponse(buildConsentPage({ app: auth.app, details, handle: consent.field }), {
            status: 200,
            headers,
            formTargets: ["'self'", GOOGLE_ORIGIN, new URL(details.redirectUri).origin],
        })
    } catch (error) {
        return answerAuthorizationFailure(error)
    }
}

export async function submitConsent(request: Request, auth: AuthContext): Promise<Response> {
    const headers = new Headers({ 'Set-Cookie': clearedCookie(CONSENT_COOKIE) })
    const fields = await request.formData().catch(() => undefined)
    const now = readClock()
    const authRequest = await openConsent(auth.sealing, fields?.get('handle'), readCookie(request, CONSENT_COOKIE), now)
    if (authRequest === undefined) return buildMessageResponse(EXPIRED_PAGE, 400, headers)
    if (fields?.get('decision') !== 'approve') {
        return redirectTo(authorizationErrorRedirect(authRequest, 'access_denied'), headers)
    }
    const verifier = createVerifier()
    const [upstream, codeChallenge] = await Promise.all([
        sealUpstream(auth.sealing, { ...authRequest, scope: [] }, verifier, now),
        buildChallenge(verifier),
    ])
    headers.append('Set-Cookie', stateCookie(UPSTREAM_COOKIE, upstream.cookie))
    const location = buildGoogleAuthorizeUrl({
        clientId: auth.config.googleClientId,
        redirectUri: buildGoogleRedirectUri(auth),
        state: upstream.state,
        codeChallenge,
    })
    return redirectTo(location, headers)
}

function refuseClient(auth: AuthContext): Promise<Response> {
    return buildMessageResponse(buildForbiddenPage(auth.app, 'This app cannot connect to'), 400)
}

function answerAuthorizationFailure(error: unknown): Response | Promise<Response> {
    if (error instanceof AuthorizationError && error.redirectTo !== undefined) {
        return redirectTo(error.redirectTo)
    }
    if (error instanceof AuthorizationError) return buildMessageResponse(INVALID_REQUEST_PAGE, 400)
    if (error instanceof CimdFetchError) return buildMessageResponse(UNVERIFIED_CLIENT_PAGE, 400)
    throw error
}
