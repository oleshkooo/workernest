import * as z from 'zod'

import { decodeBase64, parseJsonBytes } from './encoding'

enum GoogleErrorReason {
    InvalidClient = 'invalid_client',
    InvalidGrant = 'invalid_grant',
    InvalidRequest = 'invalid_request',
    RedirectUriMismatch = 'redirect_uri_mismatch',
    UnauthorizedClient = 'unauthorized_client',
    BadIdToken = 'bad_id_token',
    Network = 'network',
    Timeout = 'timeout',
    Other = 'other',
}

export type GoogleAccount = z.infer<typeof googleAccountSchema>

export const GOOGLE_ORIGIN = 'https://accounts.google.com'

const AUTHORIZE_URL = `${GOOGLE_ORIGIN}/o/oauth2/v2/auth`
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'openid email'
const TIMEOUT_MS = 10_000
const CLOCK_SKEW_SECONDS = 60
const GMAIL_SUFFIX = '@gmail.com'
const GOOGLE_OAUTH_ERRORS = [
    GoogleErrorReason.InvalidClient,
    GoogleErrorReason.InvalidGrant,
    GoogleErrorReason.InvalidRequest,
    GoogleErrorReason.RedirectUriMismatch,
    GoogleErrorReason.UnauthorizedClient,
] as const

const googleIdSchema = z.string().regex(/^\d+$/)

export const googleAccountSchema = z.strictObject({ googleSub: googleIdSchema, email: z.string().min(1) })
const tokenSchema = z.object({ id_token: z.string().min(1) })
const oauthErrorSchema = z.object({ error: z.enum(GOOGLE_OAUTH_ERRORS) })
const claimsSchema = z.object({
    iss: z.enum([GOOGLE_ORIGIN, 'accounts.google.com']),
    aud: z.string(),
    exp: z.number(),
    sub: googleIdSchema,
    email: z.string().min(1),
    email_verified: z.boolean(),
    hd: z.string().min(1).optional(),
})

export function buildGoogleAuthorizeUrl(input: {
    clientId: string
    redirectUri: string
    state: string
    codeChallenge: string
}): string {
    const url = new URL(AUTHORIZE_URL)
    url.search = new URLSearchParams({
        client_id: input.clientId,
        redirect_uri: input.redirectUri,
        response_type: 'code',
        scope: SCOPE,
        state: input.state,
        code_challenge: input.codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
    }).toString()
    return url.href
}

export async function fetchGoogleAccount(input: {
    clientId: string
    clientSecret: string
    code: string
    verifier: string
    redirectUri: string
    now: number
}): Promise<GoogleAccount | undefined> {
    const response = await postToGoogle({
        client_id: input.clientId,
        client_secret: input.clientSecret,
        code: input.code,
        code_verifier: input.verifier,
        redirect_uri: input.redirectUri,
        grant_type: 'authorization_code',
    })
    const idToken = await readIdToken(response)
    const payload = parseIdToken(idToken)
    const claims = claimsSchema.safeParse(payload)
    if (!claims.success || claims.data.aud !== input.clientId || claims.data.exp + CLOCK_SKEW_SECONDS <= input.now) {
        throw new GoogleError(response.status, GoogleErrorReason.BadIdToken)
    }

    const email = normalizeEmail(claims.data.email)
    return ownsEmail(email, claims.data) ? { googleSub: claims.data.sub, email } : undefined
}

export function normalizeEmail(email: string): string {
    return email.trim().toLowerCase()
}

function ownsEmail(email: string, claims: { email_verified: boolean; hd?: string }): boolean {
    return claims.email_verified && (email.endsWith(GMAIL_SUFFIX) || claims.hd !== undefined)
}

async function postToGoogle(fields: Record<string, string>): Promise<Response> {
    try {
        return await fetch(TOKEN_URL, {
            method: 'POST',
            headers: { Accept: 'application/json' },
            body: new URLSearchParams(fields),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        })
    } catch (error) {
        throw new GoogleError(null, isTimeout(error) ? GoogleErrorReason.Timeout : GoogleErrorReason.Network)
    }
}

async function readIdToken(response: Response): Promise<string> {
    const body: unknown = await response.json().catch(() => undefined)
    const parsed = tokenSchema.safeParse(body)
    if (response.ok && parsed.success) return parsed.data.id_token

    const oauthError = oauthErrorSchema.safeParse(body)
    throw new GoogleError(response.status, oauthError.success ? oauthError.data.error : GoogleErrorReason.Other)
}

function parseIdToken(idToken: string): unknown {
    const [, payload, signature, ...rest] = idToken.split('.')
    if (payload === undefined || signature === undefined || rest.length > 0) return undefined

    const bytes = decodeBase64(payload, 'base64url')
    return bytes === undefined ? undefined : parseJsonBytes(bytes)
}

function isTimeout(error: unknown): boolean {
    return error instanceof Error && error.name === 'TimeoutError'
}

export class GoogleError extends Error {
    override readonly name = 'GoogleError'
    readonly status: number | null
    readonly reason: GoogleErrorReason

    constructor(status: number | null, reason: GoogleErrorReason) {
        super(`Google sign-in failed: ${reason}`)
        this.status = status
        this.reason = reason
    }
}
