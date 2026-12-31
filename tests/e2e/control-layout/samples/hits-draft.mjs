import assert from 'node:assert/strict'

export default async function draft({ page, width, theme, target, failures }) {
    if (width !== 320) return
    const input = page.getByRole('textbox', { name: 'Custom pick duration' })
    await input.waitFor()
    const controls = [input, ...(await page.getByRole('radio').all())]
    assert.equal(controls.length, 9)
    for (const control of controls) {
        const problem = await target(control, false)
        if (problem)
            failures.push(
                `${theme} ${width} ${await control.getAttribute('aria-label')}: ${problem}`,
            )
    }

    for (const label of ['The Extraordinarily Unstoppable Pancakes', 'via Pine Ridge Rebounders']) {
        const result = await page.getByText(label, { exact: true }).evaluate((node) => {
            const style = getComputedStyle(node)
            const size = parseFloat(style.fontSize),
                line = parseFloat(style.lineHeight)
            node.style.fontSize = `${size * 1.3}px`
            node.style.lineHeight = `${line * 1.3}px`
            const text = node.getBoundingClientRect()
            const cell = node.parentElement.getBoundingClientRect()
            const player = node.parentElement.nextElementSibling.getBoundingClientRect()
            const range = document.createRange()
            range.selectNodeContents(node)
            return {
                wraps: new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size > 1,
                fits:
                    node.scrollWidth <= node.clientWidth &&
                    node.scrollHeight <= node.clientHeight &&
                    text.left >= cell.left &&
                    text.right <= cell.right &&
                    cell.right <= player.left,
            }
        })
        if (!result.wraps || !result.fits)
            failures.push(`${theme} ${width} at 130%: ${label} ${JSON.stringify(result)}`)
    }
}
