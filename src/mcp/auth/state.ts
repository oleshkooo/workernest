import type { AuthRequest } from '@cloudflare/workers-oauth-provider'
import * as z from 'zod'

import { createToken } from './encoding'
import { type Sealing, seal, unseal } from './seal'

const NONCE_BYTES = 32
const UPSTREAM_STATE_BYTES = 32
const MAX_REQUEST_BYTES = 2048

const authRequestSchema = z.object({
    responseType: z.string(),
    clientId: z.string(),
    redirectUri: z.string(),
    scope: z.array(z.string()),
    state: z.string(),
    codeChallenge: z.string().optional(),
    codeChallengeMethod: z.string().optional(),
    resource: z.string().optional(),
    issuer: z.string().optional(),
})
const consentFieldSchema = z.object({ request: authRequestSchema, nonce: z.string() })
const consentCookieSchema = z.object({ nonce: z.string() })
const upstreamSchema = z.object({
    request: authRequestSchema,
    verifier: z.string(),
    state: z.string(),
})

export function fitsBrowserCookie(request: AuthRequest): boolean {
    return new TextEncoder().encode(JSON.stringify(request)).length <= MAX_REQUEST_BYTES
}

export async function sealConsent(
    sealing: Sealing,
    request: AuthRequest,
    now: number,
): Promise<{ field: string; cookie: string }> {
    const nonce = createToken(NONCE_BYTES)
    const [field, cookie] = await Promise.all([
        seal(sealing, 'consent-form', { request, nonce }, now),
        seal(sealing, 'consent-cookie', { nonce }, now),
    ])
    return { field, cookie }
}

export async function openConsent(
    sealing: Sealing,
    field: unknown,
    cookie: string | undefined,
    now: number,
): Promise<AuthRequest | undefined> {
    if (typeof field !== 'string') return undefined
    const [consent, binding] = await Promise.all([
        unseal(sealing, 'consent-form', field, consentFieldSchema, now),
        unseal(sealing, 'consent-cookie', cookie, consentCookieSchema, now),
    ])
    if (consent === undefined || binding === undefined) return undefined
    return sameText(consent.nonce, binding.nonce) ? consent.request : undefined
}

export async function sealUpstream(
    sealing: Sealing,
    request: AuthRequest,
    verifier: string,
    now: number,
): Promise<{ cookie: string; state: string }> {
    const state = createToken(UPSTREAM_STATE_BYTES)
    return {
        state,
        cookie: await seal(sealing, 'upstream-cookie', { request, verifier, state }, now),
    }
}

export async function openUpstream(
    sealing: Sealing,
    cookie: string | undefined,
    state: string | null,
    now: number,
): Promise<{ request: AuthRequest; verifier: string } | undefined> {
    const upstream = await unseal(sealing, 'upstream-cookie', cookie, upstreamSchema, now)
    if (upstream === undefined || state === null || !sameText(upstream.state, state)) {
        return undefined
    }
    return { request: upstream.request, verifier: upstream.verifier }
}

function sameText(left: string, right: string): boolean {
    const leftBytes = new TextEncoder().encode(left)
    const rightBytes = new TextEncoder().encode(right)
    return leftBytes.length === rightBytes.length && crypto.subtle.timingSafeEqual(leftBytes, rightBytes)
}
