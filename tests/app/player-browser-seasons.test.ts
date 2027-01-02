import { expect, it, vi } from 'vitest'
import { auditWebPlayerActions } from '../e2e/web-targets-player-actions.mjs'

const setup = vi.hoisted(() => vi.fn())
vi.mock('../e2e/trade-fixture.mjs', () => ({
    setupTradeGameplayFixture: setup,
    createFixtureResourceOwner: () => ({ registerCleanup: vi.fn() }),
}))

type Row = { id?: string; season_year?: number; [key: string]: unknown }
type Query = {
    table: string
    operation: string
    rows: Row[]
    select: () => Query
    insert: (rows: Row[]) => Query
    delete: () => Query
    eq: () => Query
    in: () => Query
}

it.each([true, false])('checks the Full grid preview and switches two averaged seasons on mobile=%s', async mobile => {
    const year = 2027
    const games: Row[] = []
    const stats: Row[] = []
    let refreshed = false
    const query = (table: string): Query => {
        const value: Query = {
            table, operation: 'select', rows: [],
            select: () => value,
            insert: rows => { value.operation = 'insert'; value.rows = rows; return value },
            delete: () => value,
            eq: () => value,
            in: () => value,
        }
        return value
    }
    const admin = { from: query, rpc: vi.fn(query) }
    setup.mockResolvedValue({
        admin, currentSeason: { id: 'season', season_year: year }, league: { id: 'league' },
        proposer: { id: 'member', team_name: 'Fixture Team' }, proposerPlayer: { id: 'player' },
    })
    const db = async (value: Query) => {
        if (value.table === 'refresh_player_search_caches') { refreshed = true; return [] }
        if (value.operation === 'insert' && value.table === 'nba_games') {
            const rows = value.rows.map((row, index) => ({ ...row, id: `game-${index}` }))
            games.push(...rows)
            return rows
        }
        if (value.operation === 'insert' && value.table === 'player_game_stats') { stats.push(...value.rows); return value.rows }
        if (value.table === 'mv_player_season_averages') {
            return refreshed ? [...new Set(stats.map(row => row.season_year))].map(season_year => ({ season_year })) : []
        }
        return []
    }
    let selectedYear = String(year)
    const selected: string[] = []
    let gamePage = -1
    let gameLoads = 0
    let historyPage = 0
    const expanded = new Set<string>()
    const toggles: string[] = []
    const seasonSelect = {
        count: async () => refreshed && new Set(stats.map(row => row.season_year)).size === 2 ? 1 : 0,
        waitFor: async () => { expect(await seasonSelect.count()).toBe(1) },
        inputValue: async () => selectedYear,
        evaluate: async () => ({ label: 'Season', font: 16 }),
        selectOption: async (value: string) => { selected.push(value); selectedYear = value; gamePage = 0 },
    }
    const gameCount = () => selectedYear === String(year) ? [mobile ? 10 : 12, 15, 30, 31][gamePage + 1] : 1
    const rowReads: number[] = []
    const log = {
        getByText: (label: string) => ({ count: async () => label === 'NYK @ BOS' ? gameCount() : 0 }),
        locator: () => ({ evaluateAll: async () => {
            rowReads.push(gameCount())
            return stats.filter(row => String(row.season_year) === selectedYear).reverse().slice(0, gameCount()).map(row => {
                const date = new Date(`${row.game_date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
                return { date, points: String(row.points), text: `${date} NYK @ BOS ${row.points}` }
            })
        } }),
    }
    const finished = () => [1, 31].includes(gameCount())
    const end = { count: async () => Number(finished()), waitFor: async () => { expect(finished()).toBe(true) } }
    const added = { locator: () => ({ getByText: () => ({ count: async () => expanded.has('League history') ? [20, 40, 41][historyPage] : 0 }) }) }
    const news = { waitFor: async ({ state = 'visible' } = {}) => { expect(expanded.has('News')).toBe(state === 'visible') } }
    const button = (name: string) => {
        if (['Game log', 'News', 'League history'].includes(name)) return {
            getAttribute: async () => String(expanded.has(name)),
            click: async () => {
                toggles.push(name)
                if (!expanded.delete(name)) expanded.add(name)
                if (name === 'Game log') gamePage = expanded.has(name) ? 0 : -1
            },
        }
        if (name === 'Load More') return {
            click: async () => { historyPage += 1 }, count: async () => historyPage < 2 ? 1 : 0,
        }
        if (name === 'Show all games') return { click: async () => { gamePage = 0 } }
        expect(name).toBe('Load more games')
        return {
            waitFor: async () => { expect(finished()).toBe(false) },
            click: async () => { gamePage += 1; gameLoads += 1 },
            count: async () => Number(!finished()),
        }
    }
    await auditWebPlayerActions({
        check: async (name: string, run: () => Promise<unknown>) => {
            if (name === 'player-game-and-history-pages') await run()
        },
        env: {}, season: 0, target: { mobile },
        page: {
            getByRole: (role: string) => { expect(role).toBe('combobox'); return seasonSelect },
            getByTestId: (id: string) => { expect(id).toBe('recent-games-table'); return log },
            getByText: (label: string) => label === 'All games shown.' ? end : label === 'No recent news.' ? news : added,
        },
        press: async (control: { click: () => Promise<void> }) => control.click(),
        button, open: vi.fn(), signIn: vi.fn(), db,
        wait: async (probe: () => Promise<boolean>) => { expect(await probe()).toBe(true) },
        inspect: vi.fn(), capture: vi.fn(),
    })
    expect([...new Set(games.map(row => row.season_year))].sort()).toEqual([year - 1, year])
    expect(stats.filter(row => row.season_year === year)).toHaveLength(31)
    expect(stats.filter(row => row.season_year === year - 1)).toHaveLength(1)
    expect(admin.rpc).toHaveBeenCalledWith('refresh_player_search_caches')
    expect(selected).toEqual([String(year - 1), String(year)])
    expect(await seasonSelect.count()).toBe(1)
    expect(rowReads).toEqual([31, 1, 31])
    expect(gameLoads).toBe(4)
    expect(historyPage).toBe(2)
    expect(toggles).toEqual(['Game log', 'Game log', 'News', 'News', 'League history', 'League history'])
})
