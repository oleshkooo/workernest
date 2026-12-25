import { errors, generateKeyPair, SignJWT, type CryptoKey, type JWTPayload } from 'jose'
import { beforeAll, describe, expect, it } from 'vite-plus/test'

import { AccessTokenVerifier } from './cloudflare-access'

const TEAM_DOMAIN = 'https://team-test.cloudflareaccess.com'
const AUDIENCE = 'admin-application-aud'

let privateKey: CryptoKey
let verifier: AccessTokenVerifier

const sign = (claims: JWTPayload = {}, options: { audience?: string; issuer?: string; expiresIn?: string } = {}) =>
    new SignJWT({ email: 'admin@example.com', ...claims })
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .setIssuer(options.issuer ?? TEAM_DOMAIN)
        .setAudience(options.audience ?? AUDIENCE)
        .setSubject('access-user-1')
        .setIssuedAt()
        .setExpirationTime(options.expiresIn ?? '1h')
        .sign(privateKey)

beforeAll(async () => {
    const pair = await generateKeyPair('RS256')
    privateKey = pair.privateKey
    verifier = new AccessTokenVerifier({ teamDomain: `${TEAM_DOMAIN}/`, audience: AUDIENCE, keys: async () => pair.publicKey })
})

describe('AccessTokenVerifier', () => {
    it('reads the signed-in user from a valid Access token with the email in lower case', async () => {
        const token = await sign({ email: 'Admin@Example.com' })

        await expect(verifier.verify(token)).resolves.toEqual({ subject: 'access-user-1', email: 'admin@example.com' })
    })

    it('refuses a token for another Access application or team', async () => {
        const otherApplicationToken = await sign({}, { audience: 'other-aud' })
        const otherTeamToken = await sign({}, { issuer: 'https://other.cloudflareaccess.com' })

        await expect(verifier.verify(otherApplicationToken)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
        await expect(verifier.verify(otherTeamToken)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    })

    it('refuses an expired token', async () => {
        await expect(verifier.verify(await sign({}, { expiresIn: '-1m' }))).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    })

    it('refuses a service token, which carries no email', async () => {
        await expect(verifier.verify(await sign({ email: undefined, common_name: 'ci' }))).rejects.toMatchObject({
            code: 'UNAUTHORIZED',
        })
    })

    it.each([
        ['a timeout', new errors.JWKSTimeout()],
        ['an error response', new errors.JOSEError('Expected 200 OK from the JSON Web Key Set HTTP response')],
        ['a malformed key set', new errors.JWKSInvalid()],
    ])('lets %s of the Access keys through instead of refusing the user', async (_, outage) => {
        const keysFailing = new AccessTokenVerifier({
            teamDomain: TEAM_DOMAIN,
            audience: AUDIENCE,
            keys: () => Promise.reject(outage),
        })

        await expect(keysFailing.verify(await sign())).rejects.toBe(outage)
    })
})
