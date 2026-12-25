import { ORPCError } from '@orpc/server'
import { describe, expect, it } from 'vite-plus/test'

import { ConflictError, HttpError } from '../errors'
import { toHttpError, toOrpcError } from './errors'

describe('oRPC errors', () => {
    it('shows an oRPC error to filters as an HttpError and answers with the original', () => {
        const original = new ORPCError('TEAPOT', { defined: true, status: 418, message: 'Short and stout', data: { cups: 2 } })
        const shown = toHttpError(original)

        expect(shown).toBeInstanceOf(HttpError)
        expect(shown).toMatchObject({ code: 'TEAPOT', status: 418, message: 'Short and stout', data: { cups: 2 } })
        expect(toOrpcError(shown)).toBe(original)
    })

    it('refuses a status that is not an error', () => {
        expect(() => new HttpError('MOVED', { status: 302, message: 'Moved' })).toThrow(RangeError)
    })

    it('answers an HttpError as an oRPC error with the same code, status and message', () => {
        const answered = toOrpcError(new ConflictError('Taken'))

        expect(answered).toBeInstanceOf(ORPCError)
        expect(answered).toMatchObject({ code: 'CONFLICT', status: 409, message: 'Taken' })
    })
})
