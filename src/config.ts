import type * as z from 'zod'

import { ENV, type Bindings } from './context'
import { joinPath } from './errors'

export class ConfigError extends Error {
    override readonly name = 'ConfigError'

    constructor(readonly problems: readonly string[]) {
        super(`Invalid configuration:\n${problems.map(problem => `- ${problem}`).join('\n')}`)
    }
}

const describeIssues = (error: z.ZodError): readonly string[] =>
    error.issues.map(issue => `${joinPath(issue.path) || '(root)'}: ${issue.message}`)

export interface ConfigServiceType<S extends z.ZodType> {
    readonly deps: readonly [typeof ENV]
    new (env: Bindings): ConfigServiceInstance<S>
}

export interface ConfigServiceInstance<S extends z.ZodType> {
    readonly values: Readonly<z.output<S>>
}

export const ConfigService = <S extends z.ZodType>(schema: S): ConfigServiceType<S> =>
    class {
        static readonly deps = [ENV] as const
        readonly values: Readonly<z.output<S>>

        constructor(env: Bindings) {
            const parsed = schema.safeParse(env)
            if (!parsed.success) throw new ConfigError(describeIssues(parsed.error))
            this.values = parsed.data
        }
    }
