import assert from 'node:assert/strict'

export default async function players({ page, width, theme, target, failures }) {
    await page.getByRole('heading', { name: 'League History' }).waitFor()
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.getByText('Claimed', { exact: true }).count(), 20)
    for (const name of ['Move Player A to IR', 'Load More']) {
        const button = page.getByRole('button', { name, exact: true })
        assert.ok(await button.isEnabled(), name)
        const problem = await target(button, false)
        if (problem) failures.push(`${theme} ${width} ${name}: ${problem}`)
    }
}
