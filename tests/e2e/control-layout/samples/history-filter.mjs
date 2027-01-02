import assert from 'node:assert/strict'

export default async function historyFilter({ page, width, theme, target, failures }) {
    const mine = page.getByRole('button', { name: 'Mine', exact: true })
    const summary = page.getByRole('button', { name: 'Withdrawn + Countered' })
    const count = page.getByText('0 trades', { exact: true })
    await mine.waitFor()
    await page.evaluate(() => document.fonts.ready)
    for (const size of width === 320 ? [320, 364, 365] : [width]) {
        await page.setViewportSize({ width: size, height: 844 })
        for (const pressed of [false, true]) {
            const label = `${theme} ${size} Mine pressed=${pressed}`
            assert.equal(await mine.getAttribute('aria-pressed'), String(pressed), label)
            const problem = await target(mine, false)
            if (problem) failures.push(`${label}: ${problem}`)
            const status = await summary.boundingBox()
            const button = await mine.boundingBox()
            const total = await count.boundingBox()
            assert.equal(Boolean(total), size >= 365, label)
            assert.ok(status.x + status.width < button.x, label)
            if (total) assert.ok(button.x + button.width < total.x, label)
            assert.ok(
                await mine.evaluate((node) => {
                    const row = node.parentElement
                    return row.scrollWidth <= row.clientWidth
                }),
                label,
            )
            await mine.tap()
        }
    }
}
