import assert from 'node:assert/strict'

export default async function dates({ page, width, theme, target, contrast, failures }) {
    const matchup = page.getByRole('region', { name: 'Matchup' })
    const dates = matchup.getByRole('button')
    await dates.first().waitFor()
    assert.equal(await dates.count(), 7)
    for (const date of await dates.all()) {
        const problem = await target(date, false)
        if (problem) failures.push(`${theme} ${width} Matchup ${await date.getAttribute('aria-label')}: ${problem}`)
    }
    // A no-game day is still actionable. Selection changes the number's background, not the weekday's.
    const quiet = page.getByRole('region', { name: 'Edit lineup' }).getByRole('button', { name: 'Tuesday, November 3, no games' })
    for (const selected of [false, true]) {
        if (selected) await quiet.tap()
        assert.equal(await quiet.getAttribute('aria-current'), selected ? 'date' : null)
        for (const label of ['T', '3']) {
            const ratio = await contrast(quiet.getByText(label, { exact: true }))
            if (ratio < 4.5) failures.push(`${theme} ${width} quiet date ${label} selected=${selected}: ${ratio.toFixed(2)}:1`)
        }
    }
}
