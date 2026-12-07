import { expect, it, vi } from 'vitest'
import {
    fitCompactPlayerName,
    LOGO_CHARS,
    matchupName,
    measureCompactNameWidth,
} from '@/components/player/matchup-name'

it.each([
    ['Austin Reaves', 'A. Reaves'], ['Fred VanVleet', 'F. VanVleet'], ['Derrick White', 'D. White'],
    ['Gary Trent Jr.', 'G. Trent'], ['Robert Williams III', 'R. Williams'], ['  LeBron   James  ', 'L. James'],
    ['Nene', 'Nene'], ['', ''], ['Moussa Diabaté', 'M. Diabaté'], ['Karl-Anthony Towns', 'K. Towns'],
])('formats %s as %s without truncation', (name, expected) => {
    expect(matchupName(name)).toBe(expected)
})

it.each([
    ['Shai Gilgeous-Alexander', 'S. Gilgeous…'], ['Giannis Antetokounmpo', 'G. Antetokoun…'],
    ['Nickeil Alexander-Walker', 'N. Alexander…'], ['Kentavious Caldwell-Pope', 'K. Caldwell…'],
])('keeps the initial and ends %s with an ellipsis past 14 characters: %s', (name, expected) => {
    expect(matchupName(name)).toBe(expected)
    expect(Array.from(matchupName(name)).length).toBeLessThanOrEqual(14)
})

it.each([['Victor Wembanyama', 'V. Wembanyama'], ['Kristaps Porziņģis', 'K. Porziņģis'], ['Jonas Valančiūnas', 'J. Valančiūnas']])('fits %s whole within 14 characters', (name, expected) => {
    expect(matchupName(name)).toBe(expected)
})

it.each([
    ['Victor Wembanyama', 'V. Wembanya…'], ['Jonas Valančiūnas', 'J. Valančiū…'], ['Shai Gilgeous-Alexander', 'S. Gilgeous…'],
    ['Fred VanVleet', 'F. VanVleet'], ['Austin Reaves', 'A. Reaves'],
])('reserves room for the team logo: %s → %s', (name, expected) => {
    expect(matchupName(name, LOGO_CHARS)).toBe(expected)
    expect(Array.from(matchupName(name, LOGO_CHARS)).length).toBeLessThanOrEqual(14 - LOGO_CHARS)
})

it.each([
    ['Austin Reaves', 'A. Reaves'], ['Victor Wembanyama', 'V. Wembanyama'], ['Nene', 'Nene'],
    ['Gary Trent Jr.', 'G. Trent'], ['Robert Williams III', 'R. Williams'],
])('keeps the first initial on %s at a wide width', (name, expected) => {
    expect(fitCompactPlayerName(name, 200)).toBe(expected)
})

it.each([
    ['Shai Gilgeous-Alexander', 'S. Gilgeous…'],
    ['Nickeil Alexander-Walker', 'N. Alexande…'],
])('breaks %s at the hyphen while keeping the initial', (name, expected) => {
    expect(fitCompactPlayerName(name, 80)).toBe(expected)
})

it.each([
    ['Evan Player004', 70, 'E. Play…004'],
    ['Jalen Williams 1', 40, 'J. W…1'],
    ['Jalen Williams 2', 40, 'J. W…2'],
    ['Numeric Player001', 55, 'N. P…001'],
])('preserves the numeric tail on %s at %spx as %s', (name, width, expected) => {
    expect(fitCompactPlayerName(name, width)).toBe(expected)
})

it('never shortens names that already fit exact browser measurements', () => {
    const measured: Record<string, number> = {
        'E. Player001': 64.03,
        'E. Player022': 64.93,
        'T. Haliburton': 66.71,
        'K. Porzingis': 61.484,
        'P. Banchero': 60.637,
        'S. Gilgeous…': 67.77,
    }
    const measure = (text: string) => measured[text] ?? 999
    expect(fitCompactPlayerName('Evan Player001', 69, measure)).toBe('E. Player001')
    expect(fitCompactPlayerName('Evan Player022', 69, measure)).toBe('E. Player022')
    expect(fitCompactPlayerName('Tyler Haliburton', 69, measure)).toBe('T. Haliburton')
    expect(fitCompactPlayerName('Kristaps Porzingis', 61.5, measure)).toBe('K. Porzingis')
    expect(fitCompactPlayerName('Paolo Banchero', 61.5, measure)).toBe('P. Banchero')
    expect(fitCompactPlayerName('Shai Gilgeous-Alexander', 69, measure)).toBe('S. Gilgeous…')
})

it('fits names at the exact measured width', () => {
    const measure = (text: string) => Array.from(text).length
    expect(fitCompactPlayerName('Evan Player001', 12, measure)).toBe('E. Player001')
    expect(fitCompactPlayerName('Evan Player001', 11.99, measure)).toBe('E. Play…001')
})

it('uses exact text measurement from a cached canvas context on web', () => {
    const measureText = vi.fn((text: string) => ({ width: text.length * 2 }))
    const context = { font: '', measureText }
    const getContext = vi.fn(() => context)
    vi.stubGlobal('document', { createElement: vi.fn(() => ({ getContext })) })
    expect(measureCompactNameWidth('Nene')).toBe(8)
    expect(measureCompactNameWidth('LeBron James')).toBe(24)
    expect(getContext).toHaveBeenCalledTimes(1)
    expect(context.font).toBe('700 10px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif')
    vi.unstubAllGlobals()
})

it('accounts for the WebKit ellipsis delta on canvas without changing exact names', async () => {
    const measureText = vi.fn((text: string) => ({ width: text.length * 2 }))
    vi.stubGlobal('document', { createElement: vi.fn(() => ({ getContext: () => ({ font: '', measureText }) })) })
    vi.resetModules()
    const { fitCompactPlayerName, measureCompactNameWidth } = await import('@/lib/compact-player-name')
    expect(measureCompactNameWidth('E. Player027')).toBe(24)
    expect(measureCompactNameWidth('E. Pla…027')).toBe(20.5)
    expect(fitCompactPlayerName('Evan Player027', 20.4)).toBe('E. Pl…027')
    vi.unstubAllGlobals()
})

it('falls back to a simple character width outside the DOM', () => {
    expect(measureCompactNameWidth('Nene')).toBe(24.8)
    expect(measureCompactNameWidth('E. Player001')).toBe(74.4)
})

it.each([40, 55, 57.5, 65, 67, 73.5, 81])('fits every returned name within %spx', width => {
    for (const name of ['Shai Gilgeous-Alexander', 'Giannis Antetokounmpo', 'Victor Wembanyama', 'Numeric Player001', 'Jalen Williams 1', 'Fred VanVleet', 'Nene']) {
        const fitted = fitCompactPlayerName(name, width)
        expect(measureCompactNameWidth(fitted)).toBeLessThanOrEqual(width)
        expect(Array.from(fitted).length).toBeGreaterThan(0)
        if (name.includes(' ')) expect(fitted.startsWith(name[0])).toBe(true)
    }
})

it('keeps whole names that already fit and returns an empty string without room', () => {
    expect(fitCompactPlayerName('Fred VanVleet', 70)).toBe('F. VanVleet')
    expect(fitCompactPlayerName('Nene', 70)).toBe('Nene')
    expect(fitCompactPlayerName('Nene', 0)).toBe('')
    expect(fitCompactPlayerName('', 70)).toBe('')
})
