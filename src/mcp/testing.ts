import { getOAuthApi, OAuthProvider } from '@cloudflare/workers-oauth-provider'
import * as z from 'zod'

import type { Bindings } from '../context'
import { TOKEN_PATH } from './auth/context'
import { askProvider, buildProviderOptions, CLOSED_SIGN_IN, DETACHED_CONTEXT } from './auth/provider'
import type { McpApi } from './handler'
import type { McpApp } from './options'

export interface AccessTokenOptions {
    readonly app: McpApp
    readonly env: Bindings
    readonly origin: string
    readonly userId: string
    readonly props: unknown
}

const REDIRECT_URI = 'https://client.example.com/callback'
const UNUSED_API: McpApi = { fetch: () => Promise.reject(new Error('Minting a token never calls the MCP API')) }
const tokenResponseSchema = z.object({ access_token: z.string().min(1) })

export async function mintAccessToken({ app, env, origin, userId, props }: AccessTokenOptions): Promise<string> {
    const options = buildProviderOptions({
        origin,
        api: UNUSED_API,
        signIn: { ...CLOSED_SIGN_IN, app },
    })
    const oauth = getOAuthApi(options, env)
    const client = await oauth.createClient({ redirectUris: [REDIRECT_URI], clientName: 'test' })
    const { redirectTo } = await oauth.completeAuthorization({
        request: {
            responseType: 'code',
            clientId: client.clientId,
            redirectUri: REDIRECT_URI,
            scope: [],
            state: 'state',
            resource: options.resourceMetadata?.resource,
        },
        userId,
        metadata: {},
        scope: [],
        props,
    })
    const code = new URL(redirectTo).searchParams.get('code') ?? ''
    const request = new Request(origin + TOKEN_PATH, {
        method: 'POST',
        headers: { Authorization: `Basic ${btoa(`${client.clientId}:${client.clientSecret}`)}` },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI }),
    })
    const provider = new OAuthProvider(options)
    const response = await askProvider(provider, { request, env, context: DETACHED_CONTEXT })
    return tokenResponseSchema.parse(await response.json()).access_token
}
