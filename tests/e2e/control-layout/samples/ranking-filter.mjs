import assert from 'node:assert/strict'

export default async function rankingFilter({ page, width, theme, target, failures }) {
    const team = 'Harbor City Invitational Basketball Club (you)'
    const row = page.getByRole('region', { name: 'Rankings' })
    const picker = page.getByRole('dialog', { name: 'League team' })
    const option = picker.getByRole('button', { name: team, exact: true })
    await row.getByRole('button', { name: 'League team: All teams' }).tap()
    await option.tap()

    const chip = row.getByRole('button', { name: `League team: ${team}`, exact: true })
    const caret = chip.locator('[aria-hidden="true"]')
    await caret.waitFor()
    await page.evaluate(() => document.fonts.ready)
    const problem = await target(chip, false)
    const box = await chip.boundingBox()
    const label = await chip.getByText(team, { exact: true }).boundingBox()
    const icon = await caret.boundingBox()
    if (width === 320) assert.ok(Math.abs(box.width - (await row.boundingBox()).width * 0.45) < 1)
    const fits =
        icon.x >= label.x + label.width &&
        icon.x + icon.width <= box.x + box.width &&
        icon.y >= box.y &&
        icon.y + icon.height <= box.y + box.height
    if (!fits || problem) {
        failures.push(
            `${theme} ${width} Rankings: caret ends at ${icon.x + icon.width}, chip ends at ${box.x + box.width}; ${problem ?? 'caret misplaced'}`,
        )
    }

    await caret.tap()
    assert.equal(await option.getAttribute('aria-pressed'), 'true')
    const name = option.getByText(team, { exact: true })
    assert.ok(
        await name.evaluate(
            (node) =>
                node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight,
        ),
    )
}
