import { STATE_TTL_SECONDS } from './seal'

export const CONSENT_COOKIE = '__Host-mcp-consent'
export const UPSTREAM_COOKIE = '__Host-mcp-upstream'

const COOKIE_ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Lax'

export function readCookie(request: Request, name: string): string | undefined {
    for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
        const separator = part.indexOf('=')
        if (separator !== -1 && part.slice(0, separator).trim() === name) {
            return part.slice(separator + 1).trim()
        }
    }
    return undefined
}

export function buildStateCookie(name: string, value: string): string {
    return `${name}=${value}; ${COOKIE_ATTRIBUTES}; Max-Age=${STATE_TTL_SECONDS}`
}

export function buildClearedCookie(name: string): string {
    return `${name}=; ${COOKIE_ATTRIBUTES}; Max-Age=0`
}
