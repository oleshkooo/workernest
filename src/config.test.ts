import { describe, expect, it } from 'vite-plus/test'
import * as z from 'zod'

import { ConfigError, ConfigService } from './config'

const schema = z.object({ SITE_URL: z.url(), REVALIDATE_TOKEN: z.string().min(16) })

class ApiConfig extends ConfigService(schema) {}

const createInvalid = () => new ApiConfig({ SITE_URL: 'not a url', REVALIDATE_TOKEN: 'short-secret' })

describe('ConfigService', () => {
    it('parses the environment once into typed values', () => {
        const config = new ApiConfig({ SITE_URL: 'https://site.example.com', REVALIDATE_TOKEN: 'x'.repeat(16), OTHER: 1 })

        expect(config.values.SITE_URL).toBe('https://site.example.com')
        expect(config.values.REVALIDATE_TOKEN).toHaveLength(16)
    })

    it('names every invalid key without echoing secret values', () => {
        expect(createInvalid).toThrow(ConfigError)
        expect(createInvalid).toThrow(/SITE_URL: .*\n- REVALIDATE_TOKEN: /)
        expect(createInvalid).not.toThrow(/short-secret/)
    })
})
