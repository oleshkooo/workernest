export interface ToolErrorDetails {
    readonly reason: string
    readonly field?: string | undefined
}

const ITEM_INDEX_REGEX = /\[\d+\]/g

export class ToolError extends Error {
    override readonly name: string = 'ToolError'
    readonly reason: string
    readonly field: string | undefined

    constructor(message: string, { reason, field }: ToolErrorDetails) {
        super(message)
        this.reason = reason
        this.field = field?.replace(ITEM_INDEX_REGEX, '[]')
    }
}
