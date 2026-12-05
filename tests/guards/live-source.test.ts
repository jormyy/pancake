import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const LIVE_FETCH = /\bfetch\s*\(\s*['"`]https?:\/\/(?:www\.)?onenumberhoops\.com\b/
const STUBBED_FETCH = /vi\.stubGlobal\(\s*['"]fetch['"]\s*,|vi\.spyOn\(\s*globalThis\s*,\s*['"]fetch['"]\s*\)/

export const liveSourceViolations = (files: { file: string; source: string }[]) => files.flatMap(({ file, source }) =>
    source.split('\n').flatMap((line, index) => LIVE_FETCH.test(line) && !STUBBED_FETCH.test(source)
        ? [{ file, line: index + 1, value: line.trim() }]
        : []))

const testFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? testFiles(full) : /\.test\.ts$/.test(entry.name) ? [full] : []
})

it('keeps tests on fixtures and stubbed fetches instead of the live source', () => {
    const sources = testFiles(path.join(ROOT, 'tests')).map(file => ({ file: path.relative(ROOT, file), source: readFileSync(file, 'utf8') }))
    expect(liveSourceViolations(sources)).toEqual([])
})

it('flags a live source fetch unless the test stubs fetch', () => {
    expect(liveSourceViolations([
        { file: 'tests/live.test.ts', source: `it('x', async () => { await fetch('https://www.onenumberhoops.com/api/players') })` },
    ])).toEqual([expect.objectContaining({ file: 'tests/live.test.ts', line: 1 })])
    expect(liveSourceViolations([
        { file: 'tests/stubbed.test.ts', source: `vi.stubGlobal('fetch', vi.fn())\nawait fetch('https://www.onenumberhoops.com/api/players')` },
    ])).toEqual([])
    expect(liveSourceViolations([
        { file: 'tests/fixture.test.ts', source: `const fixture = readFileSync('tests/fixtures/trade-values/onenumberhoops.json', 'utf8')` },
    ])).toEqual([])
})
