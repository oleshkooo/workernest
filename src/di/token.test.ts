import { describe, expectTypeOf, it } from 'vite-plus/test'

import type { Checked, DepsMismatch, Resolved, Token } from './token'

class Logger {
    log(): void {}
}

class Repo {
    find(): number {
        return 1
    }
}

class SpecialRepo extends Repo {
    special(): boolean {
        return true
    }
}

class Matching {
    static readonly deps = [Repo, Logger] as const
    constructor(
        readonly repo: Repo,
        readonly logger: Logger,
    ) {}
}

class WrongOrder {
    static readonly deps = [Logger, Repo] as const
    constructor(
        readonly repo: Repo,
        readonly logger: Logger,
    ) {}
}

class TooWide {
    static readonly deps = [Repo] as const
    constructor(readonly repo: SpecialRepo) {}
}

class NoDeps {
    constructor(readonly repo: Repo) {}
}

class TooMany {
    static readonly deps = [Repo, Logger] as const
    constructor(readonly repo: Repo) {}
}

class Lazy {
    static readonly deps = (): readonly [typeof Repo] => [Repo] as const
    constructor(readonly repo: Repo) {}
}

describe('Checked', () => {
    it('accepts deps that match the constructor', () => {
        expectTypeOf<Checked<typeof Matching>>().toEqualTypeOf<typeof Matching>()
        expectTypeOf<Checked<typeof Lazy>>().toEqualTypeOf<typeof Lazy>()
        expectTypeOf<Checked<typeof Logger>>().toEqualTypeOf<typeof Logger>()
    })

    it('rejects deps in the wrong order, too wide, missing or extra', () => {
        expectTypeOf<Checked<typeof WrongOrder>>().toEqualTypeOf<DepsMismatch<typeof WrongOrder>>()
        expectTypeOf<Checked<typeof TooWide>>().toEqualTypeOf<DepsMismatch<typeof TooWide>>()
        expectTypeOf<Checked<typeof NoDeps>>().toEqualTypeOf<DepsMismatch<typeof NoDeps>>()
        expectTypeOf<Checked<typeof TooMany>>().toEqualTypeOf<DepsMismatch<typeof TooMany>>()
    })

    it('passes tokens through', () => {
        expectTypeOf<Checked<Token<string>>>().toEqualTypeOf<Token<string>>()
    })
})

describe('Resolved', () => {
    it('gives the instance of a class and the type of a token', () => {
        expectTypeOf<Resolved<typeof Repo>>().toEqualTypeOf<Repo>()
        expectTypeOf<Resolved<Token<{ readonly id: string }>>>().toEqualTypeOf<{ readonly id: string }>()
    })
})
