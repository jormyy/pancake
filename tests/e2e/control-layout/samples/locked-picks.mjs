import assert from 'node:assert/strict'

// Nothing on a screen may shift when it updates by itself, so an accepted trade that locks a pick must not grow its row.
export default async function lockedPicks({ page, width, theme, target, failures }) {
    const rows = page.getByRole('listitem')
    const change = page.getByRole('button', { name: 'Change trade' })
    const places = () =>
        rows.evaluateAll((nodes) =>
            nodes.map((node) => {
                const { top, height } = node.getBoundingClientRect()
                return { top: top + scrollY, height }
            }),
        )
    const sizes =
        width === 320
            ? [[width, 844, 'Pick'], [375, 812, 'Pick'], [430, 932, 'Pick'], [440, 956, 'Round']]
            : [[width, 844, 'Round'], [844, 390, 'Pick']]
    for (const [wide, high, heading] of sizes) {
        await page.setViewportSize({ width: wide, height: high })
        // The rows change shape with their heading, a moment after the window does.
        await page.getByLabel('Draft round').filter({ hasText: heading }).waitFor()
        const before = await places()
        assert.equal(before.length, 6)
        await change.click()
        const locks = page.getByRole('button', { name: 'Locked by a pending trade' })
        await locks.nth(2).waitFor()
        const where = `${theme} ${wide}×${high}`
        const after = await places()
        if (JSON.stringify(after) !== JSON.stringify(before))
            failures.push(`${where}: a trade lock moved the picks: ${JSON.stringify({ before, after })}`)
        for (const lock of await locks.all()) {
            const label = await lock.locator('..').evaluate((node) => {
                const text = node.querySelector('span')
                return text.scrollWidth > text.clientWidth ? `clips ${text.textContent}` : null
            })
            if (label) failures.push(`${where}: a trade lock ${label}`)
            const problem = await target(lock, true)
            if (problem) failures.push(`${where} pick lock: ${problem}`)
        }
        const [dialog] = await Promise.all([page.waitForEvent('dialog'), locks.first().tap()])
        assert.equal(dialog.message().trim(), 'Locked by a pending trade')
        await change.click()
        await locks.first().waitFor({ state: 'hidden' })
    }
}
