import { sha256 } from '../hash'
import { base64url, createToken } from './encoding'

const VERIFIER_BYTES = 48

export function createVerifier(): string {
    return createToken(VERIFIER_BYTES)
}

export async function buildChallenge(verifier: string): Promise<string> {
    const digest = await sha256(verifier)
    return base64url(digest)
}
