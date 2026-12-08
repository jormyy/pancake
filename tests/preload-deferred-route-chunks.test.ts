import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { preloadDeferredRouteChunks } from '../scripts/preload-deferred-route-chunks.mjs'

const chunk = (stem: string) => `${stem}-${'a'.repeat(32)}.js`
const link = (stem: string) => `<link rel="preload" as="script" href="/_expo/static/js/web/${chunk(stem)}">`

async function fixture() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'preload-deferred-'))
    const chunks = [
        'draft', 'timeline', 'league', 'roster', 'trades', 'players', 'profile', 'lineup', 'matchup',
        'team-roster', 'claim-player', 'propose-trade', 'commissioner-settings', 'draft-room',
        'rookie-draft-room', 'create-league', 'join-league', 'change-password', '[id]',
    ]
    await mkdir(path.join(root, 'dist/_expo/static/js/web'), { recursive: true })
    for (const stem of [...chunks, 'entry', 'draft-room']) {
        await writeFile(path.join(root, 'dist/_expo/static/js/web', chunk(stem)), `globalThis.loaded = '${stem}'`)
    }
    return root
}

const html = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>'

it('injects each deferred route chunk only into its own exported documents', async () => {
    const root = await fixture()
    try {
        const documents = {
            'draft.html': 'draft',
            '(tabs)/draft.html': 'draft',
            'timeline.html': 'timeline',
            '(modals)/timeline.html': 'timeline',
            'player/[id].html': '[id]',
        }
        await mkdir(path.join(root, 'dist/(tabs)'), { recursive: true })
        await mkdir(path.join(root, 'dist/(modals)'), { recursive: true })
        await mkdir(path.join(root, 'dist/player'), { recursive: true })
        for (const file of Object.keys(documents)) await writeFile(path.join(root, 'dist', file), html)

        await preloadDeferredRouteChunks(root)

        for (const [file, stem] of Object.entries(documents)) {
            const output = await readFile(path.join(root, 'dist', file), 'utf8')
            expect(output).toContain(link(stem))
            for (const other of ['draft', 'timeline', '[id]'].filter(value => value !== stem)) {
                expect(output).not.toContain(link(other))
            }
            expect(output.match(/rel="preload"/g)).toHaveLength(1)
        }
    } finally { await rm(root, { recursive: true, force: true }) }
})

it('never injects deferred chunk preloads into public entry documents', async () => {
    const root = await fixture()
    try {
        const excluded = [
            'index.html', '(tabs)/index.html', 'sign-in.html', '(auth)/sign-in.html',
            'sign-up.html', '(auth)/sign-up.html', 'notification-settings.html', '+not-found.html',
        ]
        await mkdir(path.join(root, 'dist/(tabs)'), { recursive: true })
        await mkdir(path.join(root, 'dist/(auth)'), { recursive: true })
        for (const file of excluded) await writeFile(path.join(root, 'dist', file), html)

        await preloadDeferredRouteChunks(root)

        for (const file of excluded) {
            const output = await readFile(path.join(root, 'dist', file), 'utf8')
            expect(output).toBe(html)
            expect(output).not.toContain('rel="preload"')
        }
    } finally { await rm(root, { recursive: true, force: true }) }
})

it('is idempotent across repeated runs', async () => {
    const root = await fixture()
    try {
        const files = ['draft.html', 'timeline.html']
        for (const file of files) await writeFile(path.join(root, 'dist', file), html)
        await preloadDeferredRouteChunks(root)
        const first = Object.fromEntries(await Promise.all(files.map(async file => [file, await readFile(path.join(root, 'dist', file), 'utf8')])))
        await preloadDeferredRouteChunks(root)
        for (const file of files) {
            const output = await readFile(path.join(root, 'dist', file), 'utf8')
            expect(output).toBe(first[file])
            expect(output.match(/rel="preload"/g)).toHaveLength(1)
        }
    } finally { await rm(root, { recursive: true, force: true }) }
})

it('matches hashed chunks exactly instead of longer route names', async () => {
    const root = await fixture()
    try {
        await writeFile(path.join(root, 'dist/draft.html'), html)
        await writeFile(path.join(root, 'dist/draft-room.html'), html)
        await preloadDeferredRouteChunks(root)
        expect(await readFile(path.join(root, 'dist/draft.html'), 'utf8')).toContain(link('draft'))
        expect(await readFile(path.join(root, 'dist/draft.html'), 'utf8')).not.toContain(chunk('draft-room'))
        expect(await readFile(path.join(root, 'dist/draft-room.html'), 'utf8')).toContain(link('draft-room'))
    } finally { await rm(root, { recursive: true, force: true }) }
})
