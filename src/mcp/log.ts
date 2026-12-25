enum ErrorReason {
    D1RowReadLimit = 'd1_row_read_limit',
    D1RowWriteLimit = 'd1_row_write_limit',
    D1StorageLimit = 'd1_storage_limit',
    D1Overloaded = 'd1_overloaded',
    D1Transient = 'd1_transient',
    D1Constraint = 'd1_constraint',
    D1Other = 'd1_other',
    Other = 'other',
}

export interface ErrorDetails {
    readonly errorClass: string
    readonly reason: ErrorReason
    readonly frames: readonly string[]
}

export const REQUEST_LOG = {
    info: (line: object): void => console.info(line),
    warn: (line: object): void => console.warn(line),
    error: (line: object): void => console.error(line),
}
const STACK_FRAME_LIMIT = 5
const STACK_FRAME_PREFIX = '    at '
const D1_ERROR_PREFIX_REGEX = /^D1_[A-Z_]+: /
const D1_REASONS = [
    { reason: ErrorReason.D1RowReadLimit, marks: ["exceeded D1's free tier daily row read limit"] },
    { reason: ErrorReason.D1RowWriteLimit, marks: ["exceeded D1's free tier daily row write limit"] },
    {
        reason: ErrorReason.D1StorageLimit,
        marks: ["exceeded D1's maximum account storage limit", 'Exceeded maximum DB size'],
    },
    {
        reason: ErrorReason.D1Overloaded,
        marks: [
            'D1 DB is overloaded',
            'D1 DB storage operation exceeded timeout',
            'exceeded its memory limit and was reset',
            'D1 DB exceeded its CPU time limit',
        ],
    },
    {
        reason: ErrorReason.D1Transient,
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
    { reason: ErrorReason.D1Constraint, marks: ['SQLITE_CONSTRAINT'] },
]

export function describeError(error: unknown): ErrorDetails {
    if (!(error instanceof Error)) return { errorClass: typeof error, reason: ErrorReason.Other, frames: [] }

    return { errorClass: error.name, reason: findErrorReason(error), frames: collectStackFrames(error) }
}

function findErrorReason(error: Error): ErrorReason {
    if (!D1_ERROR_PREFIX_REGEX.test(error.message)) return ErrorReason.Other

    const known = D1_REASONS.find(({ marks }) => marks.some(mark => error.message.includes(mark)))
    return known?.reason ?? ErrorReason.D1Other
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
