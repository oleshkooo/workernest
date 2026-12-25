type PathSegment = PropertyKey | { readonly key: PropertyKey }

export interface InputIssue {
    readonly path: string
    readonly message: string
}

export interface HttpErrorOptions<Data = unknown> {
    readonly status: number
    readonly message: string
    readonly data?: Data
    readonly cause?: unknown
}

export class HttpError<Code extends string = string, Data = unknown> extends Error {
    readonly status: number
    readonly data: Data | undefined

    constructor(
        readonly code: Code,
        { status, message, data, cause }: HttpErrorOptions<Data>,
    ) {
        super(message, { cause })
        if (!isErrorStatus(status)) throw new RangeError(`HttpError needs a status from 400 to 599, got ${status}`)

        this.status = status
        this.data = data
    }
}

export class BadRequestError extends HttpError<'BAD_REQUEST', { readonly issues: readonly InputIssue[] }> {
    constructor(message = 'Bad Request', issues?: readonly InputIssue[], cause?: unknown) {
        super('BAD_REQUEST', { status: 400, message, data: issues ? { issues } : undefined, cause })
    }
}

export class UnauthorizedError extends HttpError<'UNAUTHORIZED', undefined> {
    constructor(message = 'Unauthorized') {
        super('UNAUTHORIZED', { status: 401, message })
    }
}

export class ForbiddenError extends HttpError<'FORBIDDEN', undefined> {
    constructor(message = 'Forbidden') {
        super('FORBIDDEN', { status: 403, message })
    }
}

export class NotFoundError extends HttpError<'NOT_FOUND', undefined> {
    constructor(message = 'Not Found') {
        super('NOT_FOUND', { status: 404, message })
    }
}

export class ConflictError extends HttpError<'CONFLICT', undefined> {
    constructor(message = 'Conflict') {
        super('CONFLICT', { status: 409, message })
    }
}

export class PayloadTooLargeError extends HttpError<'PAYLOAD_TOO_LARGE', undefined> {
    constructor(message = 'Payload Too Large') {
        super('PAYLOAD_TOO_LARGE', { status: 413, message })
    }
}

export class TooManyRequestsError extends HttpError<'TOO_MANY_REQUESTS', undefined> {
    constructor(message = 'Too Many Requests') {
        super('TOO_MANY_REQUESTS', { status: 429, message })
    }
}

export function isHttpError(error: unknown): error is HttpError {
    return error instanceof HttpError
}

function isErrorStatus(status: number): boolean {
    return status >= 400 && status <= 599
}

export function joinPath(path: readonly PathSegment[] = []): string {
    return path.map(segment => String(typeof segment === 'object' ? segment.key : segment)).join('.')
}
