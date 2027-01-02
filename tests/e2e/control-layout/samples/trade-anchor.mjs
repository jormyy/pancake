const teams = { west: 'West Harbor Wolves', east: 'Eastside Falcons' }

// A route can change which team needs a cut, so the value card above grows or shrinks while the person is still
// tapping the route below it. A control that moved 30 px put a second quick tap on Add.
export default async function tradeAnchor({ page, width, theme, target, failures }) {
    const route = team => page.getByRole('button', { name: `Choose who receives Jordan Smith. Now to ${teams[team]}`, exact: true })
    const updating = page.getByText('Updating values…')
    const editor = page.getByTestId('editor')
    // The page settles a resize after layout and before paint. The suite's fixed clock replaces animation frames,
    // and observers report in the order they were made, so a new one reads what the next frame paints.
    const painted = locator => locator.evaluate(node => new Promise(resolve => {
        const observer = new ResizeObserver(() => { observer.disconnect(); resolve(node.getBoundingClientRect()) })
        observer.observe(node)
    }))
    await route('west').waitFor()
    await page.evaluate(() => document.fonts.ready)
    for (const start of [0, 40, 130]) {
        await editor.evaluate((node, top) => { node.scrollTop = top }, start)
        for (const [from, to] of [['west', 'east'], ['east', 'west'], ['west', 'east'], ['east', 'west']]) {
            await route(from).tap()
            const before = await painted(route(from))
            await page.getByRole('button', { name: `Route Jordan Smith to ${teams[to]}`, exact: true }).tap()
            await page.getByRole('dialog').waitFor({ state: 'hidden' })
            await updating.waitFor()
            const during = await painted(route(to))
            await page.evaluate(() => dispatchEvent(new Event('values')))
            await updating.waitFor({ state: 'hidden' })
            const after = await painted(route(to))
            for (const [when, { top }] of [['while values update', during], ['when values arrive', after]]) {
                if (Math.abs(top - before.top) > 1) failures.push(`${theme} ${width} at ${start}: the route to ${to} moved ${(top - before.top).toFixed(1)} px ${when}`)
            }
        }
    }
    // The offer behind a counter can change while the person is tapping. The reason has to be in view, and the tap still has to land.
    const reopen = page.getByRole('button', { name: 'Reopen offer' })
    for (const start of [0, 40, 130, 300]) {
        await editor.evaluate((node, top) => { node.scrollTop = top }, start)
        await route('west').focus()
        const before = await painted(route('west'))
        for (const shown of [true, false]) {
            await page.evaluate(() => dispatchEvent(new Event('offer')))
            await reopen.waitFor({ state: shown ? 'visible' : 'hidden' })
            const { top } = await painted(route('west'))
            if (Math.abs(top - before.top) > 1) failures.push(`${theme} ${width} at ${start}: the route moved ${(top - before.top).toFixed(1)} px when the notice ${shown ? 'appeared' : 'went'}`)
            const problem = shown && await target(reopen)
            if (problem) failures.push(`${theme} ${width} at ${start}: Reopen offer ${problem}`)
        }
    }
    // Scrolling back must not leave a hole where the value card was taller.
    await editor.evaluate(node => { node.scrollTop = 300 })
    await page.waitForFunction(node => !node.firstElementChild.firstElementChild.style.marginBottom, await editor.elementHandle())
}
