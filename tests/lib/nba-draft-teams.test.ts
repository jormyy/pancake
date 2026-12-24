import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { nbaDraftTeam } from '@/lib/nba-draft-teams'
import draftTeamsByYear from '@/lib/nba-draft-teams.json'
import {
    VALID_DRAFT_TEAM_CODES,
    normalizeDraftTeamAbbreviation,
    validateDraftTeamsMap,
} from '@/scripts/generate-nba-draft-teams.mjs'

describe('nbaDraftTeam static lookup', () => {
    it('passes structural validation across every generated draft year', () => {
        expect(() => validateDraftTeamsMap(draftTeamsByYear)).not.toThrow()
    })

    it('covers every drafted player in the real NBA player-index fixture', () => {
        const fixture = JSON.parse(readFileSync(path.resolve('tests/fixtures/identity/player-index.json'), 'utf8'))
        const rs = fixture.resultSets[0]
        const yearIdx = rs.headers.indexOf('DRAFT_YEAR')
        const pickIdx = rs.headers.indexOf('DRAFT_NUMBER')
        let draftedCount = 0
        for (const row of rs.rowSet) {
            const year = row[yearIdx]
            const pick = row[pickIdx]
            if (year == null || pick == null) continue
            draftedCount += 1
            const team = nbaDraftTeam(Number(year), Number(pick))
            expect(team, `${year} #${pick}`).not.toBeNull()
            expect(VALID_DRAFT_TEAM_CODES.has(team!)).toBe(true)
        }
        expect(draftedCount).toBe(413)
    })

    it('returns the official drafting team for regular picks, draft-night trades, historical franchises, and forfeited-pick tails', () => {
        // Kyle's example (Cam Thomas, current team UTA, drafted by BKN)
        expect(nbaDraftTeam(2021, 27)).toBe('BKN')

        // Draft-night trades use the officially selecting franchise
        expect(nbaDraftTeam(2018, 3)).toBe('ATL')
        expect(nbaDraftTeam(2018, 5)).toBe('DAL')
        expect(nbaDraftTeam(2018, 10)).toBe('PHI')
        expect(nbaDraftTeam(2018, 11)).toBe('CHA')
        expect(nbaDraftTeam(2021, 16)).toBe('OKC')

        // Relocated and renamed franchises keep their draft-night abbreviation
        expect(nbaDraftTeam(2005, 4)).toBe('NOH')
        expect(nbaDraftTeam(2006, 12)).toBe('NOK')
        expect(nbaDraftTeam(2007, 2)).toBe('SEA')
        expect(nbaDraftTeam(2008, 4)).toBe('SEA')
        expect(nbaDraftTeam(2008, 10)).toBe('NJN')
        expect(nbaDraftTeam(2009, 7)).toBe('GSW')
        expect(nbaDraftTeam(2012, 1)).toBe('NOH')
        expect(nbaDraftTeam(2012, 57)).toBe('BKN')
        expect(nbaDraftTeam(2013, 6)).toBe('NOP')

        // Forfeited-pick years stop at the real pick count
        expect(nbaDraftTeam(2003, 58)).toBe('DET')
        expect(nbaDraftTeam(2003, 59)).toBeNull()
        expect(nbaDraftTeam(2004, 59)).toBe('IND')
        expect(nbaDraftTeam(2004, 60)).toBeNull()
        expect(nbaDraftTeam(2022, 55)).toBe('GSW')
        expect(nbaDraftTeam(2022, 57)).toBe('POR')
        expect(nbaDraftTeam(2022, 58)).not.toBeNull()
        expect(nbaDraftTeam(2022, 59)).toBeNull()
        expect(nbaDraftTeam(2023, 57)).toBe('WAS')
        expect(nbaDraftTeam(2023, 58)).not.toBeNull()
        expect(nbaDraftTeam(2023, 59)).toBeNull()
        expect(nbaDraftTeam(2024, 58)).toBe('DAL')
        expect(nbaDraftTeam(2024, 59)).toBeNull()
        expect(nbaDraftTeam(2025, 59)).toBe('HOU')
        expect(nbaDraftTeam(2025, 60)).toBeNull()
        expect(nbaDraftTeam(2026, 21)).toBe('DET')
        expect(nbaDraftTeam(2026, 58)).toBe('NOP')
    })

    it('returns null for unknown years, out-of-range picks, or missing inputs', () => {
        expect(nbaDraftTeam(null, 27)).toBeNull()
        expect(nbaDraftTeam(2021, null)).toBeNull()
        expect(nbaDraftTeam(2021, 0)).toBeNull()
        expect(nbaDraftTeam(2021, -1)).toBeNull()
        expect(nbaDraftTeam(2021, 1.5)).toBeNull()
        expect(nbaDraftTeam(2027, 1)).toBeNull()
        expect(nbaDraftTeam(2002, 1)).toBeNull()
    })

    it('normalizes ESPN abbreviations to Pancake and draft-era codes', () => {
        expect(normalizeDraftTeamAbbreviation(2009, 'GS')).toBe('GSW')
        expect(normalizeDraftTeamAbbreviation(2023, 'SA')).toBe('SAS')
        expect(normalizeDraftTeamAbbreviation(2021, 'NY')).toBe('NYK')
        expect(normalizeDraftTeamAbbreviation(2021, 'UTAH')).toBe('UTA')
        expect(normalizeDraftTeamAbbreviation(2023, 'WSH')).toBe('WAS')
        expect(normalizeDraftTeamAbbreviation(2008, 'NJ')).toBe('NJN')
        expect(normalizeDraftTeamAbbreviation(2012, 'NJ')).toBe('BKN')
        expect(normalizeDraftTeamAbbreviation(2005, 'NO')).toBe('NOH')
        expect(normalizeDraftTeamAbbreviation(2006, 'NO')).toBe('NOK')
        expect(normalizeDraftTeamAbbreviation(2007, 'NO')).toBe('NOH')
        expect(normalizeDraftTeamAbbreviation(2012, 'NO')).toBe('NOH')
        expect(normalizeDraftTeamAbbreviation(2013, 'NO')).toBe('NOP')
        expect(() => normalizeDraftTeamAbbreviation(2021, 'INVALID')).toThrow()
    })
})
