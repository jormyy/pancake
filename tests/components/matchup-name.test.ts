import { expect, it } from 'vitest'
import {
    duplicateSurnameKeys,
    estimateCompactNameWidth,
    fitCompactPlayerName,
    LOGO_CHARS,
    matchupName,
    playerSurnameKey,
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
    ['LeBron James', 'james'],
    ['Gary Trent Jr.', 'trent'],
    ['Robert Williams III', 'williams'],
    ['Shai Gilgeous-Alexander', 'gilgeousalexander'],
    ['Kristaps Porziņģis', 'porzingis'],
    ['Jonas Valančiūnas', 'valanciunas'],
    ['Jalen Williams 1', 'williams1'],
    ['Jalen Williams 2', 'williams2'],
])('extracts the surname key for %s as %s', (name, expected) => {
    expect(playerSurnameKey(name)).toBe(expected)
})

it('reports only surnames that appear more than once', () => {
    expect([...duplicateSurnameKeys(['LeBron James', 'Michael James', 'Stephen Curry', 'Gary Trent Jr.'])]).toEqual(['james'])
    expect([...duplicateSurnameKeys([])]).toEqual([])
    expect([...duplicateSurnameKeys(['Jalen Williams 1', 'Jalen Williams 2'])]).toEqual([])
})

it('drops a redundant initial before cutting a unique surname', () => {
    expect(fitCompactPlayerName('Victor Wembanyama', 69)).toBe('Wembanyama')
    expect(fitCompactPlayerName('Victor Wembanyama', 69, { keepInitial: true })).toBe('V. Wemban…')
})

it('keeps the initial when a surname collides', () => {
    expect(fitCompactPlayerName('Shai Gilgeous-Alexander', 67)).toBe('Gilgeous…')
    expect(fitCompactPlayerName('Shai Gilgeous-Alexander', 67, { keepInitial: true })).toBe('S. Gilgeous…')
    expect(fitCompactPlayerName('Nickeil Alexander-Walker', 67, { keepInitial: true })).toBe('N. Alexand…')
})

it.each([
    ['Shai Gilgeous-Alexander', 67, 'Gilgeous…'],
    ['Nickeil Alexander-Walker', 67, 'Alexander…'],
    ['Kentavious Caldwell-Pope', 67, 'Caldwell…'],
])('breaks %s at the hyphen before cutting the word', (name, width, expected) => {
    expect(fitCompactPlayerName(name, width)).toBe(expected)
})

it.each([
    [40, 'Pl…001'],
    [43.5, 'Pl…001'],
])('preserves a numeric suffix when cutting the surname at %spx', (width, expected) => {
    expect(fitCompactPlayerName('Numeric Player001', width)).toBe(expected)
})

it('preserves numbered surnames without hardcoding fixtures', () => {
    expect(fitCompactPlayerName('Jalen Williams 1', 40)).toBe('Willi…1')
    expect(fitCompactPlayerName('Jalen Williams 1', 40, { keepInitial: true })).toBe('J. Wi…1')
    expect(fitCompactPlayerName('Jalen Williams 2', 40, { keepInitial: true })).toBe('J. Wi…2')
})

it.each([40, 55, 67, 79.5, 87])('fits every returned name within %spx', width => {
    for (const name of ['Shai Gilgeous-Alexander', 'Giannis Antetokounmpo', 'Victor Wembanyama', 'Numeric Player001', 'Jalen Williams 1', 'Fred VanVleet', 'Nene']) {
        const fitted = fitCompactPlayerName(name, width)
        expect(estimateCompactNameWidth(fitted)).toBeLessThanOrEqual(width)
        expect(Array.from(fitted).length).toBeGreaterThan(0)
    }
})

it('keeps whole names that already fit and returns an empty string without room', () => {
    expect(fitCompactPlayerName('Fred VanVleet', 70)).toBe('F. VanVleet')
    expect(fitCompactPlayerName('Nene', 70)).toBe('Nene')
    expect(fitCompactPlayerName('Nene', 0)).toBe('')
    expect(fitCompactPlayerName('', 70)).toBe('')
})
