import assert from 'node:assert/strict'

export default async function commissioner({ page, width, theme, target, failures }) {
    const label = page.getByText('League timezone', { exact: true })
    const zone = page.getByRole('textbox', { name: 'League timezone', exact: true })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const rows = [
        ['Timezone', label, zone],
        ['FAAB', page.getByPlaceholder('FAAB balance', { exact: true }), button('Set FAAB')],
        ['Adds', page.getByPlaceholder('Weekly adds used', { exact: true }), button('Set Adds')],
    ]
    assert.equal(await zone.inputValue(), 'America/Los_Angeles')
    for (const size of width === 320 ? [320, 375] : [width]) {
        if (size !== width) await page.setViewportSize({ ...page.viewportSize(), width: size })
        const readable = await label.evaluate((node) => {
            const twoLines = 2 * parseFloat(getComputedStyle(node).lineHeight)
            return (
                node.scrollWidth <= node.clientWidth &&
                node.scrollHeight <= Math.min(node.clientHeight, twoLines)
            )
        })
        if (!readable) failures.push(`${theme} ${size} timezone label clipped or split mid-word`)
        for (const [name, first, last] of rows) {
            // The card clips overflow. A button can be inside the viewport but outside its row inset.
            const { left, right } = await first.evaluate((node) => {
                const row = node.parentElement
                const card = row.parentElement
                const start = card.getBoundingClientRect().left + card.clientLeft
                const style = getComputedStyle(row)
                return {
                    left: start + parseFloat(style.paddingLeft),
                    right: start + card.clientWidth - parseFloat(style.paddingRight),
                }
            })
            const a = await first.boundingBox()
            const b = await last.boundingBox()
            const gap = b.x - (a.x + a.width)
            const issues = []
            if (a.x < left || b.x + b.width > right || gap < 8) {
                issues.push(`pair ${a.x}–${b.x + b.width}, gap ${gap}, available ${left}–${right}`)
            }
            for (const control of first === label ? [last] : [first, last]) {
                const problem = await target(control, false)
                if (problem) issues.push(problem)
            }
            if (issues.length) failures.push(`${theme} ${size} ${name}: ${issues.join('; ')}`)
        }
    }
}
