import type worker from './worker'

declare global {
    namespace Cloudflare {
        interface GlobalProps {
            mainModule: { default: typeof worker }
        }

        interface Env {
            readonly OAUTH_KV: KVNamespace
            readonly [name: string]: unknown
        }
    }
}
