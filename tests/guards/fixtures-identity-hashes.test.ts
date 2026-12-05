import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
export const PINNED: Record<string, string> = {
    'draft-2025.html': 'b07024982ea4c9093827d89b31a96849d7aa0e5fe67771a3f540d28cbf9a8a13',
    'player-index.json': '535d3e59be84f9dd6ff194bc968b6d6cbb4f8cd5fa30380012bf7cd02110c966',
}

export const hashMismatches = (files: { name: string; bytes: Buffer }[]) => files.flatMap(({ name, bytes }) => {
    const actual = createHash('sha256').update(bytes).digest('hex')
    return actual === PINNED[name] ? [] : [{ name, expected: PINNED[name], actual }]
})

it('pins the draft article and player index retrieval hashes', () => {
    const files = Object.keys(PINNED).map(name => ({ name, bytes: readFileSync(path.join(ROOT, 'tests/fixtures/identity', name)) }))
    expect(hashMismatches(files)).toEqual([])
})

it('records both retrieval times', () => {
    const readme = readFileSync(path.join(ROOT, 'tests/fixtures/identity/README.md'), 'utf8')
    expect(readme).toContain('The draft article arrives on 2026-10-21 at 05:52:54 UTC.')
    expect(readme).toContain('The index arrives on 2026-10-21 at 05:54:55 UTC.')
})

it('reports a changed identity fixture', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pancake-identity-'))
    try {
        const name = 'draft-2025.html'
        const bytes = readFileSync(path.join(ROOT, 'tests/fixtures/identity', name))
        writeFileSync(path.join(dir, name), Buffer.concat([bytes, Buffer.from('\nchanged')]))
        const mismatches = hashMismatches([{ name, bytes: readFileSync(path.join(dir, name)) }])
        expect(mismatches).toEqual([expect.objectContaining({ name, expected: PINNED[name] })])
        expect(mismatches[0].actual).not.toBe(PINNED[name])
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})
