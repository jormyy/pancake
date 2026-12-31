import assert from 'node:assert/strict'

export default async function matchup({ page, width, theme, target, failures }) {
    if (width !== 320) return
    const button = (name) => page.getByRole('button', { name, exact: true })
    const logos = 'https://a.espncdn.com/**'
    await page.route(logos, (route) => route.fulfill({ path: 'public/pwa-192.png' }))
    try {
        await button('Show matchup').click()
        await page.getByTestId('matchup-game-clock').first().waitFor()
        await page.evaluate(() =>
            Promise.all([
                document.fonts.ready,
                ...Array.from(document.images, (img) => img.decode()),
            ]),
        )
    } finally {
        await page.unroute(logos)
    }

    const slot = page.getByLabel('PG slot, Jamie Lake', { exact: true })
    const box = await slot.boundingBox()
    const y = box.y + box.height / 2
    for (const [i, name] of ['Jamie Lake', 'Robin West'].entries()) {
        const label = `${theme} ${width} ${name}`
        const profile = button(`Open ${name} player profile`)
        assert.equal(await profile.getByTestId('team-logo').count(), 2, label)
        await profile.getByLabel('Questionable').waitFor()
        const clock = profile.getByTestId('matchup-game-clock')
        assert.equal(await clock.innerText(), 'Q3 11:20', label)
        const escape = await clock.evaluate((node) => {
            const text = node.getBoundingClientRect()
            const bounds = node.closest('button').getBoundingClientRect()
            return Math.max(
                bounds.left - text.left,
                text.right - bounds.right,
                bounds.top - text.top,
                text.bottom - bounds.bottom,
                node.scrollWidth - node.clientWidth,
                node.scrollHeight - node.clientHeight,
            )
        })
        if (escape > 0)
            failures.push(`${label}: game clock outside profile or clipped by ${escape}px`)

        const score = button(`Score breakdown for ${name}`)
        const problem = await target(score, false)
        if (problem) failures.push(`${label} score: ${problem}`)
        const rect = await score.boundingBox()
        const overlap = i ? box.x + box.width - rect.x : rect.x + rect.width - box.x
        if (overlap > 0) failures.push(`${label}: score overlaps PG by ${overlap}px`)
        const x = i ? box.x + box.width - 2 : box.x + 2
        const owns = await slot.evaluate(
            (node, point) => node.contains(document.elementFromPoint(point.x, point.y)),
            { x, y },
        )
        if (!owns) failures.push(`${label}: PG lost its edge`)
        await page.touchscreen.tap(x, y)
        if ((await page.locator('output').innerText()) !== String(i))
            failures.push(`${label}: PG opened a score`)
        await page.touchscreen.tap(i ? rect.x + 2 : rect.x + rect.width - 2, y)
        if ((await page.locator('output').innerText()) !== String(i + 1))
            failures.push(`${label}: wrong score tap count`)
    }
}
