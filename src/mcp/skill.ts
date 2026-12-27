import { ProtocolError, ProtocolErrorCode, type CacheHint, type McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'

import { computeSha256 } from './hash'

export interface SkillDefinition {
    readonly name: string
    readonly description: string
    readonly guide: string
}

interface SkillFile {
    readonly uri: string
    readonly text: string
}

interface SkillEntry {
    readonly uri: string
    readonly frontmatter: Pick<SkillDefinition, 'name' | 'description'>
    readonly resources: { uri: string; digest: string; size: number }[]
}

const SKILLS_EXTENSION = 'io.modelcontextprotocol/skills'
const SKILL_CACHE: Required<CacheHint> = { ttlMs: 300_000, cacheScope: 'public' }
const listParamsSchema = z.object({ cursor: z.string().optional() })
const getParamsSchema = z.object({ uri: z.string() })

export function registerSkill(server: McpServer, skill: SkillDefinition): void {
    const file = buildSkillFile(skill)
    const mimeType = 'text/markdown'
    server.registerResource(skill.name, file.uri, { description: skill.description, mimeType, cacheHint: SKILL_CACHE }, () => ({
        contents: [{ ...file, mimeType }],
    }))
    server.server.registerCapabilities({ extensions: { [SKILLS_EXTENSION]: {} } })
    server.server.setRequestHandler('skills/list', { params: listParamsSchema }, async () => {
        const entry = await buildSkillEntry(skill, file)
        return { skills: [entry], ...SKILL_CACHE }
    })
    server.server.setRequestHandler('skills/get', { params: getParamsSchema }, async ({ uri }) => {
        if (uri !== file.uri) {
            throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No skill is served at ${uri}`)
        }
        const entry = await buildSkillEntry(skill, file)
        return { skill: entry, ...SKILL_CACHE }
    })
}

function buildSkillFile({ name, description, guide }: SkillDefinition): SkillFile {
    const quotedDescription = JSON.stringify(description)
    return {
        uri: `skill://${name}/SKILL.md`,
        text: `---\nname: ${name}\ndescription: ${quotedDescription}\n---\n\n${guide}`,
    }
}

async function buildSkillEntry({ name, description }: SkillDefinition, { uri, text }: SkillFile): Promise<SkillEntry> {
    const digest = await computeSha256(text)
    const size = new TextEncoder().encode(text).byteLength
    return {
        uri,
        frontmatter: { name, description },
        resources: [{ uri, digest: `sha256:${digest.toHex()}`, size }],
    }
}
