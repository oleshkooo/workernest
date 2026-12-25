import { keyName, Token, type Key } from './token'

export class DiError extends Error {
    override readonly name = 'DiError'
}

export const describeKey = (key: Key): string => (key instanceof Token ? `token ${key.name}` : keyName(key))
export const isScopeToken = (key: Key): boolean => key instanceof Token && key.lifetime === 'scoped'
