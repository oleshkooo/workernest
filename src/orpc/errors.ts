import { ORPCError, ValidationError } from '@orpc/server'

import { BadRequestError, HttpError, joinPath } from '../errors'

type InputFailure = ORPCError<'BAD_REQUEST', unknown> & { readonly cause: ValidationError }

const INVALID_INPUT_MESSAGE = 'The input is invalid'

class ProcedureError extends HttpError {
    constructor(readonly original: ORPCError<string, unknown>) {
        const { code, status, message, data, cause } = original
        super(code, { status, message, data, cause })
    }
}

export function toHttpError(error: unknown): unknown {
    if (isInputFailure(error)) return buildInputError(error)
    return isOrpcError(error) ? new ProcedureError(error) : error
}

function isOrpcError(error: unknown): error is ORPCError<string, unknown> {
    return error instanceof ORPCError
}

function isInputFailure(error: unknown): error is InputFailure {
    return isOrpcError(error) && error.code === 'BAD_REQUEST' && error.cause instanceof ValidationError
}

function buildInputError({ cause }: InputFailure): BadRequestError {
    const issues = cause.issues.map(issue => ({ path: joinPath(issue.path), message: issue.message }))
    return new BadRequestError(INVALID_INPUT_MESSAGE, issues, cause)
}

export function toOrpcError(error: unknown): unknown {
    if (error instanceof ProcedureError) return error.original
    if (!isHttpError(error)) return error

    const { code, status, message, data, cause } = error
    return new ORPCError(code, { status, message, data, cause })
}

function isHttpError(error: unknown): error is HttpError {
    return error instanceof HttpError
}
