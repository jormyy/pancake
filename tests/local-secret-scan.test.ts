import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { containsPrivilegedKey, scanLocalSecrets } from './e2e/local-secret-scan.mjs'

describe('local ignored secret scan', () => {
    it('does not keep active Supabase service-role JWTs in env files', () => {
        expect(scanLocalSecrets()).toEqual([])
    })
})

it('keeps privileged Supabase keys out of migration history, even in comments and scheduled jobs', () => {
    const directory = 'supabase/migrations'
    const migrations = readdirSync(directory).filter(name => name.endsWith('.sql'))
    expect(migrations.length).toBeGreaterThan(0)
    expect(migrations.filter(name => containsPrivilegedKey(readFileSync(join(directory, name), 'utf8')))).toEqual([])
})
