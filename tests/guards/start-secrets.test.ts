import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')

export const startSecretsViolation = (root: string) =>
    existsSync(path.join(root, 'supabase/.temp/start-secrets'))
        ? 'supabase/.temp/start-secrets exists; stop the stack and remove it before the quality gate'
        : null

it('keeps the local start-secrets file out of the quality gate', () => {
    expect(startSecretsViolation(ROOT)).toBeNull()
})

it('reports a leftover start-secrets file', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pancake-start-secrets-'))
    try {
        mkdirSync(path.join(root, 'supabase/.temp'), { recursive: true })
        writeFileSync(path.join(root, 'supabase/.temp/start-secrets'), 'secret')
        expect(startSecretsViolation(root)).toBe('supabase/.temp/start-secrets exists; stop the stack and remove it before the quality gate')
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})
