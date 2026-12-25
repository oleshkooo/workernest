import type { JsonSchema } from './tool'

const ARRAY_STEP = '[]'
const SCHEMA_BRANCHES = ['anyOf', 'oneOf', 'allOf']

export function namesInputPath(inputJson: JsonSchema, field: string): boolean {
    let nodes = [inputJson]
    for (const step of field.split('.')) {
        const isArray = step.endsWith(ARRAY_STEP)
        const name = isArray ? step.slice(0, -ARRAY_STEP.length) : step
        nodes = nodes.flatMap(node => collectBranches(node)).flatMap(node => findChildSchemas(node['properties'], name))
        if (isArray) nodes = nodes.flatMap(node => collectBranches(node)).flatMap(node => findChildSchemas(node, 'items'))
    }
    return nodes.length > 0
}

function collectBranches(node: JsonSchema): JsonSchema[] {
    const nested = SCHEMA_BRANCHES.flatMap(key => {
        const branches = node[key]
        return Array.isArray(branches) ? branches.filter(branch => isJsonSchema(branch)) : []
    })
    return [node, ...nested.flatMap(branch => collectBranches(branch))]
}

function findChildSchemas(parent: unknown, name: string): JsonSchema[] {
    if (!isJsonSchema(parent) || !Object.hasOwn(parent, name)) return []

    const child = parent[name]
    return isJsonSchema(child) ? [child] : []
}

function isJsonSchema(value: unknown): value is JsonSchema {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}
