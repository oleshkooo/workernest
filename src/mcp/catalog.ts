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
        const controllers = container.controllers()
        if (typeof controllers !== 'object' || controllers === null) return []

        return Object.entries(controllers).flatMap(([route, controller]) =>
            findTools(controller).map(tool => {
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

function findTools(controller: unknown): Tool[] {
    if (typeof controller !== 'object' || controller === null) return []

    return Object.values(controller).filter(value => isTool(value))
}

function isTool(value: unknown): value is Tool {
    return value instanceof Tool
}
