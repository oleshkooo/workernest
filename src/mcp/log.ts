export type ErrorReason = (typeof D1_REASONS)[number]['reason'] | 'd1_other' | 'other'

export interface ErrorDetails {
    errorClass: string
    reason: ErrorReason
    frames: string[]
}

const STACK_FRAME_LIMIT = 5
const STACK_FRAME_PREFIX = '    at '
const D1_ERROR_PREFIX_REGEX = /^D1_[A-Z_]+: /
const D1_REASONS = [
    { reason: 'd1_row_read_limit', marks: ["exceeded D1's free tier daily row read limit"] },
    { reason: 'd1_row_write_limit', marks: ["exceeded D1's free tier daily row write limit"] },
    {
        reason: 'd1_storage_limit',
        marks: ["exceeded D1's maximum account storage limit", 'Exceeded maximum DB size'],
    },
    {
        reason: 'd1_overloaded',
        marks: [
            'D1 DB is overloaded',
            'D1 DB storage operation exceeded timeout',
            'exceeded its memory limit and was reset',
            'D1 DB exceeded its CPU time limit',
        ],
    },
    {
        reason: 'd1_transient',
        marks: [
            'D1 DB reset because its code was updated',
            'Internal error while starting up D1 DB storage',
            'Internal error in D1 DB storage',
            'Network connection lost',
            'Replica disconnected from primary',
            'Cannot resolve D1 DB due to transient issue',
            'because client disconnected',
        ],
    },
    { reason: 'd1_constraint', marks: ['SQLITE_CONSTRAINT'] },
] as const

export function describeError(error: unknown): ErrorDetails {
    if (!(error instanceof Error)) return { errorClass: typeof error, reason: 'other', frames: [] }
    return { errorClass: error.name, reason: findErrorReason(error), frames: collectStackFrames(error) }
}

function findErrorReason(error: Error): ErrorReason {
    if (!D1_ERROR_PREFIX_REGEX.test(error.message)) return 'other'
    const known = D1_REASONS.find(({ marks }) => marks.some(mark => error.message.includes(mark)))
    return known?.reason ?? 'd1_other'
}

function collectStackFrames(error: Error): string[] {
    const header = Error.prototype.toString.call(error)
    const stack = error.stack
    if (typeof stack !== 'string' || !stack.startsWith(header)) return []
    return stack
        .slice(header.length)
        .split('\n')
        .filter(line => line.startsWith(STACK_FRAME_PREFIX))
        .slice(0, STACK_FRAME_LIMIT)
        .map(line => line.trim())
}

export const REQUEST_LOG = {
    info: (line: object): void => console.info(line),
    warn: (line: object): void => console.warn(line),
    error: (line: object): void => console.error(line),
}
