import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stampReleaseProvenance } from '../scripts/stamp-release-provenance.mjs'
import { prepareReleaseCompatibility, retainReleaseAssets } from '../scripts/retain-release-assets.mjs'
import { digestReleaseBundle, FRONTEND_DEPLOYMENT_INPUTS } from './e2e/release-provenance.mjs'
import { readPwaRelease } from './e2e/pwa-update-release.mjs'

const roots: string[] = []
beforeEach(() => {
  vi.stubEnv('VERCEL_ENV', '')
  vi.stubEnv('PANCAKE_FETCH_PREDECESSOR', '')
  vi.stubEnv('PANCAKE_PREVIOUS_RELEASE_ROOT', '')
  vi.stubEnv('PANCAKE_PREDECESSOR_URL', '')
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network request') }))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function exportRelease(label: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pancake-retention-'))
  roots.push(root)
  await mkdir(path.join(root, 'dist/assets/fonts'), { recursive: true })
  await mkdir(path.join(root, 'app'))
  await writeFile(path.join(root, 'app/font.ts'), 'export const font = "Outfit_400Regular"')
  await writeFile(path.join(root, `dist/assets/fonts/Outfit_400Regular.${label}.ttf`), `font-${label}`)
  for (const input of FRONTEND_DEPLOYMENT_INPUTS) await writeFile(path.join(root, input), '{}')
  const html = `<meta name="pancake-release" content="pancake-build"><link rel="manifest" href="/manifest.webmanifest"><script type="module" src="/assets/main-${label}.js"></script>`
  for (const name of ['index.html', 'sign-in.html']) await writeFile(path.join(root, 'dist', name), html)
  await writeFile(path.join(root, 'dist/manifest.webmanifest'), '{}')
  await writeFile(path.join(root, `dist/assets/main-${label}.js`), `import('./${label}.js')`)
  await writeFile(path.join(root, `dist/assets/${label}.js`), `globalThis.loaded = '${label}'`)
  await writeFile(path.join(root, 'dist/sw.js'), await readFile('public/sw.js'))
  return root
}

/** The last Expo export as the old pipeline stamped it: the entry was re-emitted under /assets/pwa and chunks lived in _expo/static. */
async function exportExpoRelease() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pancake-retention-expo-'))
  roots.push(root)
  await mkdir(path.join(root, 'dist/_expo/static/js/web'), { recursive: true })
  await mkdir(path.join(root, 'dist/assets/pwa'), { recursive: true })
  await mkdir(path.join(root, 'app'))
  for (const input of FRONTEND_DEPLOYMENT_INPUTS) await writeFile(path.join(root, input), '{}')
  const html = '<meta name="pancake-release" content="pancake-build"><link rel="manifest" href="/manifest.webmanifest"><script src="/assets/pwa/entry.expo.js"></script>'
  for (const name of ['index.html', 'sign-in.html']) await writeFile(path.join(root, 'dist', name), html)
  await writeFile(path.join(root, 'dist/manifest.webmanifest'), '{}')
  await writeFile(path.join(root, 'dist/assets/pwa/entry.expo.js'), "globalThis.route = 'expo'")
  await writeFile(path.join(root, 'dist/_expo/static/js/web/entry-expo.js'), "globalThis.route = 'expo'")
  await writeFile(path.join(root, 'dist/_expo/static/js/web/league-expo.js'), "globalThis.loaded = 'expo'")
  await writeFile(path.join(root, 'dist/sw.js'), await readFile('public/sw.js'))
  return root
}

it('accepts identical same-path asset bytes without recording them as retained', async () => {
  const first = await exportRelease('a')
  await stampReleaseProvenance({ root: first, commitSha: 'a'.repeat(40) })
  const second = await exportRelease('a')
  const receipt = await retainReleaseAssets(second, path.join(first, 'dist'))
  expect(receipt.files.map((file: { path: string }) => file.path)).not.toContain('assets/a.js')
  expect(await readFile(path.join(second, 'dist/assets/a.js'), 'utf8')).toBe("globalThis.loaded = 'a'")
})

it('retains the prior route graph without precaching it and remains repeatable across releases', async () => {
  const first = await exportRelease('a')
  await stampReleaseProvenance({ root: first, commitSha: 'a'.repeat(40) })
  const second = await exportRelease('b')
  const options = { root: second, commitSha: 'b'.repeat(40), previousRelease: path.join(first, 'dist') }
  const marker = await stampReleaseProvenance(options)
  expect(await readFile(path.join(second, 'dist/assets/a.js'), 'utf8')).toBe("globalThis.loaded = 'a'")
  expect(await readFile(path.join(second, 'dist/assets/main-a.js'), 'utf8')).toBe("import('./a.js')")
  const release = await readPwaRelease(path.join(second, 'dist'))
  expect(release.commitSha).toBe('b'.repeat(40))
  expect(Object.keys(release.bootHashes)).toContain('/assets/main-b.js')
  expect(Object.keys(release.bootHashes)).not.toContain('/assets/main-a.js')
  expect(Object.keys(release.bootHashes)).not.toContain('/assets/a.js')
  expect(Object.keys(release.bootHashes)).not.toContain('/assets/fonts/Outfit_400Regular.a.ttf')
  expect(Object.keys(release.bootHashes)).toContain('/assets/fonts/Outfit_400Regular.b.ttf')
  expect((await stampReleaseProvenance(options)).bundleDigest).toBe(marker.bundleDigest)
  const third = await exportRelease('c')
  await stampReleaseProvenance({ root: third, commitSha: 'c'.repeat(40), previousRelease: path.join(second, 'dist') })
  expect(await readFile(path.join(third, 'dist/assets/b.js'), 'utf8')).toBe("globalThis.loaded = 'b'")
  await expect(readFile(path.join(third, 'dist/assets/a.js'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps the final Expo export chunks for clients that booted it, then drops them a release later', async () => {
  const expo = await exportExpoRelease()
  await stampReleaseProvenance({ root: expo, commitSha: 'e'.repeat(40) })
  const vite = await exportRelease('v')
  await stampReleaseProvenance({ root: vite, commitSha: 'f'.repeat(40), previousRelease: path.join(expo, 'dist') })
  expect(await readFile(path.join(vite, 'dist/_expo/static/js/web/league-expo.js'), 'utf8')).toBe("globalThis.loaded = 'expo'")
  await expect(readFile(path.join(vite, 'dist/_expo/static/js/web/entry-expo.js'))).rejects.toMatchObject({ code: 'ENOENT' })
  const release = await readPwaRelease(path.join(vite, 'dist'))
  expect(Object.keys(release.bootHashes).filter(url => url.startsWith('/_expo/'))).toEqual([])
  const next = await exportRelease('w')
  await stampReleaseProvenance({ root: next, commitSha: '1'.repeat(40), previousRelease: path.join(vite, 'dist') })
  await expect(readFile(path.join(next, 'dist/_expo/static/js/web/league-expo.js'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects corrupt prior bytes and conflicting immutable paths', async () => {
  const first = await exportRelease('a')
  await stampReleaseProvenance({ root: first, commitSha: 'a'.repeat(40) })
  const second = await exportRelease('b')
  await writeFile(path.join(second, 'dist/assets/a.js'), 'different bytes')
  await expect(retainReleaseAssets(second, path.join(first, 'dist'))).rejects.toThrow(/same path/)
  await rm(path.join(second, 'dist/assets/a.js'))
  await writeFile(path.join(first, 'dist/assets/a.js'), 'corrupted')
  await expect(retainReleaseAssets(second, path.join(first, 'dist'))).rejects.toThrow(/bytes differ/)
})

it.each(['production', 'opt-in'])('discovers and verifies the live predecessor for %s', async mode => {
  const previous = await exportRelease('previous')
  const marker = await stampReleaseProvenance({ root: previous, commitSha: 'a'.repeat(40) })
  const root = await exportRelease('current')
  vi.stubEnv('VERCEL_ENV', mode === 'production' ? 'production' : 'preview')
  vi.stubEnv('PANCAKE_FETCH_PREDECESSOR', mode === 'opt-in' ? '1' : '0')
  if (mode === 'opt-in') vi.stubEnv('PANCAKE_PREDECESSOR_URL', 'http://127.0.0.1:9999/release')
  const base = mode === 'production' ? 'https://pancakedynasty.vercel.app' : 'http://127.0.0.1:9999/release'
  const fetch = vi.fn(async (url: URL) => {
    expect(url.href.startsWith(`${base}/`)).toBe(true)
    const name = decodeURIComponent(url.href.slice(base.length + 1))
    return new Response(await readFile(path.join(previous, 'dist', name)))
  })
  vi.stubGlobal('fetch', fetch)
  expect(await prepareReleaseCompatibility(root, undefined)).toMatchObject({
    commitSha: marker.commitSha, bundleDigest: marker.bundleDigest,
  })
  expect(await readFile(path.join(root, 'dist/assets/previous.js'), 'utf8')).toBe("globalThis.loaded = 'previous'")
  const markerCalls = fetch.mock.calls.filter(([url]) => url.pathname.endsWith('/release-provenance.json'))
  expect(markerCalls).toHaveLength(3)
  expect(fetch).toHaveBeenCalledWith(new URL(`${base}/release-provenance.json`), {
    redirect: 'error', headers: { 'Cache-Control': 'no-cache' }, signal: expect.any(AbortSignal),
  })
})

it('recovers the live Expo-era release that recorded app.json as a deployment input', async () => {
  const expo = await exportExpoRelease()
  await stampReleaseProvenance({ root: expo, commitSha: 'e'.repeat(40) })
  const legacyInputs = ['app.json', 'package.json', 'package-lock.json', 'vercel.json']
  await writeFile(path.join(expo, 'app.json'), '{"expo":{}}')
  const markerPath = path.join(expo, 'dist/release-provenance.json')
  const marker = JSON.parse(await readFile(markerPath, 'utf8'))
  marker.artifact.inputs = await Promise.all(legacyInputs.map(async name => ({ path: name, contentBase64: (await readFile(path.join(expo, name))).toString('base64') })))
  marker.deploymentInputs = legacyInputs
  marker.bundleDigest = await digestReleaseBundle(expo, legacyInputs)
  await writeFile(markerPath, JSON.stringify(marker))
  const root = await exportRelease('vite')
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => new Response(await readFile(path.join(expo, 'dist', decodeURIComponent(url.pathname.slice(1)))))))
  expect(await prepareReleaseCompatibility(root, undefined)).toMatchObject({ commitSha: 'e'.repeat(40), bundleDigest: marker.bundleDigest })
  expect(await readFile(path.join(root, 'dist/_expo/static/js/web/league-expo.js'), 'utf8')).toBe("globalThis.loaded = 'expo'")
})

it.each(['unreachable', 'missing', 'invalid JSON', 'redirected', 'null', 'missing identity', 'short SHA', 'non-hex SHA', 'numeric SHA', 'short digest', 'non-hex digest'])(
  'fails production when the live marker is %s', async failure => {
    const root = await exportRelease('current')
    vi.stubEnv('VERCEL_ENV', 'production')
    const marker = { commitSha: 'a'.repeat(40), bundleDigest: 'b'.repeat(64) }
    const fetch = vi.fn(async () => {
      if (failure === 'unreachable') throw new Error('Network unavailable')
      if (failure === 'missing') return new Response('Missing', { status: 404 })
      if (failure === 'invalid JSON') return new Response('{')
      if (failure === 'null') return new Response('null')
      if (failure === 'missing identity') return new Response('{}')
      if (failure === 'short SHA') marker.commitSha = 'a'.repeat(39)
      if (failure === 'non-hex SHA') marker.commitSha = 'g'.repeat(40)
      if (failure === 'short digest') marker.bundleDigest = 'b'.repeat(63)
      if (failure === 'non-hex digest') marker.bundleDigest = 'g'.repeat(64)
      const response = new Response(JSON.stringify(failure === 'numeric SHA' ? { ...marker, commitSha: 1e39 } : marker))
      if (failure === 'redirected') Object.defineProperty(response, 'redirected', { value: true })
      return response
    })
    vi.stubGlobal('fetch', fetch)
    await expect(prepareReleaseCompatibility(root, undefined)).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
    await expect(readFile(path.join(root, 'dist/release-compatibility.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  },
)

it.each(['http://example.test', 'https://user:password@example.test', 'https://example.test?query=1', 'https://example.test#hash'])(
  'rejects an unsafe predecessor URL %s before fetching', async url => {
    const root = await exportRelease('current')
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('PANCAKE_PREDECESSOR_URL', url)
    await expect(prepareReleaseCompatibility(root, undefined)).rejects.toThrow(/HTTPS or an isolated loopback/)
    expect(fetch).not.toHaveBeenCalled()
  },
)

it.each(['changed identity', 'corrupt bytes', 'wrong digest'])(
  'fails production recovery for %s', async failure => {
    const previous = await exportRelease('previous')
    const marker = await stampReleaseProvenance({ root: previous, commitSha: 'a'.repeat(40) })
    const root = await exportRelease('current')
    vi.stubEnv('VERCEL_ENV', 'production')
    let markers = 0
    const fetch = vi.fn(async (url: URL) => {
      const name = decodeURIComponent(url.pathname.slice(1))
      if (name === 'release-provenance.json') {
        markers += 1
        return new Response(JSON.stringify({ ...marker,
          commitSha: failure === 'changed identity' && markers > 1 ? 'b'.repeat(40) : marker.commitSha,
          bundleDigest: failure === 'wrong digest' ? 'b'.repeat(64) : marker.bundleDigest,
        }))
      }
      return new Response(failure === 'corrupt bytes' ? 'corrupted' : await readFile(path.join(previous, 'dist', name)))
    })
    vi.stubGlobal('fetch', fetch)
    const error = failure === 'changed identity' ? /expected source and digest/
      : failure === 'corrupt bytes' ? /bytes do not match/ : /digest does not match production/
    await expect(prepareReleaseCompatibility(root, undefined)).rejects.toThrow(error)
    await expect(readFile(path.join(root, 'dist/release-compatibility.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  },
)

it.each(['', 'development', 'preview'])('never fetches during %s local builds', async environment => {
  const root = await exportRelease('local')
  vi.stubEnv('VERCEL_ENV', environment)
  vi.stubEnv('PANCAKE_PREDECESSOR_URL', 'https://predecessor.example.test')
  await expect(prepareReleaseCompatibility(root, undefined)).resolves.toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['environment', 'argument'])('prefers a verified local predecessor from the %s during production', async source => {
  const previous = await exportRelease('previous')
  const marker = await stampReleaseProvenance({ root: previous, commitSha: 'a'.repeat(40) })
  const root = await exportRelease('current')
  vi.stubEnv('VERCEL_ENV', 'production')
  vi.stubEnv('PANCAKE_FETCH_PREDECESSOR', '1')
  vi.stubEnv('PANCAKE_PREVIOUS_RELEASE_ROOT', source === 'environment' ? path.join(previous, 'dist') : '/unused')
  expect(await prepareReleaseCompatibility(root, source === 'argument' ? path.join(previous, 'dist') : undefined)).toMatchObject({
    commitSha: marker.commitSha, bundleDigest: marker.bundleDigest,
  })
  expect(fetch).not.toHaveBeenCalled()
})
