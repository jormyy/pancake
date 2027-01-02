import assert from 'node:assert/strict'

// Nothing on League Settings may shift while deadlines are checked, so every press lands where aimed.
const CONTROLS = [
    ['waivers', 'a[href="/players?section=waivers"]'],
    ['adds', 'a[href="/players?section=players"]'],
    ['trades', 'a[href="/trades?tab=offers"]'],
    ['copy', '[aria-label="Copy invite code"]'],
    ['share', '[aria-label="Share invite code PANCAKE2027"]'],
    ['bracket', '[aria-label="Open playoff bracket"]'],
    ['commissioner', '[aria-label="Open commissioner settings"]'],
]

async function snapshot(page) {
    return page.evaluate((selectors) => {
        const rects = {}
        for (const [name, selector] of selectors) {
            const node = document.querySelector(selector)
            if (!node) continue
            const { top, bottom, height } = node.getBoundingClientRect()
            rects[name] = {
                top: Math.round(top * 10) / 10,
                bottom: Math.round(bottom * 10) / 10,
                height: Math.round(height * 10) / 10,
            }
        }
        const status = document.querySelector('[role="status"]')
        const visibleStatus = [...document.querySelectorAll('[aria-hidden="true"]')].find((node) =>
            /Checking…|Updating…|Could not verify deadlines\.|Offline\. Reconnect/.test(node.textContent || ''),
        )
        const addsText = document.querySelector('a[href="/players?section=players"]')?.textContent ?? null
        return {
            rects,
            statusText: status?.textContent ?? null,
            statusBusy: status?.getAttribute('aria-busy') ?? null,
            visibleStatusText: visibleStatus?.textContent ?? null,
            addsText,
            retryCount: document.querySelectorAll('button[aria-label="Retry deadlines"]').length,
            truncated: visibleStatus ? visibleStatus.scrollWidth > visibleStatus.clientWidth + 1 : false,
            overflowX: document.documentElement.scrollWidth > window.innerWidth,
        }
    }, CONTROLS)
}

function recordMoves(before, after, where, failures) {
    for (const [name] of CONTROLS) {
        if (!before.rects[name] || !after.rects[name]) continue
        if (JSON.stringify(before.rects[name]) !== JSON.stringify(after.rects[name])) {
            failures.push(`${where} ${name} moved: ${JSON.stringify({ before: before.rects[name], after: after.rects[name] })}`)
        }
    }
    if (after.truncated) failures.push(`${where}: visible status clipped (${after.visibleStatusText})`)
    if (after.overflowX) failures.push(`${where}: horizontal overflow`)
}

export default async function settingsDeadlines({ page, width, theme, target, contrast, failures }) {
    await page.evaluate(() => document.fonts.ready)
    const sizes = width === 320
        ? [[320, 844], [390, 844]]
        : [[768, 1024], [1366, 768], [1920, 1080]]

    const open = async (scenario, clear = true) => {
        await page.evaluate(([next, reset]) => window['__settingsDeadlines'].open(next, reset), [scenario, clear])
        if (scenario !== 'none-setup') {
            await page.waitForFunction(() => window['__settingsDeadlines'].pendingCount() > 0)
        }
    }
    const release = async (override) => {
        await page.evaluate((opts) => window['__settingsDeadlines'].release(opts), override)
    }

    for (const [wide, high] of sizes) {
        await page.setViewportSize({ width: wide, height: high })
        const at = `${theme} ${wide}×${high}`

        for (const scenario of ['one', 'none-active', 'several']) {
            await open(scenario, true)
            const loading = await snapshot(page)
            assert.equal(loading.statusText, 'Checking…', `${at} ${scenario} loading status`)
            assert.equal(loading.statusBusy, 'true', `${at} ${scenario} loading aria-busy`)
            await release({ scenario })
            await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === 'Deadlines updated.')
            const loaded = await snapshot(page)
            recordMoves(loading, loaded, `${at} ${scenario} loading->loaded`, failures)
        }

        await open('none-setup', true)
        const setup = await snapshot(page)
        if (setup.statusText !== 'Deadlines updated.') failures.push(`${at} none-setup flashed ${setup.statusText}`)
        assert.equal(setup.rects.waivers, undefined, `${at} none-setup omits waivers`)
        assert.ok(setup.rects.trades && setup.rects.trades.height <= 48, `${at} none-setup has no empty gap`)

        await open('error', true)
        const beforeError = await snapshot(page)
        await release({ fail: true })
        const retry = page.getByRole('button', { name: 'Retry deadlines' })
        await retry.waitFor()
        const errored = await snapshot(page)
        assert.equal(errored.statusText, 'Could not verify deadlines.', `${at} error status`)
        recordMoves(beforeError, errored, `${at} loading->error`, failures)
        const retryProblem = await target(retry, false)
        if (retryProblem) failures.push(`${at} Retry target: ${retryProblem}`)
        const retryContrast = await contrast(retry)
        if (retryContrast < 4.5) failures.push(`${at} Retry contrast: ${retryContrast.toFixed(2)}:1`)
        await retry.click()
        await page.waitForFunction(() => window['__settingsDeadlines'].pendingCount() > 0)
        const retrying = await snapshot(page)
        recordMoves(errored, retrying, `${at} error->retrying`, failures)
        await release({ fail: false, scenario: 'one' })
        await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === 'Deadlines updated.')
        const recovered = await snapshot(page)
        recordMoves(retrying, recovered, `${at} retrying->recovered`, failures)

        await page.context().setOffline(true)
        try {
            await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === 'Offline. Reconnect to refresh these details.')
            const offline = await snapshot(page)
            recordMoves(recovered, offline, `${at} loaded->offline`, failures)
        } finally {
            await page.context().setOffline(false)
        }
        await page.waitForFunction(() => window['__settingsDeadlines'].pendingCount() > 0)
        const reconnecting = await snapshot(page)
        await release({ fail: false, scenario: 'one' })
        await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === 'Deadlines updated.')
        const onlineAgain = await snapshot(page)
        recordMoves(reconnecting, onlineAgain, `${at} offline->reconnected`, failures)

        await page.evaluate(() => window['__settingsDeadlines'].remount())
        await page.waitForFunction(() => window['__settingsDeadlines'].pendingCount() > 0)
        const savedReturn = await snapshot(page)
        if (savedReturn.statusText !== 'Deadlines updated.') failures.push(`${at} saved return flashed ${savedReturn.statusText}`)
        recordMoves(onlineAgain, savedReturn, `${at} return->checking`, failures)
        await release({ fail: false, scenario: 'one' })
        await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === 'Deadlines updated.')
        const savedDone = await snapshot(page)
        recordMoves(savedReturn, savedDone, `${at} return->done`, failures)

        // Saving a weekly add limit marks the server view stale during cooldown; keep last known values readable while updating and recover without Retry.
        const remountAfterSave = wide === 390 || wide === 1366
        await page.evaluate(([limit, remount]) => window['__settingsDeadlines'].saveWeeklyAddLimit(limit, remount), [8, remountAfterSave])
        await page.waitForFunction(() => window['__settingsDeadlines'].pendingCount() > 0)
        const updatingInitial = await snapshot(page)
        assert.equal(updatingInitial.statusText, 'Updating…', `${at} save initial updating status`)
        assert.equal(updatingInitial.statusBusy, 'true', `${at} save initial updating aria-busy`)
        assert.equal(updatingInitial.retryCount, 0, `${at} save initial shows no Retry`)
        assert.ok(updatingInitial.addsText?.includes('7 of 7'), `${at} save initial keeps last known adds`)
        recordMoves(savedDone, updatingInitial, `${at} saved->updating`, failures)
        await release({ fail: false, scenario: 'one', stale: true, limit: 8 })
        await page.waitForFunction(() => window['__settingsDeadlines'].pendingCount() === 0)
        const staleWaiting = await snapshot(page)
        assert.equal(staleWaiting.statusText, 'Updating…', `${at} stale reply keeps Updating…`)
        assert.equal(staleWaiting.statusBusy, 'true', `${at} stale reply aria-busy`)
        assert.equal(staleWaiting.visibleStatusText, 'Updating…', `${at} stale reply visible status`)
        assert.equal(staleWaiting.retryCount, 0, `${at} stale reply shows no Retry`)
        assert.ok(staleWaiting.addsText?.includes('7 of 7'), `${at} stale reply preserves freshness guard`)
        recordMoves(updatingInitial, staleWaiting, `${at} updating->stale`, failures)
        const updatingCountContrast = await contrast(page.locator('a[href="/players?section=players"]').getByText('7 of 7', { exact: true }))
        if (updatingCountContrast < 4.5) failures.push(`${at} Updating count contrast: ${updatingCountContrast.toFixed(2)}:1`)
        await page.waitForFunction(() => window['__settingsDeadlines'].pendingCount() > 0)
        await release({ fail: false, scenario: 'one', stale: false, limit: 8 })
        await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === 'Deadlines updated.')
        const staleRecovered = await snapshot(page)
        assert.equal(staleRecovered.statusBusy, 'false', `${at} stale recovery clears aria-busy`)
        assert.equal(staleRecovered.retryCount, 0, `${at} stale recovery shows no Retry`)
        assert.ok(staleRecovered.addsText?.includes('8 of 8'), `${at} stale recovery updates adds to 8 of 8`)
        recordMoves(staleWaiting, staleRecovered, `${at} stale->recovered`, failures)

        if (wide === 320 || wide === 1920) {
            await open('one', true)
            const coldLoading = await snapshot(page)
            await release({ fail: false, scenario: 'one', stale: true, limit: 7 })
            await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === 'Updating…')
            const coldStale = await snapshot(page)
            assert.equal(coldStale.retryCount, 0, `${at} cold stale shows no Retry`)
            assert.ok(!coldStale.addsText?.includes('7 of 7'), `${at} cold stale preserves freshness guard`)
            recordMoves(coldLoading, coldStale, `${at} cold->stale`, failures)
            await page.waitForFunction(() => window['__settingsDeadlines'].pendingCount() > 0)
            await release({ fail: false, scenario: 'one', stale: false, limit: 7 })
            await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === 'Deadlines updated.')
            const coldRecovered = await snapshot(page)
            assert.ok(coldRecovered.addsText?.includes('7 of 7'), `${at} cold stale recovers automatically`)
            recordMoves(coldStale, coldRecovered, `${at} cold stale->recovered`, failures)
        }

        for (const [scenario, selector, expectedAction] of [
            ['one', '[aria-label="Open playoff bracket"]', 'bracket'],
            ['several', 'a[href="/players?section=players"]', 'link:/players?section=players'],
        ]) {
            await open(scenario, true)
            await page.evaluate(() => window['__settingsDeadlines'].clearActions())
            const box = await page.locator(selector).boundingBox()
            assert.ok(box, `${at} ${scenario} missing ${selector}`)
            const x = box.x + box.width / 2
            const y = box.y + box.height / 2
            await page.mouse.move(x, y)
            await page.mouse.down()
            await release({ scenario })
            await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent === 'Deadlines updated.')
            await page.mouse.up()
            const actions = await page.evaluate(() => window['__settingsDeadlines'].actions())
            if (!actions.includes(expectedAction)) {
                failures.push(`${at} ${scenario} press aimed at ${expectedAction} landed on ${JSON.stringify(actions)}`)
            }
        }
    }
}
