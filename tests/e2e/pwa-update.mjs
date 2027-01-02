import { spawn } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { createBrowser, openCdpClient, selectCdpPageTarget } from './browser-agent.mjs'
import { ownScenarioResource, releaseScenarioResource, runWithScenarioResourceOwner } from './scenario-resource-owner.mjs'
import { readPwaRelease } from './pwa-update-release.mjs'
import { isMainModule } from './is-main-module.mjs'

const ROOT = process.cwd()
const BUDGETS = JSON.parse(await readFile(path.join(ROOT, 'tests/e2e/performance-budgets.json'), 'utf8')).globalBudgets
const ARTIFACT_DIR = path.resolve(process.env.E2E_PWA_UPDATE_ARTIFACT_DIR ??
  path.join(os.tmpdir(), `pancake-pwa-update-${process.pid}`))
const REPORT_PATH = path.resolve(process.env.E2E_PWA_UPDATE_REPORT_PATH ?? path.join(ARTIFACT_DIR, 'summary.json'))
const PORT = Number(process.env.E2E_PWA_UPDATE_PORT ?? 8801)
const TIMEOUT = Number(process.env.E2E_PWA_UPDATE_TIMEOUT_MS ?? 60_000)
const readArg = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const parseEvalJson = (output) => {
  const value = JSON.parse(output.split('\n').filter(Boolean).at(-1))
  return typeof value === 'string' ? JSON.parse(value) : value
}
const rawBrowser = createBrowser({ cwd: ROOT, defaultTimeout: TIMEOUT })
const browser = async (session, args) => {
  const started = new Date().toISOString()
  try {
    const output = await rawBrowser(session, args)
    await appendFile(path.join(ARTIFACT_DIR, 'commands.jsonl'),
      `${JSON.stringify({ started, command: ['agent-browser', '--session', session, ...args], output })}\n`)
    return output
  } catch (error) {
    await appendFile(path.join(ARTIFACT_DIR, 'commands.jsonl'),
      `${JSON.stringify({ started, command: ['agent-browser', '--session', session, ...args], error: String(error) })}\n`)
    throw error
  }
}

const serve = async (root, port) => {
  const proc = spawn('node', [path.join(ROOT, 'tests/e2e/static-web-server.mjs'), `--root=${root}`, `--port=${port}`],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  let exit = false
  let launchError
  let ready = false
  let output = ''
  proc.on('error', (error) => { launchError = error })
  proc.on('exit', () => { exit = true })
  proc.stdout.on('data', (bytes) => { output += String(bytes); ready ||= output.includes('Static E2E web server listening') })
  proc.stderr.on('data', (bytes) => { output += String(bytes) })
  const stop = async () => {
    if (!exit) {
      proc.kill('SIGTERM')
      for (let attempt = 0; attempt < 50 && !exit; attempt += 1) await sleep(100)
      if (!exit) throw new Error('Owned PWA server did not stop')
    }
    await writeFile(path.join(ARTIFACT_DIR, 'server.log'), output)
    releaseScenarioResource(`server:${proc.pid}`)
  }
  ownScenarioResource(`server:${proc.pid}`, `PWA update static server ${proc.pid}`, stop)
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (launchError) throw launchError
    if (exit) throw new Error(`PWA static server exited before readiness: ${output}`)
    if (ready) return stop
    await sleep(100)
  }
  throw new Error('PWA static server readiness timed out')
}

const WORKER_STATE = `(async () => {
  const controller = navigator.serviceWorker.controller;
  const version = controller ? await new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); resolve(null); }, 3000);
    channel.port1.onmessage = event => {
      clearTimeout(timer); channel.port1.close(); resolve(event.data?.version ?? null);
    };
    controller.postMessage({type:'PANCAKE_WORKER_VERSION'}, [channel.port2]);
  }) : null;
  return JSON.stringify({
    origin: location.origin, version, timeOrigin: performance.timeOrigin,
    visibilityState: document.visibilityState,
    documentRelease: document.querySelector('meta[name="pancake-release"]')?.content ?? null,
    updateNotice: document.getElementById('pancake-update-notice')?.innerText ?? null,
    fontsLoaded: [...new Set([...document.fonts].filter(font => font.status === 'loaded').map(font => font.family))].sort(),
    navigationType: performance.getEntriesByType('navigation')[0]?.type ?? null,
    navigation: performance.getEntriesByType('navigation')[0]?.toJSON() ?? null,
    online: navigator.onLine, cacheKeys: await caches.keys(),
    shellPaintMs: performance.getEntriesByName('pancake-boot-shell')[0]?.startTime ?? null,
    appMountedMs: performance.getEntriesByName('pancake-app-mounted')[0]?.startTime ?? null,
    firstContentfulPaintMs: performance.getEntriesByType('paint').find(e => e.name === 'first-contentful-paint')?.startTime ?? null,
    mountedText: (document.getElementById('root')?.innerText ?? '').replace(/\\s+/g,' ').trim().slice(0,200),
    resources: performance.getEntriesByType('resource').filter(e => ['script','css','link'].includes(e.initiatorType))
      .map(e => ({url:e.name,startTime:e.startTime,duration:e.duration,transferSize:e.transferSize,workerStart:e.workerStart})),
    documentCount: Number(sessionStorage.getItem('pwa-update-documents') ?? '0'),
    probe: JSON.parse(sessionStorage.getItem('pwa-update-probe') ?? 'null')
  });
})()`

export const cacheCheck = (release) => `(async () => {
  const expected = ${JSON.stringify(release.bootHashes)};
  const keys = await caches.keys();
  const problems = [];
  for (const [url, hash] of Object.entries(expected)) {
    const key = ${JSON.stringify(release.version)} + (url === '/' ? '-public-v1-shell' : '-public-v1-assets');
    if (!keys.includes(key)) { problems.push(url + ': cache missing'); continue; }
    const response = await (await caches.open(key)).match(url);
    if (!response) { problems.push(url + ': entry missing'); continue; }
    const bytes = await response.arrayBuffer();
    const actual = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))
      .map(n => n.toString(16).padStart(2,'0')).join('');
    if (actual !== hash) problems.push(url + ': wrong bytes');
  }
  return JSON.stringify({keys,checked:Object.keys(expected).length,problems});
})()`

const waitForState = async (session, predicate, read = async () => parseEvalJson(await browser(session, ['eval', WORKER_STATE]))) => {
  const deadline = Date.now() + TIMEOUT
  let state
  let lastError
  while (Date.now() < deadline) {
    try {
      state = await read()
      if (predicate(state)) return state
    } catch (error) { lastError = String(error) }
    await sleep(250)
  }
  throw new Error(`PWA state timed out: ${JSON.stringify({ state, lastError })}`)
}

/** @param {{ previousRoot?: string, nextRoot?: string }} options */
export async function runPwaUpdateGate({ previousRoot, nextRoot } = {}) {
  await mkdir(ARTIFACT_DIR, { recursive: true })
  await mkdir(path.dirname(REPORT_PATH), { recursive: true })
  const session = process.env.E2E_PWA_UPDATE_SESSION ?? `pwa-update-${process.pid}`
  const checks = []
  const report = { status: 'FAIL', previousRoot, nextRoot, origin: `http://127.0.0.1:${PORT}`,
    scope: 'Anonymous Chromium update and offline reload (including background activation with zero online next-release load and HTTP cache eviction); actual registration.update API triggers the check. No Safari, signed-in upgrade, installed PWA or push claim.',
    checks, releases: null, before: null, after: null, offline: null, backgroundOffline: null, error: null }
  const record = (name, pass, detail) => {
    checks.push({ name, status: pass ? 'PASS' : 'FAIL', detail })
  }
  return runWithScenarioResourceOwner('pwa-update', async () => {
    if (!previousRoot || !nextRoot) throw new Error('pwa-update requires --previous=<dir> and --next=<dir>')
    if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('Invalid PWA update port')
    const previous = await readPwaRelease(path.resolve(previousRoot))
    const next = await readPwaRelease(path.resolve(nextRoot))
    report.releases = { previous, next }
    record('distinct verified production releases', previous.version !== next.version && previous.bundleDigest !== next.bundleDigest,
      { previous: previous.version, next: next.version })
    if (checks.at(-1).status !== 'PASS') throw new Error('PWA update requires distinct releases')
    const liveRoot = await mkdtemp(path.join(ARTIFACT_DIR, 'origin-'))
    ownScenarioResource(`origin:${liveRoot}`, 'PWA origin symlink', () => rm(liveRoot, { recursive: true }))
    const live = path.join(liveRoot, 'current')
    await symlink(previous.root, live, 'dir')
    const stopServer = await serve(live, PORT)
    await browser(session, ['open', `${report.origin}/`])
    let before = await waitForState(session, state => state.version === previous.version && state.appMountedMs !== null && state.mountedText.length > 0)
    report.before = before
    record('previous controller is the previous release', before.origin === report.origin && before.version === previous.version, before)
    const previousCache = parseEvalJson(await browser(session, ['eval', cacheCheck(previous)]))
    record('previous boot cache contains exact release bytes', previousCache.problems.length === 0, previousCache)
    await browser(session, ['snapshot'])
    const endpoint = (await browser(session, ['get', 'cdp-url'])).match(/ws:\/\/\S+/)?.[0]
    if (!endpoint) throw new Error('Owned browser CDP endpoint is missing')
    const cdp = await openCdpClient(endpoint)
    ownScenarioResource(`cdp:${session}`, 'PWA document observer', async () => { cdp.close() })
    const { targetInfos } = await cdp.send('Target.getTargets')
    const page = selectCdpPageTarget(targetInfos)
    if (!page || new URL(page.url).origin !== report.origin) throw new Error('PWA observer target does not match the owned origin')
    const { sessionId } = await cdp.send('Target.attachToTarget', {targetId:page.targetId,flatten:true})
    await cdp.send('Page.enable', {}, sessionId)
    const scriptReceipt = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {source:`
      if (window.top === window) {
        sessionStorage.setItem('pwa-update-documents',String(Number(sessionStorage.getItem('pwa-update-documents') || '0') + 1));
      }
    `}, sessionId)
    await appendFile(path.join(ARTIFACT_DIR, 'commands.jsonl'),`${JSON.stringify({command:['CDP','Page.enable','Page.addScriptToEvaluateOnNewDocument'],targetOrigin:report.origin,scriptReceipt})}\n`)
    await browser(session, ['reload'])
    before = await waitForState(session, state => state.version === previous.version && state.appMountedMs !== null && state.mountedText.length > 0)
    report.before = before
    record('document observer runs before deployment', before.documentCount === 1, {documentCount:before.documentCount})
    if (before.documentCount !== 1) throw new Error('Document observer did not run')
    await browser(session, ['eval', `(() => {
      sessionStorage.setItem('pwa-update-documents','0');
      const probe = {timeOrigin:performance.timeOrigin, controllerChanges:0, pageHides:0};
      const save = () => sessionStorage.setItem('pwa-update-probe',JSON.stringify(probe));
      navigator.serviceWorker.addEventListener('controllerchange',()=>{probe.controllerChanges++;save();});
      window.addEventListener('pagehide',()=>{probe.pageHides++;save();});
      save(); return JSON.stringify(probe);
    })()`])
    await symlink(next.root, path.join(liveRoot, 'next'), 'dir')
    await rename(path.join(liveRoot, 'next'), live)
    await browser(session, ['eval', `(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error('Previous registration missing');
      await registration.update(); return 'Update requested';
    })()`])
    const { targetId: backgroundTarget } = await cdp.send('Target.createTarget', { url: 'about:blank' })
    await cdp.send('Target.activateTarget', { targetId: backgroundTarget })
    const preForeground = await waitForState(session, state => state.version === next.version, async () => {
      const { result } = await cdp.send('Runtime.evaluate', { expression: WORKER_STATE, awaitPromise: true, returnByValue: true }, sessionId)
      return JSON.parse(result.value)
    })
    const { result: foregroundStart } = await cdp.send('Runtime.evaluate', { expression: 'performance.now()', returnByValue: true }, sessionId)
    await cdp.send('Target.activateTarget', { targetId: page.targetId })
    await cdp.send('Target.closeTarget', { targetId: backgroundTarget })
    const after = await waitForState(session, state => state.version === next.version && state.timeOrigin > before.timeOrigin && state.firstContentfulPaintMs !== null && state.appMountedMs !== null && state.mountedText.length > 0)
    report.after = after
    record('first automatic reload uses the next controller at the same origin',
      after.origin === before.origin && after.navigationType === 'reload' && after.documentCount === 1 && after.probe?.controllerChanges === 1 && after.probe?.pageHides === 1,
      { navigationType: after.navigationType, documentCount: after.documentCount, probe: after.probe, version: after.version })
    const nextCache = parseEvalJson(await browser(session, ['eval', cacheCheck(next)]))
    record('next boot cache contains exact release bytes', nextCache.problems.length === 0, nextCache)
    record('activation removes old Pancake caches', nextCache.keys.filter(key => key.startsWith('pancake-')).every(key => key.startsWith(`${next.version}-`)), nextCache.keys)
    const foregroundPaintMs = after.timeOrigin === preForeground.timeOrigin
      ? Math.max(0, after.firstContentfulPaintMs - foregroundStart.value)
      : Math.max(0, after.firstContentfulPaintMs)
    record('updated document paints within the launch budget after foregrounding',
      foregroundPaintMs <= BUDGETS.launchShellPaintMs,
      { observed: foregroundPaintMs, budget: BUDGETS.launchShellPaintMs, navigationPaintMs: after.firstContentfulPaintMs, foregroundStartMs: foregroundStart.value })
    await browser(session, ['snapshot'])
    await browser(session, ['screenshot', path.join(ARTIFACT_DIR, 'first-update.png')])
    await browser(session, ['console'])
    record('no browser errors during update', (await browser(session, ['errors'])).trim() === '', 'See command log')
    await browser(session, ['set', 'offline', 'on'])
    const offlineProbe = parseEvalJson(await browser(session, ['eval', `(async () => {
      let networkBlocked = false;
      try { await fetch('/release-provenance.json?offline-probe='+Date.now(),{cache:'no-store'}); }
      catch { networkBlocked = true; }
      return JSON.stringify({online:navigator.onLine,networkBlocked});
    })()`]))
    record('browser network is actually unavailable', !offlineProbe.online && offlineProbe.networkBlocked, offlineProbe)
    await browser(session, ['reload'])
    const offline = await waitForState(session, state => state.version === next.version && state.timeOrigin > after.timeOrigin && state.appMountedMs !== null && state.mountedText.length > 0)
    report.offline = offline
    const afterOfflineProbe = parseEvalJson(await browser(session, ['eval', `(async () => {
      let networkBlocked = false;
      try { await fetch('/release-provenance.json?offline-after='+Date.now(),{cache:'no-store'}); }
      catch { networkBlocked = true; }
      return JSON.stringify({online:navigator.onLine,networkBlocked});
    })()`]))
    record('network remains unavailable after reload', afterOfflineProbe.networkBlocked, afterOfflineProbe)
    record('offline reload mounts the updated release', offline.mountedText === after.mountedText && offline.navigationType === 'reload' && offline.documentCount === 2, offline)
    await browser(session, ['snapshot'])
    await browser(session, ['screenshot', path.join(ARTIFACT_DIR, 'offline-update.png')])
    await browser(session, ['console'])
    await browser(session, ['errors'])

    // Background-update offline-boot regression check: activate the next release while
    // the tab is hidden (deferring online reload), then reload offline with no prior
    // online load of the next release, and again after evicting the volatile HTTP cache.
    const bgSession = `${session}-bg-offline`
    await symlink(previous.root, path.join(liveRoot, 'previous-bg'), 'dir')
    await rename(path.join(liveRoot, 'previous-bg'), live)
    await browser(bgSession, ['open', `${report.origin}/`])
    await waitForState(bgSession, state => state.version === previous.version && state.appMountedMs !== null && state.mountedText.length > 0)
    await browser(bgSession, ['eval', 'Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 3000))]).then(() => "ready")'])
    const bgBefore = parseEvalJson(await browser(bgSession, ['eval', WORKER_STATE]))
    const bgEndpoint = (await browser(bgSession, ['get', 'cdp-url'])).match(/ws:\/\/\S+/)?.[0]
    if (!bgEndpoint) throw new Error('Background offline browser CDP endpoint is missing')
    const bgCdp = await openCdpClient(bgEndpoint)
    ownScenarioResource(`cdp:${bgSession}`, 'PWA background offline observer', async () => { bgCdp.close() })
    const { targetInfos: bgTargets } = await bgCdp.send('Target.getTargets')
    const bgPage = selectCdpPageTarget(bgTargets)
    if (!bgPage || new URL(bgPage.url).origin !== report.origin) throw new Error('Background offline observer target does not match the owned origin')
    const { sessionId: bgSessionId } = await bgCdp.send('Target.attachToTarget', { targetId: bgPage.targetId, flatten: true })
    await bgCdp.send('Network.enable', {}, bgSessionId)
    const evalBg = async (expression) => {
      const { result } = await bgCdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, bgSessionId)
      return JSON.parse(result.value)
    }
    const { targetId: bgBlank } = await bgCdp.send('Target.createTarget', { url: 'about:blank' })
    await bgCdp.send('Target.activateTarget', { targetId: bgBlank })
    await waitForState(bgSession, state => state.visibilityState === 'hidden', () => evalBg(WORKER_STATE))
    await symlink(next.root, path.join(liveRoot, 'next-bg'), 'dir')
    await rename(path.join(liveRoot, 'next-bg'), live)
    await bgCdp.send('Runtime.evaluate', {
      expression: `(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        if (!registration) throw new Error('Previous registration missing for background update');
        await registration.update();
        return 'Update requested';
      })()`,
      awaitPromise: true,
      returnByValue: true,
    }, bgSessionId)
    const bgActivated = await waitForState(bgSession, state => state.version === next.version, () => evalBg(WORKER_STATE))
    record('background update activates without reloading the hidden document online',
      bgActivated.version === next.version && bgActivated.documentRelease === previous.version &&
        bgActivated.timeOrigin === bgBefore.timeOrigin && bgActivated.visibilityState === 'hidden',
      bgActivated)
    const bgNextCache = await evalBg(cacheCheck(next))
    record('background-activated boot cache contains exact next release bytes', bgNextCache.problems.length === 0, bgNextCache)
    // Mark the hidden tab offline and stop the static server before foregrounding
    // so neither visibilitychange nor the service worker can reach the origin.
    await bgCdp.send('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
    }, bgSessionId)
    await stopServer()
    await bgCdp.send('Target.activateTarget', { targetId: bgPage.targetId })
    await bgCdp.send('Target.closeTarget', { targetId: bgBlank })
    await browser(bgSession, ['set', 'offline', 'on'])
    const bgOfflineProbe = parseEvalJson(await browser(bgSession, ['eval', `(async () => {
      let networkBlocked = false;
      try { await fetch('/release-provenance.json?offline-bg-probe='+Date.now(),{cache:'no-store'}); }
      catch { networkBlocked = true; }
      return JSON.stringify({online:navigator.onLine,networkBlocked});
    })()`]))
    record('background offline network is actually unavailable', !bgOfflineProbe.online && bgOfflineProbe.networkBlocked, bgOfflineProbe)
    await browser(bgSession, ['reload'])
    const bgOffline = await waitForState(bgSession, state => state.timeOrigin > bgBefore.timeOrigin &&
      (state.updateNotice !== null || (state.appMountedMs !== null && state.mountedText.length > 0)))
    record('offline reload after background update mounts without an online load',
      bgOffline.version === next.version && bgOffline.documentRelease === next.version &&
        bgOffline.appMountedMs !== null && bgOffline.mountedText.length > 0 && bgOffline.updateNotice === null,
      bgOffline)
    await browser(bgSession, ['screenshot', path.join(ARTIFACT_DIR, 'background-offline-update.png')])
    await bgCdp.send('Network.clearBrowserCache', {}, bgSessionId)
    await browser(bgSession, ['reload'])
    await waitForState(bgSession, state => state.timeOrigin > bgOffline.timeOrigin &&
      (state.updateNotice !== null || (state.appMountedMs !== null && state.mountedText.length > 0)))
    await browser(bgSession, ['eval', 'Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 3000))]).then(() => "ready")'])
    const bgEvictedOffline = parseEvalJson(await browser(bgSession, ['eval', WORKER_STATE]))
    const expectedFonts = bgBefore.fontsLoaded ?? []
    record('offline reload after HTTP cache eviction mounts with cached fonts',
      bgEvictedOffline.version === next.version && bgEvictedOffline.documentRelease === next.version &&
        bgEvictedOffline.appMountedMs !== null && bgEvictedOffline.mountedText.length > 0 &&
        bgEvictedOffline.updateNotice === null &&
        expectedFonts.every(font => (bgEvictedOffline.fontsLoaded ?? []).includes(font)),
      { expectedFonts, state: bgEvictedOffline })
    await browser(bgSession, ['screenshot', path.join(ARTIFACT_DIR, 'background-offline-evicted.png')])
    await browser(bgSession, ['console'])
    record('no browser errors during background offline update', (await browser(bgSession, ['errors'])).trim() === '', 'See command log')
    report.backgroundOffline = { before: bgBefore, activated: bgActivated, offline: bgOffline, evictedOffline: bgEvictedOffline }
    if (checks.some(check => check.status !== 'PASS')) {
      throw new Error(`PWA update checks failed: ${checks.filter(check => check.status !== 'PASS').map(check => check.name).join('; ')}`)
    }
    return report
  }, {
    onComplete: async ({outcome, primaryError, cleanupError}) => {
      report.status = outcome.ok && !primaryError && !cleanupError ? 'PASS' : 'FAIL'
      report.error = [primaryError, cleanupError].filter(Boolean).map(String).join('; ') || null
      await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`)
      if (REPORT_PATH !== path.join(ARTIFACT_DIR, 'summary.json')) {
        await writeFile(path.join(ARTIFACT_DIR, 'summary.json'), `${JSON.stringify(report, null, 2)}\n`)
      }
    },
  })
}

if (isMainModule(import.meta.url)) {
  await runPwaUpdateGate({ previousRoot: readArg('previous'), nextRoot: readArg('next') })
    .then((report) => console.log(JSON.stringify({ status: report.status, origin: report.origin })))
    .catch((error) => { console.error(error); process.exitCode = 1 })
}
