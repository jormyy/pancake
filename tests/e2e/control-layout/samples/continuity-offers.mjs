import assert from 'node:assert/strict'

export default async function offers({ page, width, theme }) {
    const list = page.getByTestId('offers')
    const button = name => page.getByRole('button', { name, exact: true })
    const last = button('View Player 10 stats')
    const end = () => list.evaluate(node => {
        node.scrollTop = node.scrollHeight
        return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))))
    })
    const anchor = () => last.evaluate(node => {
        const scroller = node.closest('[data-testid="offers"]')
        return { offset: scroller.scrollTop, y: node.getBoundingClientRect().top - scroller.getBoundingClientRect().top }
    })
    await button('View Player 9 stats').waitFor()
    await end()
    await last.waitFor()
    let before
    const mounted = await last.elementHandle()
    const offline = page.getByText('Offline. Showing saved trades.')
    await page.context().setOffline(true)
    try {
        await offline.waitFor()
        await end()
        before = await anchor()
    } finally {
        await page.context().setOffline(false)
    }
    await offline.waitFor({ state: 'detached' })
    const height = await list.evaluate(node => node.clientHeight)
    assert.ok(before.offset > height && before.y > 0 && before.y < height, `${theme} ${width}: not on page two`)
    const finish = button('Finish refresh')
    for (const step of ['reconnect', 'Back']) {
        if (step === 'Back') {
            await last.tap()
            await button('Back').tap()
        }
        const label = `${theme} ${width} last reply on ${step}`
        const reply = step === 'Back' ? await last.elementHandle() : mounted
        assert.ok(await reply.evaluate(node => node.isConnected), `${label} was replaced`)
        await finish.waitFor()
        assert.deepEqual(await anchor(), before, `${label} while checking`)
        await finish.tap()
        await finish.waitFor({ state: 'detached' })
        assert.ok(await reply.evaluate(node => node.isConnected), `${label} was replaced after refresh`)
        assert.deepEqual(await anchor(), before, `${label} after refresh`)
    }
}
