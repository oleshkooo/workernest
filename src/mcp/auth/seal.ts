import * as z from 'zod'

import { decodeBase64, encodeBase64url, parseJsonBytes } from './encoding'

export enum SealPurpose {
    ConsentForm = 'consent-form',
    ConsentCookie = 'consent-cookie',
    UpstreamCookie = 'upstream-cookie',
}

export interface Sealing {
    readonly key: CryptoKey
    readonly origin: string
    readonly now: number
}

interface SealedContent<T> {
    readonly purpose: SealPurpose
    readonly schema: z.ZodType<T>
}

export const STATE_TTL_SECONDS = 600
const MAX_SEALED_LENGTH = 8192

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
    const bytes = decodeBase64(secret, 'base64')
    if (bytes === undefined || bytes.length < MIN_SECRET_BYTES) throw new StateSecretError()

    if (cachedKey?.secret !== secret) cachedKey = { secret, key: deriveKey(bytes) }
    return cachedKey.key
}

export async function seal(sealing: Sealing, purpose: SealPurpose, data: unknown): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
    const envelope = JSON.stringify({ exp: sealing.now + STATE_TTL_SECONDS, data })
    const plain = new TextEncoder().encode(envelope)
    const params = buildCipherParams(sealing, purpose, iv)
    const encrypted = await crypto.subtle.encrypt(params, sealing.key, plain)
    const sealed = new Uint8Array(encrypted)
    const joined = new Uint8Array(IV_BYTES + sealed.length)
    joined.set(iv)
    joined.set(sealed, IV_BYTES)
    return encodeBase64url(joined)
}

export async function unseal<T>(
    sealing: Sealing,
    { purpose, schema }: SealedContent<T>,
    value: string | undefined,
): Promise<T | undefined> {
    const bytes = value !== undefined && value.length <= MAX_SEALED_LENGTH ? decodeBase64(value, 'base64url') : undefined
    if (bytes === undefined || bytes.length <= IV_BYTES) return undefined

    const iv = bytes.slice(0, IV_BYTES)
    const params = buildCipherParams(sealing, purpose, iv)
    const plain = await crypto.subtle.decrypt(params, sealing.key, bytes.slice(IV_BYTES)).catch(() => undefined)
    if (plain === undefined) return undefined

    const content = parseJsonBytes(plain)
    const envelope = envelopeSchema.safeParse(content)
    if (!envelope.success) return undefined

    const { exp, data } = envelope.data
    const { now } = sealing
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

function buildCipherParams(sealing: Sealing, purpose: SealPurpose, iv: Uint8Array): SubtleCryptoEncryptAlgorithm {
    const additionalData = new TextEncoder().encode(JSON.stringify([sealing.origin, purpose]))
    return { name: 'AES-GCM', iv, additionalData }
}

export class StateSecretError extends Error {
    override readonly name = 'StateSecretError'

    constructor() {
        super('stateSecret must be at least 32 bytes encoded as base64')
    }
}
