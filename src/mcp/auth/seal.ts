import * as z from 'zod'

import { base64url, fromBase64, fromBase64url, parseJsonBytes } from './encoding'

export type SealPurpose = 'consent-form' | 'consent-cookie' | 'upstream-cookie'

export interface Sealing {
    key: CryptoKey
    origin: string
}

export const STATE_TTL_SECONDS = 600
export const MAX_SEALED_LENGTH = 8192

const KEY_INFO = 'workernest sign-in state v1'
const MIN_SECRET_BYTES = 32
const IV_BYTES = 12
const CLOCK_SKEW_SECONDS = 30

const envelopeSchema = z.object({ exp: z.number().int(), data: z.unknown() })

let cachedKey: { secret: string; key: Promise<CryptoKey> } | undefined

export function readClock(): number {
    return Math.floor(Date.now() / 1000)
}

export async function openStateKey(secret: string): Promise<CryptoKey> {
    const bytes = fromBase64(secret)
    if (bytes === undefined || bytes.length < MIN_SECRET_BYTES) throw new StateSecretError()

    if (cachedKey?.secret !== secret) cachedKey = { secret, key: deriveKey(bytes) }
    return cachedKey.key
}

export async function seal(sealing: Sealing, purpose: SealPurpose, data: unknown, now: number): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
    const plain = new TextEncoder().encode(JSON.stringify({ exp: now + STATE_TTL_SECONDS, data }))
    const sealed = new Uint8Array(await crypto.subtle.encrypt(cipherParams(sealing, purpose, iv), sealing.key, plain))
    const joined = new Uint8Array(IV_BYTES + sealed.length)
    joined.set(iv)
    joined.set(sealed, IV_BYTES)
    return base64url(joined)
}

export async function unseal<T>(
    sealing: Sealing,
    purpose: SealPurpose,
    value: string | null | undefined,
    schema: z.ZodType<T>,
    now: number,
): Promise<T | undefined> {
    const bytes = typeof value === 'string' && value.length <= MAX_SEALED_LENGTH ? fromBase64url(value) : undefined
    if (bytes === undefined || bytes.length <= IV_BYTES) return undefined
    const iv = bytes.slice(0, IV_BYTES)
    const plain = await crypto.subtle
        .decrypt(cipherParams(sealing, purpose, iv), sealing.key, bytes.slice(IV_BYTES))
        .catch(() => undefined)
    if (plain === undefined) return undefined
    const envelope = envelopeSchema.safeParse(parseJsonBytes(plain))
    if (!envelope.success) return undefined
    const { exp, data } = envelope.data
    if (exp <= now || exp > now + STATE_TTL_SECONDS + CLOCK_SKEW_SECONDS) return undefined
    const parsed = schema.safeParse(data)
    return parsed.success ? parsed.data : undefined
}

async function deriveKey(secret: Uint8Array): Promise<CryptoKey> {
    const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
    return crypto.subtle.deriveKey(
        {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: new Uint8Array(),
            info: new TextEncoder().encode(KEY_INFO),
        },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
    )
}

function cipherParams(sealing: Sealing, purpose: SealPurpose, iv: Uint8Array): SubtleCryptoEncryptAlgorithm {
    const additionalData = new TextEncoder().encode(JSON.stringify([sealing.origin, purpose]))
    return { name: 'AES-GCM', iv, additionalData }
}

export class StateSecretError extends Error {
    override readonly name = 'StateSecretError'

    constructor() {
        super('stateSecret must be at least 32 bytes encoded as base64')
    }
}
