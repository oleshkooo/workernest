import type { AuthRequest } from '@cloudflare/workers-oauth-provider'
import * as z from 'zod'

import { createToken } from './encoding'
import { seal, SealPurpose, unseal, type Sealing } from './seal'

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

export async function sealConsent(sealing: Sealing, request: AuthRequest): Promise<{ field: string; cookie: string }> {
    const nonce = createToken(NONCE_BYTES)
    const [field, cookie] = await Promise.all([
        seal(sealing, SealPurpose.ConsentForm, { request, nonce }),
        seal(sealing, SealPurpose.ConsentCookie, { nonce }),
    ])
    return { field, cookie }
}

export async function openConsent(
    sealing: Sealing,
    field: unknown,
    cookie: string | undefined,
): Promise<AuthRequest | undefined> {
    if (typeof field !== 'string') return undefined

    const [consent, binding] = await Promise.all([
        unseal(sealing, { purpose: SealPurpose.ConsentForm, schema: consentFieldSchema }, field),
        unseal(sealing, { purpose: SealPurpose.ConsentCookie, schema: consentCookieSchema }, cookie),
    ])
    if (consent === undefined || binding === undefined) return undefined

    return isSameText(consent.nonce, binding.nonce) ? consent.request : undefined
}

export async function sealUpstream(
    sealing: Sealing,
    request: AuthRequest,
    verifier: string,
): Promise<{ cookie: string; state: string }> {
    const state = createToken(UPSTREAM_STATE_BYTES)
    const cookie = await seal(sealing, SealPurpose.UpstreamCookie, { request, verifier, state })
    return { state, cookie }
}

export async function openUpstream(
    sealing: Sealing,
    cookie: string | undefined,
    state: string | null,
): Promise<{ request: AuthRequest; verifier: string } | undefined> {
    const upstream = await unseal(sealing, { purpose: SealPurpose.UpstreamCookie, schema: upstreamSchema }, cookie)
    if (upstream === undefined || state === null || !isSameText(upstream.state, state)) return undefined

    return { request: upstream.request, verifier: upstream.verifier }
}

function isSameText(left: string, right: string): boolean {
    const leftBytes = new TextEncoder().encode(left)
    const rightBytes = new TextEncoder().encode(right)
    return leftBytes.length === rightBytes.length && crypto.subtle.timingSafeEqual(leftBytes, rightBytes)
}
