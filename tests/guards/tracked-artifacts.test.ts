import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')

export const trackedArtifactViolations = (files: string[]) => files.filter(file => {
    const captured = /\.(?:png|jpe?g|gif|webp)$/i.test(file) && !/^(?:assets|public|ios)\//.test(file)
    return captured || /-report\.json$/i.test(file)
})

it('keeps screenshots and capture reports out of tracked source', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
    expect(trackedArtifactViolations(tracked)).toEqual([])
})

it('names a screenshot outside the asset roots and a capture report', () => {
    expect(trackedArtifactViolations([
        'assets/images/icon.png',
        'public/pwa-192.png',
        'app/screenshots/home.png',
        'docs/evidence/capture-report.json',
        'tests/fixtures/identity/player-index.json',
    ])).toEqual(['app/screenshots/home.png', 'docs/evidence/capture-report.json'])
})
