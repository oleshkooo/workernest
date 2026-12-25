import { authorizationErrorRedirect } from '@cloudflare/workers-oauth-provider'

import { REQUEST_LOG } from '../log'
import { type AuthContext, EXPIRED_PAGE, buildForbiddenPage, buildGoogleRedirectUri, redirectTo } from './context'
import { clearedCookie, readCookie, UPSTREAM_COOKIE } from './cookies'
import { fetchGoogleAccount, GoogleError, type GoogleAccount } from './google'
import { buildMessageResponse } from './pages'
import { readClock } from './seal'
import { openUpstream } from './state'

export async function finishSignIn(request: Request, auth: AuthContext): Promise<Response> {
    const headers = new Headers({ 'Set-Cookie': clearedCookie(UPSTREAM_COOKIE) })
    const params = new URL(request.url).searchParams
    const upstream = await openUpstream(auth.sealing, readCookie(request, UPSTREAM_COOKIE), params.get('state'), readClock())
    if (upstream === undefined) return buildMessageResponse(EXPIRED_PAGE, 400, headers)
    const code = params.get('code')
    if (params.has('error') || code === null) {
        return redirectTo(authorizationErrorRedirect(upstream.request, 'access_denied'), headers)
    }
    let account: GoogleAccount | undefined
    try {
        account = await fetchAccount(auth, code, upstream.verifier)
    } catch (error) {
        if (!(error instanceof GoogleError)) throw error
        REQUEST_LOG.error({ event: 'google_error', status: error.status, reason: error.reason })
        return redirectTo(authorizationErrorRedirect(upstream.request, 'server_error'), headers)
    }
    const user = account && (await auth.findUser(account))
    if (!account || !user) {
        REQUEST_LOG.info({ event: 'sign_in_refused' })
        return buildMessageResponse(buildForbiddenPage(auth.app, 'This Google account does not have access to'), 403, headers)
    }
    const authorization = await auth.oauth.completeAuthorization({
        request: upstream.request,
        userId: user.id,
        metadata: {},
        scope: upstream.request.scope,
        props: account,
    })
    return redirectTo(authorization.redirectTo, headers)
}

function fetchAccount(auth: AuthContext, code: string, verifier: string): Promise<GoogleAccount | undefined> {
    return fetchGoogleAccount({
        clientId: auth.config.googleClientId,
        clientSecret: auth.config.googleClientSecret,
        code,
        verifier,
        redirectUri: buildGoogleRedirectUri(auth),
        now: readClock(),
    })
}
