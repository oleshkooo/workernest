import { computeSha256 } from '../hash'
import { encodeBase64url, createToken } from './encoding'

const VERIFIER_BYTES = 48

export function createVerifier(): string {
    return createToken(VERIFIER_BYTES)
}

export async function buildChallenge(verifier: string): Promise<string> {
    const digest = await computeSha256(verifier)
    return encodeBase64url(digest)
}
