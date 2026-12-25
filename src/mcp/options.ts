import type { Bindings, ServerContext } from '../context'
import type { Container, Injectable, Module, Token } from '../di'
import type { GoogleAccount } from './auth/google'
import type { SkillDefinition } from './skill'
import type { ToolJsonSchemas } from './tool'

export interface McpUser {
    readonly id: string
}

export interface McpContext extends ServerContext {
    readonly user: McpUser
    readonly now: Date
}

export interface UserDirectory<U extends McpUser = McpUser> {
    findUser(account: GoogleAccount): U | undefined | Promise<U | undefined>
    findUserByOldGrant?(props: unknown): U | undefined | Promise<U | undefined>
}

export type UserDirectoryClass<U extends McpUser = McpUser> = Injectable & (abstract new (...args: never[]) => UserDirectory<U>)

export interface SignInConfig {
    readonly googleClientId: string
    readonly googleClientSecret: string
    readonly stateSecret: string
    readonly allowedClientIds: readonly string[]
}

export interface PrimeOptions<U extends McpUser = McpUser> {
    readonly module: Module
    readonly env: Bindings
    readonly user: U
}

export interface McpAppInfo {
    readonly name: string
    readonly title: string
}

export interface McpOptions<U extends McpUser = McpUser> extends McpAppInfo {
    readonly version: string
    readonly instructions?: string | ((container: Container) => string)
    readonly skill?: SkillDefinition
    readonly toolSchemas?: ToolJsonSchemas
    readonly signIn: (container: Container) => SignInConfig
    readonly users: UserDirectoryClass<U>
    readonly currentUser?: Token<U>
    readonly prime?: PrimeOptions<U>
}
