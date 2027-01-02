import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const icons = createRequire(import.meta.url)('../../../../assets/fonts/MaterialIcons.glyphs.json')
const west = 'WEST HARBOR WOLVES & NORTHWOOD WARRIORS'
const east = 'Eastside Falcons'

export default async function tradeRoute({ page, width, theme, target, failures }) {
    await page.getByTestId('player-name-line').waitFor()
    await page.evaluate(() => document.fonts.ready)
    for (const size of width === 320 ? [320, 375, 390] : [width]) {
        await page.setViewportSize({ width: size, height: 844 })
        for (const [title, asset] of [
            ['Jordan Smith', 'Jordan Smith'],
            ['2028 Round 1', '2028 Round 1 pick'],
        ]) {
            const label = `${theme} ${size} ${asset}`
            const button = (name) => page.getByRole('button', { name, exact: true })
            const route = (team) => button(`Choose who receives ${asset}. Now to ${team}`)
            const chip = route(west)
            // Scrolling the button into view can pan the clipped card and hide a missing chevron.
            const name = await page.getByText(title, { exact: true }).boundingBox()
            const remove = await page.getByRole('button', { name: `Remove ${asset}` }).boundingBox()
            const box = await chip.boundingBox()
            const icon = await chip
                .getByText(String.fromCodePoint(icons['expand-more']))
                .boundingBox()
            const right = remove.x + remove.width
            if (box.x !== name.x || box.x + box.width > right) {
                failures.push(
                    `${label}: expected route within ${name.x}–${right}, got ${box.x}–${box.x + box.width}`,
                )
            }
            if (
                !icon ||
                icon.x < box.x ||
                icon.x + icon.width > Math.min(right, box.x + box.width) ||
                icon.y < box.y ||
                icon.y + icon.height > box.y + box.height
            ) {
                failures.push(`${label}: chevron outside the usable route button`)
            }
            const problem = await target(chip, false)
            if (problem) failures.push(`${label}: ${problem}`)
            for (const [current, next] of [
                [west, east],
                [east, west],
            ]) {
                await route(current).tap()
                const option = (team) => button(`Route ${asset} to ${team}`)
                assert.equal(await option(current).getAttribute('aria-selected'), 'true', label)
                const fullName = option(west).getByText(west, { exact: true })
                if (
                    await fullName.evaluate(
                        (node) =>
                            node.scrollWidth > node.clientWidth ||
                            node.scrollHeight > node.clientHeight,
                    )
                ) {
                    failures.push(`${label}: picker clips ${west} with ${current} selected`)
                }
                await option(next).tap()
                await page.getByRole('dialog').waitFor({ state: 'hidden' })
                await route(next).getByText(`to ${next}`, { exact: true }).waitFor()
            }
        }
    }
}
