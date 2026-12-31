export default async function overflow({ page, width, theme, failures }) {
    if (width !== 320) return
    const last = page.getByRole('button', { name: 'Drop Player 15 and add to Taxi' })
    // Playwright's auto-scroll can pan even the overflow-hidden panel. Scroll only the sheet body.
    const point = await last.evaluate((button) => {
        let body = button.parentElement
        while (body && !['auto', 'scroll'].includes(getComputedStyle(body).overflowY))
            body = body.parentElement
        if (!body || button.getBoundingClientRect().top <= body.getBoundingClientRect().bottom)
            return null
        body.scrollTop = body.scrollHeight
        const { left, top, width, height } = button.getBoundingClientRect()
        const x = left + width / 2,
            y = top + height / 2
        return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null
    })
    if (!point) {
        failures.push(`${theme} ${width}: cannot scroll to the final taxi action`)
        return
    }
    await page.touchscreen.tap(point.x, point.y)
    await page.getByRole('dialog', { name: 'Player 15 to taxi', exact: true }).waitFor()
}
