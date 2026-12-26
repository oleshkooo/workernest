import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose'
import * as z from 'zod'

import { UnauthorizedError } from './errors'

export interface AccessOptions {
    readonly teamDomain: string
    readonly audience: string
    readonly keys?: JWTVerifyGetKey
}

export interface AccessIdentity {
    readonly subject: string
    readonly email: string
}

export const ACCESS_JWT_HEADER = 'cf-access-jwt-assertion'
const CERTS_PATH = '/cdn-cgi/access/certs'
const KEYS_FAILURE_CODES: ReadonlySet<string> = new Set([errors.JOSEError.code, errors.JWKSInvalid.code, errors.JWKSTimeout.code])
const claimsSchema = z.object({ sub: z.string().min(1), email: z.email() })

export class AccessTokenVerifier {
    readonly #issuer: string
    readonly #audience: string
    readonly #keys: JWTVerifyGetKey

    constructor(options: AccessOptions) {
        this.#issuer = new URL(options.teamDomain).origin
        this.#audience = options.audience
        this.#keys = options.keys ?? createRemoteJWKSet(new URL(CERTS_PATH, this.#issuer))
    }

    async verify(token: string): Promise<AccessIdentity> {
        const payload = await jwtVerify(token, this.#keys, {
            algorithms: ['RS256'],
            issuer: this.#issuer,
            audience: this.#audience,
            requiredClaims: ['sub', 'exp', 'iat'],
        }).catch((error: unknown) => {
            const isTokenRefused = error instanceof errors.JOSEError && !KEYS_FAILURE_CODES.has(error.code)
            if (isTokenRefused) throw new UnauthorizedError()
            throw error
        })
        const claims = claimsSchema.safeParse(payload.payload)
        if (!claims.success) throw new UnauthorizedError()

        return { subject: claims.data.sub, email: claims.data.email.toLowerCase() }
    }
}
