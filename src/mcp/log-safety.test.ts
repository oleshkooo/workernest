import { describe, expect, it } from 'vite-plus/test'
import * as z from 'zod'

import { namesInputPath } from './input-path'
import { describeError } from './log'
import { buildToolSchema } from './tool'

describe('namesInputPath', () => {
    const { input } = buildToolSchema({
        input: z.object({
            items: z.array(z.object({ code: z.string() })),
            pick: z.union([z.object({ a: z.string() }), z.object({ b: z.number() })]),
        }),
        output: z.object({}),
    })

    it.each([
        ['items[].code', true],
        ['pick.b', true],
        ['items[].nope', false],
        ['code', false],
        ['a value of the user', false],
    ])('tells whether %s is a path of the input', (field, expected) => {
        expect(namesInputPath(input, field)).toBe(expected)
    })
})

describe('describeError', () => {
    it.each([
        ["D1_ERROR: Your account has exceeded D1's free tier daily row read limit.", 'd1_row_read_limit'],
        ['D1_ERROR: UNIQUE constraint failed: things.secret: SQLITE_CONSTRAINT', 'd1_constraint'],
        ['D1_ERROR: no such column: secret', 'd1_other'],
        ['Network connection lost: secret', 'other'],
    ])('gives the reason of "%s" without its text', (message, reason) => {
        const details = describeError(new Error(message))

        expect(details).toMatchObject({ errorClass: 'Error', reason })
        expect(JSON.stringify(details)).not.toMatch(/secret|limit\./)
    })
})
