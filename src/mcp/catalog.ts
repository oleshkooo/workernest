import { collectHandlers } from '../controllers'
import type { Container } from '../di'
import { buildToolSchema, Tool, type ToolContract, type ToolJsonSchema, type ToolJsonSchemas } from './tool'

export interface RoutedTool {
    readonly route: string
    readonly contract: ToolContract
    readonly schema: ToolJsonSchema
    readonly tool: Tool
}

export class ToolCatalog {
    readonly #schemas: Map<string, ToolJsonSchema>

    constructor(prepared: ToolJsonSchemas = {}) {
        this.#schemas = new Map(Object.entries(prepared))
    }

    collectTools(container: Container): readonly RoutedTool[] {
        return collectHandlers(container, value => isTool(value)).flatMap(({ route, handlers }) =>
            handlers.map(([, tool]) => {
                const { contract } = tool
                return { route, contract, tool, schema: this.#findSchema(contract) }
            }),
        )
    }

    #findSchema(contract: ToolContract): ToolJsonSchema {
        const known = this.#schemas.get(contract.name)
        if (known) return known

        const schema = buildToolSchema(contract)
        this.#schemas.set(contract.name, schema)
        return schema
    }
}

function isTool(value: unknown): value is Tool {
    return value instanceof Tool
}
