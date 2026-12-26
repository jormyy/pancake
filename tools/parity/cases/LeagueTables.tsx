import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { storedDraftYear } from '@/lib/picks'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/league/LeagueStandings') & typeof import('@/components/league/LeaguePicksBank')
    & typeof import('@/components/league/LeagueSchedule') & typeof import('@/components/league/LeagueHistory')
    & typeof import('@/components/league/LeaguePlayoffs') & typeof import('@/components/league/LeagueMoreCard')
    & typeof import('@/components/league/LeagueTabSkeleton') & typeof import('@/components/league/SettingsPanel')
    & typeof import('@/components/league/LeagueTradeHistory')

const files = ['LeagueStandings', 'LeaguePicksBank', 'LeagueSchedule', 'LeagueHistory', 'LeaguePlayoffs', 'LeagueMoreCard', 'LeagueTabSkeleton', 'SettingsPanel', 'LeagueTradeHistory'] as const
const noop = () => {}
const phone = { width: 390, height: 900 }
const wide = { width: 1024, height: 900 }
const team = (index: number, wins: number, ties = 0) => ({ memberId: `m${index}`, teamName: index === 2 ? 'Every kingdom needs its Castle and moat!' : `E2E Team ${index}`,
    wins, losses: 12 - wins, ties, pointsFor: 1500 + wins * 21.4, pointsAgainst: 1600 - wins * 9.7, maxPointsFor: 1800 + wins * 3 })
const standings = Array.from({ length: 8 }, (_, index) => team(index + 1, 11 - index, index === 3 ? 1 : 0))
const pick = (year: number, round: number, team: number, owner = team, slots: object = {}) => ({
    id: `${year}-${round}-${team}`, seasonYear: storedDraftYear(year), round, isUsed: false,
    originalOwnerMemberId: `m${team}`, originalTeamName: `E2E Team ${team}`, currentOwnerMemberId: `m${owner}`, currentTeamName: `E2E Team ${owner}`, ...slots,
})
const picks = [pick(2027, 1, 1, 1, { projectedSlot: 3 }), pick(2027, 1, 2, 1, { projectedSlot: 1 }), pick(2027, 2, 1), pick(2028, 1, 3), pick(2028, 1, 1, 4)]
const schedule = [
    { weekNumber: 1, opponentTeamName: null, isCurrent: false, status: 'skipped', myPoints: null, opponentPoints: null },
    { weekNumber: 2, matchupId: 'a', opponentTeamName: 'Cedar Owls', isCurrent: false, status: 'win', myPoints: 1234.4, opponentPoints: 1170.2 },
    { weekNumber: 3, matchupId: 'b', opponentTeamName: 'Dickenballs Dynasty Squad XXIV', isCurrent: true, status: 'live', myPoints: 512, opponentPoints: 498 },
    { weekNumber: 4, opponentTeamName: null, isCurrent: false, status: 'upcoming', myPoints: null, opponentPoints: null },
    { weekNumber: 5, opponentTeamName: null, isCurrent: false, status: 'playoffs', myPoints: null, opponentPoints: null },
] as never
const seasons = [2025, 2026].map(year => ({
    id: String(year), year, champion: { memberId: 'm1', teamName: `Champion ${year}` }, stats: { teams: 2, games: 20, pointsFor: 4567.8 },
    standings: [
        { memberId: 'm1', teamName: `Champion ${year}`, finalRank: 1, regularSeasonRank: 2, wins: 8, losses: 1, ties: 1, pointsFor: 2345.6, pointsAgainst: 2222.2, playoffResult: 'Champion' },
        { memberId: 'm2', teamName: 'Runner-up team with a long name', finalRank: 2, regularSeasonRank: 1, wins: 9, losses: 1, ties: 0, pointsFor: 2222.2, pointsAgainst: 2345.6, playoffResult: 'Runner-up' },
    ],
}))
const trades = [{ id: 't', seasonId: '2026', completedAt: '2026-01-02T12:00:00Z', participants: [
    { memberId: 'm1', teamName: 'Champion team', received: [{ kind: 'player', label: 'Player One' }] },
    { memberId: 'm2', teamName: 'Runner-up team', received: [{ kind: 'pick', label: '2027 Round 1 (orig. Runner-up team)', seasonYear: 2027, round: 1, originalTeamName: 'Runner-up team', projectedSlot: 4 }] },
] }] as never
const tradeCounts = [{ memberId: 'm1', teamName: 'Champion team', count: 2, seasonCounts: { '2026': 1 } }, { memberId: 'm2', teamName: 'Runner-up team', count: 1, seasonCounts: { '2026': 1 } }]
const tradeSeasons = [{ id: '2026', year: 2026, isCurrent: true, count: 1, withoutManagers: 1 }]
const waivers = [1, 2, 3].map(index => ({ memberId: `m${index}`, teamName: `E2E Team ${index}`, displayName: `Manager ${index}`, priority: index }))
const routed = (node: ReactNode) => <MemoryRouter>{node}</MemoryRouter>

const suite: ParitySuite<Module> = {
    before: async () => Object.assign({}, ...await Promise.all(files.map(file => loadBefore(`components/league/${file}`)))) as Module,
    after: async () => Object.assign({}, ...await Promise.all([
        import('@/components/league/LeagueStandings'), import('@/components/league/LeaguePicksBank'), import('@/components/league/LeagueSchedule'),
        import('@/components/league/LeagueHistory'), import('@/components/league/LeaguePlayoffs'), import('@/components/league/LeagueMoreCard'),
        import('@/components/league/LeagueTabSkeleton'), import('@/components/league/SettingsPanel'), import('@/components/league/LeagueTradeHistory'),
    ])) as Module,
    cases: [
        { name: 'standings', portal: phone, render: ({ StandingsTable }) => <StandingsTable standings={standings} myMemberId="m3" onSelectTeam={noop} /> },
        { name: 'standings-wide', portal: wide, render: ({ StandingsTable }) => <StandingsTable standings={standings} myMemberId="m1" playoffEntrants={4} onSelectTeam={noop} /> },
        { name: 'standings-empty', portal: phone, render: ({ StandingsTable }) => <StandingsTable standings={[]} onSelectTeam={noop} /> },
        { name: 'picks-mine', portal: phone, render: ({ PicksBankList }) => <PicksBankList picks={picks as never} myMemberId="m1" /> },
        { name: 'picks-wide', portal: wide, render: ({ PicksBankList }) => <PicksBankList picks={picks as never} myMemberId="m9" /> },
        { name: 'picks-empty', portal: phone, render: ({ PicksBankList }) => <PicksBankList picks={[]} myMemberId="m1" /> },
        { name: 'schedule', portal: phone, render: ({ LeagueSchedule }) => <LeagueSchedule rows={schedule} onOpenMatchup={noop} /> },
        { name: 'history', portal: phone, render: ({ LeagueHistory }) => <LeagueHistory seasons={seasons} trades={trades} tradeCounts={tradeCounts} tradeSeasons={tradeSeasons} {...{ onRefresh: noop }} /> },
        { name: 'history-empty', portal: phone, render: ({ LeagueHistory }) => <LeagueHistory seasons={[]} {...{ onRefresh: noop }} /> },
        { name: 'trade-history', width: 390, render: ({ LeagueTradeHistory }) => <LeagueTradeHistory trades={trades} tradeCounts={tradeCounts} tradeSeasons={tradeSeasons} /> },
        { name: 'trade-history-all', width: 390, render: ({ LeagueTradeHistory }) => <LeagueTradeHistory trades={trades} tradeCounts={tradeCounts} /> },
        { name: 'playoffs-projected', portal: phone, render: ({ LeaguePlayoffs }) => routed(<LeaguePlayoffs standings={standings} playoffEntrants={6} />) },
        { name: 'more-card', render: ({ LeagueMoreCard }) => <LeagueMoreCard onSelect={noop} activeTab="picks" /> },
        { name: 'skeleton', render: ({ LeagueTabSkeleton }) => <LeagueTabSkeleton label="Standings" /> },
        { name: 'settings', portal: phone, render: ({ SettingsPanel }) => <SettingsPanel inviteCode="ABC123" isCommissioner waiverOrder={waivers} myMemberId="m2"
            onShareInviteCode={noop} onOpenBracket={noop} onOpenCommissionerSettings={noop} /> },
    ],
}

export default suite
