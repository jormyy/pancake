import assert from 'node:assert/strict'

async function navigation(page, label, failures) {
    const links = page.getByRole('navigation', { name: 'Primary' }).getByRole('link')
    const items = await links.evaluateAll(nodes => nodes.map(node => {
        const text = node.lastElementChild
        const { left, right, top, bottom } = text.getBoundingClientRect()
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
        return { label: text.textContent, top, readable: getComputedStyle(text).fontSize === '22px'
            && left >= 0 && right <= innerWidth && text.scrollWidth <= text.clientWidth + 1 && node.contains(hit) }
    }))
    assert.equal(items.length, 5, label)
    if (new Set(items.map(item => item.top)).size < 2) failures.push(`${label}: tabs failed to wrap`)
    for (const item of items) if (!item.readable) failures.push(`${label}: clipped or covered ${item.label}`)
}

export default async function roster({ page, width, theme, failures }) {
    await page.locator('#pancake-boot-shell').evaluate(node => { node.dataset.visible = '1' })
    const client = await page.context().newCDPSession(page)
    try {
        if (width === 320) {
            // Apply the phone inset before the app measures its bars on mount.
            await client.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 44 } })
            await page.addStyleTag({ content: 'nav span, [role="navigation"] button > span {font-size:22px!important}' })
            await navigation(page, `${theme} boot`, failures)
        }
        await page.getByRole('link', { name: 'Roster', exact: true }).tap()
        const list = page.getByTestId('team')
        await list.waitFor()
        await page.evaluate(() => document.fonts.ready)
        const sizes = await list.getByTestId('player-experience-tag').evaluateAll(tags => tags.slice(0, 2).map(tag => {
            const pill = tag.parentElement
            const name = pill.parentElement.querySelector('[data-testid="player-name-line"]')
            return { tag: tag.textContent, height: pill.getBoundingClientRect().height, line: parseFloat(getComputedStyle(name).lineHeight) }
        }))
        assert.deepEqual(sizes.map(item => item.tag), ['R', 'Yr 2'])
        for (const { tag, height, line } of sizes) {
            if (!(height > 0 && height <= line)) failures.push(`${theme} ${width}: ${tag} is ${height}px in a ${line}px name line`)
        }
        if (width !== 320) return
        await navigation(page, `${theme} roster`, failures)
        const covered = await list.evaluate(node => {
            node.scrollTop = node.scrollHeight
            const bar = document.querySelector('[data-testid="mobile-topbar"]')
            return node.scrollTop > 0 && bar && bar.getBoundingClientRect().top === 0
                && parseFloat(getComputedStyle(bar).paddingTop) >= 44
                && getComputedStyle(bar).backgroundColor.startsWith('rgb(')
                && [1, innerWidth / 2, innerWidth - 1].every(x => bar.contains(document.elementFromPoint(x, 22)))
        })
        if (!covered) failures.push(`${theme}: scrolled roster lacks an opaque status cover`)
    } finally {
        await client.send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
        await client.detach()
    }
}
