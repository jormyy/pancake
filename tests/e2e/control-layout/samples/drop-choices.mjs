import assert from 'node:assert/strict'

const choices = [
    ['Casey North', 'bench', 'Active'],
    ['Alexandra Montgomery-Jones', 'ir-a', 'IR'],
    ['Alexandra Montgomery-Jordan', 'ir-b', 'IR'],
    ['Cameron Westbrook-Martin', 'taxi-a', 'Taxi'],
    ['Cameron Westbrook-Mason', 'taxi-b', 'Taxi'],
]

export default async function dropChoices({ page, width, theme, target, failures }) {
    const sheet = page.getByRole('dialog')
    const players = sheet.getByTestId('player-row-content')
    await players.first().waitFor()
    assert.deepEqual(
        await players.getByTestId('player-name-line').allTextContents(),
        choices.map(([name]) => name),
    )

    const copy = players.locator(
        '[data-testid="player-name-line"], [data-testid="player-meta-line"] > span',
    )
    // At 430 the buttons can sit beside the player, but the names still need two lines.
    for (const size of width === 320 ? [375, 390, 430, width] : [width]) {
        await page.setViewportSize({ width: size, height: 844 })
        const clipped = await copy.evaluateAll((nodes) =>
            nodes
                .filter((node) => {
                    const box = node.getBoundingClientRect()
                    return (
                        !box.width ||
                        box.left < 0 ||
                        box.right > innerWidth ||
                        node.scrollWidth > node.clientWidth + 1 ||
                        node.scrollHeight > node.clientHeight + 1
                    )
                })
                .map(
                    (node) => `${node.textContent} (${node.scrollWidth} in ${node.clientWidth}px)`,
                ),
        )
        for (const text of clipped) failures.push(`${theme} ${size} drop picker clips ${text}`)
    }

    if (width === 768) {
        const [, ir, irLocked, taxi, taxiLocked] = await players.evaluateAll((nodes) =>
            nodes.map((node) => node.parentElement.getBoundingClientRect().height),
        )
        if (irLocked !== ir || taxiLocked !== taxi)
            failures.push(`${theme} a lock grew its row: ${JSON.stringify({ ir, irLocked, taxi, taxiLocked })}`)
    }

    let title = 'Add Terry Lane'
    for (const [index, [name, id, slot]] of choices.entries()) {
        const player = players.nth(index)
        const row = player.locator('..')
        const meta = player.getByTestId('player-meta-line')
        assert.deepEqual(await meta.locator(':scope > span').allTextContents(), [
            'BAY · PG, SG',
            slot,
        ])
        const lock = meta.getByRole('button', { name: 'Locked by a pending trade' })
        const locked = id.endsWith('-b')
        assert.equal(await lock.count(), locked ? 1 : 0)
        if (locked) {
            const problem = await target(lock, true)
            if (problem) failures.push(`${theme} ${width} ${name} lock: ${problem}`)
            const [dialog] = await Promise.all([page.waitForEvent('dialog'), lock.tap()])
            assert.equal(dialog.message().trim(), 'Locked by a pending trade')
            assert.equal(await page.getByRole('dialog', { name: title, exact: true }).count(), 1)
        }
        const actions = [[`Drop ${name}`, 'active']]
        if (slot !== 'Active') actions.push([`Drop ${name} and add to ${slot}`, slot.toLowerCase()])
        for (const [label, destination] of actions) {
            const button = row.getByRole('button', { name: label, exact: true })
            const problem = await target(button, false)
            if (problem) failures.push(`${theme} ${width} ${label}: ${problem}`)
            await button.tap()
            title = `${id} to ${destination}`
            await page.getByRole('dialog', { name: title, exact: true }).waitFor()
        }
    }
}
