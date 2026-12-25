import type { ServerContext } from '../context'
import { provide, type Container } from '../di'
import type { McpContext, McpOptions, McpUser } from './options'

type ContextFacts<U extends McpUser> = Pick<ServerContext, 'request'> & { readonly user: U; readonly now: Date }

export function buildUserContext<U extends McpUser>(
    container: Container,
    { currentUser }: Pick<McpOptions<U>, 'currentUser'>,
    { user, request, now }: ContextFacts<U>,
): McpContext {
    const values = currentUser ? [provide(currentUser).useValue(user)] : []
    return { container: container.scope(...values), request, user, now }
}
