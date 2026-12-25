import type { ToolAnnotations } from '@modelcontextprotocol/server'
import type { z } from 'zod'

import type { McpContext } from './options'

export enum ToolKind {
    Read = 'read',
    Write = 'write',
    Destructive = 'destructive',
}

export interface ToolOutput<O = unknown> {
    readonly summary: string
    readonly data: O
    readonly counts?: Readonly<Record<string, number>>
}

export interface ToolContract<I extends z.ZodObject = z.ZodObject, O extends z.ZodObject = z.ZodObject> {
    readonly name: string
    readonly title: string
    readonly description: string
    readonly kind: ToolKind
    readonly idempotent: boolean
    readonly input: I
    readonly output: O
}

export type ToolHandler<I extends z.ZodObject, O extends z.ZodObject> = (
    input: z.output<I>,
    context: McpContext,
) => ToolOutput<z.input<O>> | Promise<ToolOutput<z.input<O>>>

interface ToolRunner<I extends z.ZodObject, O extends z.ZodObject> {
    run(input: z.output<I>, context: McpContext): ToolOutput<z.input<O>> | Promise<ToolOutput<z.input<O>>>
}

export interface ToolDefinition<I extends z.ZodObject = z.ZodObject, O extends z.ZodObject = z.ZodObject> extends ToolContract<
    I,
    O
> {
    handler(run: ToolHandler<I, O>): Tool<I, O>
}

export type JsonSchema = Record<string, unknown>

export interface ToolJsonSchema {
    readonly input: JsonSchema
    readonly output: JsonSchema
}

export type ToolJsonSchemas = Readonly<Record<string, ToolJsonSchema>>

export const JSON_SCHEMA_TARGET = 'draft-2020-12'

export class Tool<I extends z.ZodObject = z.ZodObject, O extends z.ZodObject = z.ZodObject> implements ToolRunner<I, O> {
    constructor(
        readonly contract: ToolContract<I, O>,
        private readonly runner: ToolRunner<I, O>,
    ) {}

    async run(input: z.output<I>, context: McpContext): Promise<ToolOutput<z.input<O>>> {
        return this.runner.run(input, context)
    }
}

export function defineTool<I extends z.ZodObject, O extends z.ZodObject>(contract: ToolContract<I, O>): ToolDefinition<I, O> {
    return { ...contract, handler: run => new Tool(contract, { run }) }
}

export function buildToolSchemas(contracts: readonly ToolContract[]): ToolJsonSchemas {
    return Object.fromEntries(contracts.map(contract => [contract.name, buildToolSchema(contract)]))
}

export function buildToolSchema({ input, output }: Pick<ToolContract, 'input' | 'output'>): ToolJsonSchema {
    return {
        input: input['~standard'].jsonSchema.input({ target: JSON_SCHEMA_TARGET }),
        output: output['~standard'].jsonSchema.output({ target: JSON_SCHEMA_TARGET }),
    }
}

export function buildToolAnnotations({ kind, idempotent }: Pick<ToolContract, 'kind' | 'idempotent'>): ToolAnnotations {
    const hints = { idempotentHint: idempotent, openWorldHint: false }
    if (kind === ToolKind.Read) return { ...hints, readOnlyHint: true }
    return { ...hints, readOnlyHint: false, destructiveHint: kind === ToolKind.Destructive }
}
