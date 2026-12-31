import assert from 'node:assert/strict'

const categories = [
    ['Free throws made', '+1 each', '4', '+4', '+7', '7'],
    ['Free throws tried', '-0.5 each', '6', '-3', '-5', '10'],
    ['Double-double', '+3 each', '1', '+3', '+3', '1'],
    ['Triple-double', '+5 each', '0', '0', '+5', '1'],
]

export default async function scoreLabels({ page, width, theme, failures }) {
    if (width === 320) await page.setViewportSize({ width, height: 568 })
    const table = page.getByRole('table', { name: 'Points by stat' })
    await table.waitFor()
    const headers = table.getByRole('columnheader')
    assert.deepEqual(await headers.allTextContents(), ['Stat', 'FP', 'Category', 'FP', 'Stat'])
    const columns = await headers.evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().x),
    )
    for (const [label, weight, countA, pointsA, pointsB, countB] of categories) {
        const row = table.getByRole('row').filter({ has: page.getByText(label, { exact: true }) })
        await row.scrollIntoViewIfNeeded()
        assert.deepEqual(await row.locator('span').allTextContents(), [
            countA,
            pointsA,
            label,
            weight,
            pointsB,
            countB,
        ])
        const issues = await row.evaluate((node, left) => {
            const cells = [...node.children]
            const category = cells[2].getBoundingClientRect()
            const problems = []
            for (const i of [0, 1, 3, 4]) {
                const rect = cells[i].getBoundingClientRect()
                if (
                    Math.abs(rect.x - left[i]) > 1 ||
                    rect.width !== 44 ||
                    rect.left < 0 ||
                    rect.right > innerWidth
                ) {
                    problems.push(`column ${i} out of alignment`)
                }
            }
            for (const text of cells[2].children) {
                const rect = text.getBoundingClientRect()
                if (
                    !text.contains(
                        document.elementFromPoint(
                            rect.x + rect.width / 2,
                            rect.y + rect.height / 2,
                        ),
                    ) ||
                    text.scrollWidth > text.clientWidth + 1 ||
                    text.scrollHeight > text.clientHeight + 1 ||
                    rect.left < category.left ||
                    rect.right > category.right ||
                    rect.top < category.top ||
                    rect.bottom > category.bottom
                ) {
                    problems.push(
                        `${text.textContent} clipped (${text.scrollWidth} in ${text.clientWidth}px)`,
                    )
                }
            }
            return problems
        }, columns)
        for (const issue of issues) failures.push(`${theme} ${width} ${label}: ${issue}`)
    }
}
