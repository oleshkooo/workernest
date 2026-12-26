import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'

import type { McpApp, McpUser, SignInConfig } from '../options'
import type { GoogleAccount } from './google'
import type { PageMessage } from './pages'
import type { Sealing } from './seal'

export type FindUser = (account: GoogleAccount) => Promise<McpUser | undefined>

export interface AuthContext {
    readonly app: McpApp
    readonly config: SignInConfig
    readonly allowedClientIds: readonly string[]
    readonly findUser: FindUser
    readonly oauth: OAuthHelpers
    readonly origin: string
    readonly sealing: Sealing
}

export const AUTHORIZE_PATH = '/authorize'
export const CALLBACK_PATH = '/callback'
export const MCP_PATH = '/mcp'
export const TOKEN_PATH = '/oauth/token'
export const EXPIRED_PAGE: PageMessage = {
    title: 'This link has expired',
    message: 'This connection was already used, has expired, or was started in another browser. Start connecting again.',
}

export function buildGoogleRedirectUri({ origin }: Pick<AuthContext, 'origin'>): string {
    return origin + CALLBACK_PATH
}

export function buildForbiddenPage({ title }: McpApp, message: string): PageMessage {
    return { title: 'Access denied', message: `${message} “${title}”.` }
}

export function redirectTo(location: string, headers?: Headers): Response {
    const redirectHeaders = new Headers(headers)
    redirectHeaders.set('Location', location)
    redirectHeaders.set('Cache-Control', 'no-store')
    return new Response(null, { status: 302, headers: redirectHeaders })
}
