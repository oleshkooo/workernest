import type { CallToolResult, McpServer, StandardSchemaWithJSON } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { isHttpError } from '../errors'
import type { RoutedTool } from './catalog'
import { ToolError, type ToolErrorDetails } from './errors'
import { namesInputPath } from './input-path'
import { describeError } from './log'
import type { McpContext } from './options'
import { buildToolAnnotations, JSON_SCHEMA_TARGET, type JsonSchema, type ToolContract } from './tool'
import type { RequestTrace } from './trace'

export enum Outcome {
    Ok = 'ok',
    InvalidInput = 'invalid_input',
    Refused = 'domain_error',
    Failed = 'error',
}

type ToolSchema = StandardSchemaWithJSON<Record<string, unknown>, Record<string, unknown>>
type JsonSchemaConverter = StandardSchemaWithJSON['~standard']['jsonSchema']
type JsonSchemaOptions = Parameters<JsonSchemaConverter['input']>[0]
type JsonSchemaSide = keyof JsonSchemaConverter

export type RunTool = (tool: RoutedTool, input: Record<string, unknown>, context: McpContext) => Promise<unknown>

export interface ToolLog {
    info(line: object): void
    error(line: object): void
}

export interface ToolScope {
    readonly context: McpContext
    readonly trace: RequestTrace
    readonly log: ToolLog
    readonly runTool: RunTool
}

interface ToolCall extends ToolScope {
    readonly tool: RoutedTool
    readonly startedAt: number
}

interface CallFacts extends Partial<ToolErrorDetails> {
    readonly counts?: Readonly<Record<string, number>> | undefined
}

const FIRST_SERVER_ERROR_STATUS = 500
const toolOutputSchema = z.object({
    summary: z.string(),
    data: z.unknown(),
    counts: z.record(z.string(), z.number()).optional(),
})

class OutputValidationError extends Error {
    override readonly name = 'OutputValidationError'
}

export function registerTools(server: McpServer, tools: readonly RoutedTool[], scope: ToolScope): void {
    for (const tool of tools) {
        const { contract, schema } = tool
        server.registerTool(
            contract.name,
            {
                title: contract.title,
                description: contract.description,
                inputSchema: buildInputSchema(contract, schema.input, scope),
                outputSchema: buildOutputSchema(contract, schema.output),
                annotations: buildToolAnnotations(contract),
            },
            async input => answerCall({ ...scope, tool, startedAt: Date.now() }, input),
        )
    }
}

function buildInputSchema({ name, input }: ToolContract, json: JsonSchema, { trace, log }: ToolScope): ToolSchema {
    const standard = input['~standard']
    return {
        '~standard': {
            ...standard,
            jsonSchema: buildJsonSchemaConverter(input, 'input', json),
            validate: async value => {
                const result = await standard.validate(value)
                if (result.issues) log.info({ event: 'tool', tool: name, outcome: Outcome.InvalidInput, ...trace })
                return result
            },
        },
    }
}

function buildOutputSchema({ output }: ToolContract, json: JsonSchema): ToolSchema {
    return { '~standard': { ...output['~standard'], jsonSchema: buildJsonSchemaConverter(output, 'output', json) } }
}

function buildJsonSchemaConverter(schema: z.ZodObject, side: JsonSchemaSide, json: JsonSchema): JsonSchemaConverter {
    const convert = schema['~standard'].jsonSchema
    const buildSide =
        (requested: JsonSchemaSide) =>
        (options: JsonSchemaOptions): JsonSchema => {
            const isPrepared = requested === side && options.target === JSON_SCHEMA_TARGET && options.libraryOptions === undefined
            return isPrepared ? deepFreeze(json) : convert[requested](options)
        }
    return { input: buildSide('input'), output: buildSide('output') }
}

function deepFreeze<T>(value: T): T {
    if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value

    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
    return value
}

async function answerCall(call: ToolCall, input: Record<string, unknown>): Promise<CallToolResult> {
    try {
        const returned = await call.runTool(call.tool, input, call.context)
        const { summary, data, counts } = toolOutputSchema.parse(returned)
        const structuredContent = parseOutput(call.tool.contract, data)
        logCall(call, Outcome.Ok, { counts })
        return { content: [{ type: 'text', text: summary }], structuredContent }
    } catch (error) {
        return answerFailedCall(call, error)
    }
}

function parseOutput({ name, output }: ToolContract, data: unknown): Record<string, unknown> {
    const parsed = output.safeParse(data)
    if (!parsed.success) throw new OutputValidationError(`The output of ${name} breaks its output schema`)
    return parsed.data
}

function answerFailedCall(call: ToolCall, error: unknown): CallToolResult {
    if (error instanceof ToolError) {
        logCall(call, Outcome.Refused, pickLoggedDetails(error, call.tool.schema.input))
        return buildErrorResult(error.message)
    }
    if (isHttpError(error) && error.status < FIRST_SERVER_ERROR_STATUS) {
        logCall(call, Outcome.Refused, { reason: error.code })
        return buildErrorResult(error.message)
    }
    const { requestId } = call.trace
    call.log.error({ event: 'tool_error', tool: call.tool.contract.name, requestId, ...describeError(error) })
    logCall(call, Outcome.Failed)
    return buildErrorResult(`Unexpected server error, request id ${requestId}`)
}

function logCall(call: ToolCall, outcome: Outcome, { counts, ...details }: CallFacts = {}): void {
    const ms = Date.now() - call.startedAt
    call.log.info({ event: 'tool', tool: call.tool.contract.name, ms, outcome, counts, ...details, ...call.trace })
}

function pickLoggedDetails({ reason, field }: ToolError, inputJson: JsonSchema): ToolErrorDetails {
    return field !== undefined && namesInputPath(inputJson, field) ? { reason, field } : { reason }
}

function buildErrorResult(text: string): CallToolResult {
    return { isError: true, content: [{ type: 'text', text }] }
}
