import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DEFERRED_ROUTE_STEMS = [
  'draft',
  'timeline',
  'league',
  'roster',
  'trades',
  'players',
  'profile',
  'lineup',
  'matchup',
  'team-roster',
  'claim-player',
  'propose-trade',
  'commissioner-settings',
  'draft-room',
  'rookie-draft-room',
  'create-league',
  'join-league',
  'change-password',
  '[id]',
]

const documentPaths = stem => stem === '[id]'
  ? ['player/[id].html']
  : [`${stem}.html`, `(tabs)/${stem}.html`, `(modals)/${stem}.html`]

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const chunkPattern = stem => new RegExp(`^${escapeRegExp(stem)}(?:[-.][a-f0-9]+)?\\.js$`)

export async function preloadDeferredRouteChunks(root) {
  const directory = path.join(root, 'dist/_expo/static/js/web')
  const emitted = await readdir(directory).catch(() => [])
  for (const stem of DEFERRED_ROUTE_STEMS) {
    const chunk = emitted.filter(file => chunkPattern(stem).test(file)).sort()[0]
    if (!chunk) continue
    const link = `<link rel="preload" as="script" href="/_expo/static/js/web/${chunk}">`
    for (const document of documentPaths(stem)) {
      const file = path.join(root, 'dist', document)
      const html = await readFile(file, 'utf8').catch(() => null)
      if (html === null || !/<head[\s>]/i.test(html) || html.includes(link)) continue
      await writeFile(file, html.replace(/<\/head>/i, `${link}</head>`))
    }
  }
}
