import { describeError, REQUEST_LOG } from '../log'
import { TOKEN_PATH } from './context'

enum TokenClientRefusal {
    Assertion = 'client_assertion',
    IdMissing = 'client_id_missing',
    IdMismatch = 'client_id_mismatch',
    NotAllowed = 'client_not_allowed',
}

enum TokenErrorCode {
    InvalidClient = 'invalid_client',
    ServerError = 'server_error',
}

interface TokenError {
    readonly status: number
    readonly code: TokenErrorCode
    readonly challenge?: string | undefined
}

const BASIC_CHALLENGE = 'Basic realm="OAuth"'
const BLANK_REGEX = /[ \t]/
const MALFORMED_CLIENT_ID = ''
const PREFLIGHT_CACHE_SECONDS = 24 * 60 * 60

export async function refuseTokenClient(
    request: Request,
    readAllowedClientIds: () => readonly string[],
): Promise<Response | undefined> {
    if (request.method !== 'POST' || new URL(request.url).pathname !== TOKEN_PATH) return undefined

    let allowedClientIds: readonly string[]
    try {
        allowedClientIds = readAllowedClientIds()
    } catch (error) {
        REQUEST_LOG.error({ event: 'auth_error', ...describeError(error) })
        return buildTokenError(request, { status: 500, code: TokenErrorCode.ServerError })
    }

    return checkTokenClient(request, allowedClientIds)
}

async function checkTokenClient(request: Request, allowedClientIds: readonly string[]): Promise<Response | undefined> {
    const basicClientId = readBasicClientId(request.headers.get('Authorization'))
    const reason = await findClientRefusal(request, allowedClientIds, basicClientId)
    if (reason === undefined) return undefined

    const refusal: TokenError = {
        status: 401,
        code: TokenErrorCode.InvalidClient,
        challenge: basicClientId === undefined ? undefined : BASIC_CHALLENGE,
    }
    const { status, code } = refusal
    REQUEST_LOG.warn({ event: 'oauth_error', status, code, category: 'client-allowlist', reason })
    return buildTokenError(request, refusal)
}

async function findClientRefusal(
    request: Request,
    allowedClientIds: readonly string[],
    basicClientId: string | undefined,
): Promise<TokenClientRefusal | undefined> {
    const fields = await request
        .clone()
        .formData()
        .catch(() => undefined)
    if (fields?.has('client_assertion') === true) return TokenClientRefusal.Assertion

    const named = [readFormClientId(fields), basicClientId]
    const [clientId, otherClientId] = named.filter(value => value !== undefined)
    if (clientId === undefined) return TokenClientRefusal.IdMissing
    if (otherClientId !== undefined && otherClientId !== clientId) return TokenClientRefusal.IdMismatch

    return allowedClientIds.includes(clientId) ? undefined : TokenClientRefusal.NotAllowed
}

function readFormClientId(fields: FormData | undefined): string | undefined {
    const value = fields?.get('client_id')
    if (value === undefined || value === null || value === '') return undefined

    return typeof value === 'string' ? value : MALFORMED_CLIENT_ID
}

function readBasicClientId(header: string | null): string | undefined {
    if (header === null) return undefined

    const schemeEnd = header.search(BLANK_REGEX)
    const scheme = schemeEnd === -1 ? header : header.slice(0, schemeEnd)
    if (scheme.toLowerCase() !== 'basic') return undefined

    const encoded = schemeEnd === -1 ? '' : header.slice(schemeEnd).trim()
    return decodeBasicClientId(encoded)
}

function decodeBasicClientId(encoded: string): string {
    if (encoded === '' || BLANK_REGEX.test(encoded)) return MALFORMED_CLIENT_ID

    try {
        const credentials = atob(encoded)
        const separator = credentials.indexOf(':')
        if (separator === -1) return MALFORMED_CLIENT_ID

        return decodeURIComponent(credentials.slice(0, separator).replaceAll('+', ' '))
    } catch {
        return MALFORMED_CLIENT_ID
    }
}

function buildTokenError(request: Request, { status, code, challenge }: TokenError): Response {
    const headers = new Headers({ 'Cache-Control': 'no-store', Pragma: 'no-cache' })
    if (challenge !== undefined) headers.set('WWW-Authenticate', challenge)
    const origin = request.headers.get('Origin')
    if (origin) {
        headers.set('Access-Control-Allow-Origin', origin)
        headers.set('Access-Control-Allow-Methods', '*')
        headers.set('Access-Control-Allow-Headers', 'Authorization, *')
        headers.set('Access-Control-Max-Age', String(PREFLIGHT_CACHE_SECONDS))
        headers.set('Vary', 'Origin')
        headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate, Retry-After')
    }
    return Response.json({ error: code }, { status, headers })
}
