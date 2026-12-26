import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/MatchupRow') & typeof import('@/components/ScoreCard') & typeof import('@/components/MatchupLineupView')
    & typeof import('@/components/OtherMatchups') & typeof import('@/components/DaySelector') & typeof import('@/components/LineupPinControl')
    & typeof import('@/components/ui/LineupControls') & typeof import('@/components/ScoreBreakdownSheet')

const files = ['components/MatchupRow', 'components/ScoreCard', 'components/MatchupLineupView', 'components/OtherMatchups', 'components/DaySelector',
    'components/LineupPinControl', 'components/ui/LineupControls', 'components/ScoreBreakdownSheet'] as const
const noop = () => {}
const player = (id: string, name: string, team: string | null, injuryStatus: string | null = null) => ({
    rosterPlayerId: `r-${id}`, playerId: id, displayName: name, position: 'PG', eligiblePositions: ['PG', 'SG', 'G'], nbaTeam: team, injuryStatus, nbaId: null })
const stats = (points: number, didNotPlay = false) => ({ points, rebounds: 7, assists: 5, steals: 1, blocks: 0, turnovers: 2, threeMade: 3, fgMade: 9,
    fgAttempted: 17, ftMade: 4, ftAttempted: 5, fouls: 2, doubleDouble: false, tripleDouble: false, minutesPlayed: 31, didNotPlay })
const scoring = { points: 1, rebounds: 1.2, assists: 1.5, steals: 3, blocks: 3, turnovers: -1, threeMade: 0.5 }
const mine = player('a', 'Shai Gilgeous-Alexander', 'OKC', 'DTD')
const theirs = player('b', 'Jaren Jackson Jr.', 'MEM', 'Out')
const bench = player('c', 'Kristaps Porzingis', 'BOS')
const games = new Map([
    ['OKC', { opponent: 'DEN', isHome: true, status: 'InProgress', statusText: 'Q3 5:23' }],
    ['MEM', { opponent: 'LAL', isHome: false, status: 'Final', statusText: 'Final' }],
    ['BOS', { opponent: 'NYK', isHome: false, status: 'Scheduled', gameTime: '2026-12-26T00:30:00Z' }],
    ['DEN', { opponent: 'OKC', isHome: false, status: 'InProgress', statusText: 'Q3 5:23' }],
]) as never
const row = (overrides: Record<string, unknown> = {}) => ({
    myPlayer: mine, oppPlayer: theirs, slotType: 'PG', slotIndex: 0, playingTeams: new Set(['OKC', 'MEM', 'BOS']),
    liveStats: new Map([['a', stats(24)], ['b', stats(31)]]), liveTeams: new Set(['OKC']), scoringSettings: scoring, teamMatchups: games,
    timezone: 'America/Los_Angeles', onOpenPlayer: noop, onOpenDetails: noop, ...overrides }) as never
const columns = [
    { key: 'pts', label: 'PTS', value: (line: { points: number }) => String(line.points) },
    { key: 'reb', label: 'REB', value: (line: { rebounds: number }) => String(line.rebounds) },
    { key: 'fg', label: 'FG', wide: true, value: (line: { fgMade: number; fgAttempted: number }) => `${line.fgMade}/${line.fgAttempted}` },
] as never
const matchup = (overrides: object = {}) => ({ id: 'm', weekNumber: 9, myPoints: 1034.5, opponentPoints: 987.25, myTeamName: 'E2E Team 1 with a long name',
    opponentTeamName: 'Cedar Owls', myUsername: 'a', opponentUsername: 'b', myWins: 6, myLosses: 2, opponentWins: 4, opponentLosses: 4,
    isFinalized: false, iWon: null, myMemberId: 'a', opponentMemberId: 'b', seasonId: 's', seasonYear: 2027, ...overrides }) as never
const day = (offset: number, hasGames = true) => {
    const date = new Date(Date.now() + offset * 86_400_000)
    const iso = date.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
    return { date: iso, dayLabel: date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Los_Angeles' }).toUpperCase(),
        dateNum: Number(iso.slice(-2)), hasGames, isToday: offset === 0, playingTeams: [] }
}
const days = [day(-2), day(-1, false), day(0), day(1), day(2, false), day(3), day(4)]
const lineup = (players: ReturnType<typeof player>[]) => ({
    starters: [{ slotType: 'PG', player: players[0] }, { slotType: 'C', player: null }, { slotType: 'UTIL', player: players[1] ?? null }],
    bench: [bench], ir: [], taxi: [players[0]], benchSlots: 2,
}) as never
const leagueWeek = [
    { id: 'own', homeMemberId: 'a', awayMemberId: 'b', homeTeamName: 'E2E Team 1', awayTeamName: 'Cedar Owls', homePoints: 1034.5, awayPoints: 987.25, isMine: true, isFinalized: false },
    { id: 'other', homeMemberId: 'c', awayMemberId: 'd', homeTeamName: 'A team name long enough to clip', awayTeamName: 'Foxes', homePoints: 820, awayPoints: 911.5, isMine: false, isFinalized: false },
] as never

const suite: ParitySuite<Module> = {
    before: async () => Object.assign({}, ...await Promise.all(files.map(file => loadBefore(file)))) as Module,
    after: async () => Object.assign({}, ...await Promise.all([
        import('@/components/MatchupRow'), import('@/components/ScoreCard'), import('@/components/MatchupLineupView'), import('@/components/OtherMatchups'),
        import('@/components/DaySelector'), import('@/components/LineupPinControl'), import('@/components/ui/LineupControls'), import('@/components/ScoreBreakdownSheet'),
    ])) as Module,
    cases: [
        { name: 'rows-compact', width: 390, render: ({ MatchupRow }) => <div>
            <MatchupRow {...row({ compact: true, compactTextWidth: 81 })} />
            <MatchupRow {...row({ compact: true, compactTextWidth: 81, slotType: 'BE', myPlayer: bench, oppPlayer: null, slotIndex: 1 })} />
            <MatchupRow {...row({ compact: true, compactTextWidth: 81, slotType: 'IR', myPlayer: null, oppPlayer: theirs, isExtraOppRow: true })} />
            <MatchupRow {...row({ compact: true, compactTextWidth: 81, slotType: 'UTIL', liveTeams: new Set(['OKC', 'MEM']), projections: new Map([['c', 18.4]]), myPlayer: bench })} />
        </div> },
        { name: 'rows-dense', width: 390, render: ({ MatchupRow }) => <div>
            <MatchupRow {...row({ compact: true, dense: true, compactTextWidth: 81 })} />
            <MatchupRow {...row({ dense: true, slotType: 'TX' })} />
        </div> },
        { name: 'rows-desktop', width: 440, render: ({ MatchupRow }) => <div>
            <MatchupRow {...row()} />
            <MatchupRow {...row({ slotType: 'C', myPlayer: null })} />
            <MatchupRow {...row({ slotType: 'BE', myPlayer: bench, oppPlayer: player('d', 'No Team Player', null), liveStats: new Map() })} />
            <MatchupRow {...row({ teamMatchups: new Map([['OKC', { opponent: 'DEN', isHome: true, status: 'InProgress', clockUnavailable: true, lastKnownPeriod: 'Q2' }]]) })} />
        </div> },
        { name: 'rows-stats', width: 1040, render: ({ MatchupRow, MatchupColumnHeader }) => <div style={{ width: 1040 }}>
            <MatchupColumnHeader columns={columns} />
            <MatchupRow {...row({ statColumns: columns })} />
            <MatchupRow {...row({ statColumns: columns, liveStats: new Map([['a', stats(0, true)]]) })} />
        </div> },
        { name: 'score-cards', width: 420, render: ({ ScoreCard }) => <div>
            <ScoreCard matchup={matchup()} onPreviousMatchup={noop} onNextMatchup={noop} />
            <ScoreCard matchup={matchup({ isFinalized: true, iWon: true, roundStartWeek: 20, roundEndWeek: 21 })} compact />
            <ScoreCard matchup={matchup({ isFinalized: true, iWon: false, myPoints: 900 })} />
            <ScoreCard matchup={matchup({ isFinalized: true, iWon: null, myPoints: null, opponentPoints: null })} compact onNextMatchup={noop} />
        </div> },
        { name: 'lineup-view', width: 390, render: ({ MatchupLineupView, DaySelector }) => <MatchupLineupView myLineup={lineup([mine, bench])} oppLineup={lineup([theirs])}
            playingTeams={new Set(['OKC', 'MEM', 'BOS'])} liveStats={new Map([['a', stats(24)]])} liveTeams={new Set(['OKC'])} scoringSettings={scoring} teamMatchups={games}
            timezone="America/Los_Angeles" statColumns={null} onOpenDetails={noop} onOpenPlayer={noop} capacity={{ bench: 2, ir: 1, taxi: 1 }} compact dense={false}
            daySelector={<DaySelector days={days} selectedDate={days[2].date} onSelect={noop} compact timezone="America/Los_Angeles" />}
            footer={<span>Footer</span>} /> },
        { name: 'lineup-view-empty', width: 760, render: ({ MatchupLineupView }) => <MatchupLineupView myLineup={{ starters: [{ slotType: 'PG', player: null }], bench: [], ir: [], taxi: [], benchSlots: 0 } as never}
            oppLineup={{ starters: [{ slotType: 'PG', player: null }], bench: [], ir: [], taxi: [], benchSlots: 0 } as never} playingTeams={new Set()} liveStats={new Map()} liveTeams={new Set()}
            scoringSettings={scoring} teamMatchups={new Map()} statColumns={columns} onOpenDetails={noop} onOpenPlayer={noop} capacity={{ bench: 1, ir: 0, taxi: 0 }} compact={false} dense hideSlotCounts /> },
        { name: 'other-matchups', width: 420, render: ({ OtherMatchups }) => <OtherMatchups matchups={leagueWeek} currentMatchupId="other" onOpen={noop} /> },
        { name: 'day-selector', width: 420, render: ({ DaySelector }) => <div>
            <DaySelector days={days} selectedDate={days[3].date} onSelect={noop} timezone="America/Los_Angeles" />
            <DaySelector days={days} selectedDate={days[0].date} onSelect={noop} compact disabled timezone="America/Los_Angeles" />
        </div> },
        { name: 'pin-controls', render: ({ LineupPinControl, LineupControls }) => <div>
            <LineupPinControl name="Mine" pin="start" disabled={false} onChange={noop} />
            <LineupPinControl name="Mine" pin={null} disabled onChange={noop} />
            <LineupPinControl name="Mine" pin="bench" disabled={false} onChange={noop} compact />
            <LineupPinControl name="Mine" pin={null} disabled onChange={noop} compact />
            <LineupControls automatic onAutomaticChange={noop} />
            <LineupControls automatic={false} automaticDisabled onAutomaticChange={noop} />
        </div> },
        { name: 'breakdown', portal: { width: 390, height: 900 }, render: ({ ScoreBreakdownSheet }) => <ScoreBreakdownSheet visible onClose={noop} slotType="PG"
            mine={{ player: mine, stats: stats(24) }} theirs={{ player: theirs, stats: stats(31) }} settings={scoring} /> },
        { name: 'breakdown-rules', portal: { width: 390, height: 900 }, render: ({ ScoreBreakdownSheet }) => <ScoreBreakdownSheet visible onClose={noop} slotType="C"
            mine={{ player: null }} theirs={{ player: theirs }} settings={scoring} /> },
    ],
}

export default suite
