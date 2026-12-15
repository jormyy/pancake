import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, webkit } from 'playwright'
import { expect, it, vi } from 'vitest'
import { View } from 'react-native'
import { RookiePickRow } from '@/components/league/draft-room/RookiePickRow'
import { themeVariablesCss } from '@/constants/tokens'
import type { SnakePick } from '@/lib/rookieDraft'

vi.mock('react-native', async () => ({ ...await vi.importActual('react-native-web') }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))

// Names from a 12-team league's traded board, each wider on one line than a phone's team cell; the last is the 40-character maximum a team name may have.
const longest = 'The Extraordinarily Unstoppable Pancakes'
const open = { pickedAt: null, skippedAt: null, skipReason: null, timerExpiresAt: null, player: null }
const drafted = (displayName: string) => ({ ...open, pickedAt: '2027-06-27T19:04:00Z', player: { id: displayName, displayName, nbaTeam: 'DEN', position: 'C', nbaId: null, yearsExp: 0, careerGames: 0 } })
const picks: SnakePick[] = [
    { overallPick: 30, round: 3, pickInRound: 6, memberId: 'harbor', teamName: 'Harbor City Foxes', ...open },
    { overallPick: 32, round: 3, pickInRound: 8, memberId: 'harbor', teamName: 'Harbor City Foxes', originalMemberId: 'desert', originalTeamName: 'Desert Runners', ...open },
    { overallPick: 33, round: 3, pickInRound: 9, memberId: 'syrup', teamName: 'Southside Syrup', originalMemberId: 'pine', originalTeamName: 'Pine Ridge Rebounders',
        swap: { status: 'exercised', holderMemberId: 'syrup', holderTeamName: 'Southside Syrup', counterpartyMemberId: 'pine', counterpartyTeamName: 'Pine Ridge Rebounders', side: 'holder' },
        ...drafted('Terrence Goldfarb') },
    { overallPick: 35, round: 3, pickInRound: 11, memberId: 'bottle', teamName: 'Blue Bottle Ballers', ...drafted('Felix Ibanez') },
    { overallPick: 36, round: 3, pickInRound: 12, memberId: 'longest', teamName: longest, originalMemberId: 'harbor', originalTeamName: 'Harbor City Foxes', ...open },
]
const labels = [...new Set(picks.flatMap(pick => [pick.teamName, ...pick.originalTeamName ? [`via ${pick.originalTeamName}`] : []]))]

it.skipIf(!process.env.PANCAKE_LAYOUT_BROWSER)('shows whole team and via names on the rookie pick board at phone widths and enlarged text', async () => {
    const directory = process.env.PANCAKE_LAYOUT_OUTPUT ?? await mkdtemp(path.join(tmpdir(), 'pancake-pick-board-'))
    await mkdir(directory, { recursive: true })
    const Fixture = () => React.createElement(View, {}, ...picks.map(item => React.createElement(RookiePickRow, { key: item.overallPick, item, myMemberId: 'harbor', nextPick: picks[0] })))
    const { AppRegistry } = await vi.importActual<{ AppRegistry: { registerComponent: (name: string, component: () => React.ComponentType) => void; getApplication: (name: string) => { element: React.ReactElement; getStyleElement: () => React.ReactElement } } }>('react-native-web')
    AppRegistry.registerComponent('RookiePickBoard', () => Fixture)
    const application = AppRegistry.getApplication('RookiePickBoard')
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${themeVariablesCss()}</style>${renderToStaticMarkup(application.getStyleElement())}</head><body style="margin:0">${renderToStaticMarkup(application.element)}</body></html>`
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            // The draft room's card makes the board narrower than the screen, so the 360px row is narrower than a 390px phone's board.
            for (const width of [360, 375, 390]) for (const textScale of [1, 1.3]) {
                const page = await browser.newPage({ viewport: { width, height: 844 } })
                await page.setContent(html)
                if (textScale !== 1) await page.evaluate(scale => {
                    const sizes = Array.from(document.querySelectorAll<HTMLElement>('body *')).map(element => ({ element, font: parseFloat(getComputedStyle(element).fontSize), line: parseFloat(getComputedStyle(element).lineHeight) }))
                    for (const { element, font, line } of sizes) {
                        element.style.fontSize = `${font * scale}px`
                        if (Number.isFinite(line)) element.style.lineHeight = `${line * scale}px`
                    }
                }, textScale)
                await page.screenshot({ path: `${directory}/pick-board-${engine.name()}-${width}-scale-${textScale}.png`, fullPage: true })
                for (const label of labels) {
                    const matches = page.getByText(label, { exact: true })
                    const shown = await matches.evaluateAll(nodes => nodes.map(node => {
                        const text = node.getBoundingClientRect()
                        const cell = node.parentElement!.getBoundingClientRect()
                        const player = node.parentElement!.nextElementSibling!.getBoundingClientRect()
                        return { cut: node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight, insideCell: text.left >= cell.left && text.right <= cell.right, clearOfPlayer: cell.right <= player.left }
                    }))
                    expect.soft(shown.length, `${label} at ${width}px ×${textScale} in ${engine.name()}`).toBeGreaterThan(0)
                    for (const box of shown) expect.soft(box, `${label} at ${width}px ×${textScale} in ${engine.name()}`).toEqual({ cut: false, insideCell: true, clearOfPlayer: true })
                }
                expect.soft(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), `sideways scroll at ${width}px ×${textScale} in ${engine.name()}`).toBe(false)
                await page.close()
            }
        } finally { await browser.close() }
    }
}, 90000)
