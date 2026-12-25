import { describe, expect, it } from 'vite-plus/test'

import { ADMIN_EMAIL, HeaderAuthGuard, ItemModule, ItemService, UserService, toTestContext } from '../test/app'
import { createTestingModule } from './testing'

const compile = () => createTestingModule({ imports: [ItemModule], context: toTestContext }).compile()

describe('createTestingModule', () => {
    it('calls public procedures without HTTP', async () => {
        await expect(compile().caller().items.list()).resolves.toEqual(['board'])
    })

    it('runs the guard of an admin procedure', async () => {
        const app = compile()

        await expect(app.caller().items.create({ name: 'arch' })).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 })
        await expect(app.caller({ user: { email: ADMIN_EMAIL } }).items.create({ name: 'arch' })).resolves.toBe('arch')
    })

    it('replaces a provider with a fake', async () => {
        const app = createTestingModule({ imports: [ItemModule], context: toTestContext })
            .override(UserService, { isAdmin: () => true })
            .compile()

        await expect(app.caller().items.create({ name: 'arch' })).resolves.toBe('arch')
    })

    it('puts input issues into data.issues', async () => {
        await expect(
            compile()
                .caller({ user: { email: ADMIN_EMAIL } })
                .items.create({ name: '' }),
        ).rejects.toMatchObject({
            code: 'BAD_REQUEST',
            message: 'The input is invalid',
            data: { issues: [{ path: 'name', message: expect.any(String) }] },
        })
    })

    it('keeps background work until settled', async () => {
        const app = compile()
        await app.caller({ user: { email: ADMIN_EMAIL } }).items.create({ name: 'arch' })
        await app.settle()

        expect(app.container.get(ItemService).notified).toEqual(['arch'])
    })

    it('lists the procedures that let an anonymous caller through, even when their own handler refuses', async () => {
        const app = createTestingModule({ imports: [ItemModule], context: toTestContext, guards: [HeaderAuthGuard] }).compile()

        await expect(app.findPublicProcedures()).resolves.toEqual(['items.crash', 'items.find', 'items.list', 'items.refuse'])
    })
})
