import type { SavedLiveMatchup } from './overlay'

type HomePart = { tag: string; wire: string }

// A scores or forecast merge replaces the screen but retains the other sections. Only objects
// from a successful decode can advertise a tag, never restored storage or speculative edits.
const parts = new WeakMap<object, HomePart>()

export function prepareHomeRead(previous: unknown) {
    const known = new Map<string, HomePart>()
    if (previous && typeof previous === 'object') {
        for (const [key, value] of Object.entries(previous)) {
            const part = parts.get(value)
            if (part) known.set(key, part)
        }
    }
    const homeTags = Object.fromEntries(Array.from(known, ([key, part]) => [key, part.tag]))
    function decode<T>(response: T): T {
        if (!response || typeof response !== 'object' || !('homeTags' in response)) return decodeSavedLiveView(response)
        const { homeTags: tags, ...body } = response
        if (!tags || typeof tags !== 'object' || Array.isArray(tags)) throw new Error('Invalid Home tags')
        const wire = body as Record<string, unknown>
        const received = new Map<string, HomePart>()
        for (const [key, tag] of Object.entries(tags)) {
            if (typeof tag !== 'string') throw new Error('Invalid Home tag')
            if (Object.hasOwn(wire, key)) {
                // Keep the original compact data independent of changes to a displayed object.
                received.set(key, { tag, wire: JSON.stringify(wire[key]) })
            } else {
                const part = known.get(key)
                if (!part || part.tag !== tag) throw new Error('Missing Home data')
                wire[key] = JSON.parse(part.wire)
                received.set(key, part)
            }
        }
        const decoded = decodeSavedLiveView(wire)
        for (const [key, part] of received) {
            const value = decoded[key]
            if (value && typeof value === 'object') parts.set(value, part)
        }
        return decoded as T
    }
    return { homeTags, decode }
}

function unpackPlayer(row: unknown) {
    if (!Array.isArray(row)) throw new Error('Invalid compact Home row')
    if (row.length === 13) {
        return {
            rosterPlayerId: row[0], playerId: row[1], displayName: row[2], position: row[3],
            eligiblePositions: row[4], nbaTeam: row[5], yearsExp: row[6], careerGames: row[7],
            injuryStatus: row[8], nbaId: row[9], espnId: row[10], assetLocks: row[11], lineupPin: row[12],
        }
    }
    if (row.length === 12) {
        return {
            rosterPlayerId: row[0], playerId: row[1], displayName: row[2], position: row[3],
            eligiblePositions: row[4], nbaTeam: row[5], yearsExp: row[6], careerGames: row[7],
            injuryStatus: row[8], nbaId: row[9], espnId: row[10], assetLocks: row[11],
        }
    }
    throw new Error('Invalid compact Home row')
}

function unpackStat(row: unknown) {
    if (!Array.isArray(row) || row.length !== 16) throw new Error('Invalid compact Home row')
    return {
        points: row[0],
        rebounds: row[1],
        assists: row[2],
        steals: row[3],
        blocks: row[4],
        turnovers: row[5],
        threeMade: row[6],
        fgMade: row[7],
        fgAttempted: row[8],
        ftMade: row[9],
        ftAttempted: row[10],
        fouls: row[11],
        doubleDouble: row[12],
        tripleDouble: row[13],
        minutesPlayed: row[14],
        didNotPlay: row[15],
    }
}

function unpackLineup(lineup: Record<string, unknown>) {
    const rawStarters = lineup.starters
    const rawBench = lineup.bench
    const rawIr = lineup.ir
    const rawTaxi = lineup.taxi
    if (!Array.isArray(rawStarters) || !Array.isArray(rawBench) || !Array.isArray(rawIr) || !Array.isArray(rawTaxi)) {
        throw new Error('Invalid compact Home lineup')
    }
    const starters = new Array(rawStarters.length)
    for (let i = 0; i < rawStarters.length; i++) {
        const row = rawStarters[i]
        if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string') throw new Error('Invalid compact Home starter')
        starters[i] = { slotType: row[0], player: row[1] === null ? null : unpackPlayer(row[1]) }
    }
    const bench = new Array(rawBench.length)
    for (let i = 0; i < rawBench.length; i++) bench[i] = unpackPlayer(rawBench[i])
    const ir = new Array(rawIr.length)
    for (let i = 0; i < rawIr.length; i++) ir[i] = unpackPlayer(rawIr[i])
    const taxi = new Array(rawTaxi.length)
    for (let i = 0; i < rawTaxi.length; i++) taxi[i] = unpackPlayer(rawTaxi[i])
    return { ...lineup, starters, bench, ir, taxi }
}

function num(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid saved live score')
    return value
}

function str(value: unknown): string {
    if (typeof value !== 'string') throw new Error('Invalid saved live identity')
    return value
}

function nullableStr(value: unknown): string | null {
    return value === null ? null : str(value)
}

function flag(value: unknown, nullable = false): boolean {
    if (nullable && value === null) return false
    if (typeof value !== 'boolean') throw new Error('Invalid saved live flag')
    return value
}

export function decodeSavedLiveView<T>(value: T): T {
    if (value && typeof value === 'object' && 'wireVersion' in value && value.wireVersion !== 1) throw new Error('Unsupported compact Home version')
    if (value && typeof value === 'object' && 'wireVersion' in value && value.wireVersion === 1) {
        const result = { ...value } as Record<string, unknown>
        if (result.myLineup) result.myLineup = unpackLineup(result.myLineup as Record<string, unknown>)
        if (result.oppLineup) result.oppLineup = unpackLineup(result.oppLineup as Record<string, unknown>)
        const rawStats = result.liveStats
        if (!rawStats || typeof rawStats !== 'object' || Array.isArray(rawStats)) throw new Error('Invalid compact Home stats')
        const decodedStats: Record<string, ReturnType<typeof unpackStat>> = {}
        const statKeys = Object.keys(rawStats)
        for (let i = 0; i < statKeys.length; i++) {
            const id = statKeys[i]
            decodedStats[id] = unpackStat((rawStats as Record<string, unknown>)[id])
        }
        result.liveStats = decodedStats
        delete result.wireVersion
        value = result as T
    }
    if (!value || typeof value !== 'object' || !('liveBasis' in value) || !Array.isArray(value.liveBasis)
        || !value.liveBasis.length || !Array.isArray(value.liveBasis[0])) return value
    const rawBasis = value.liveBasis
    const liveBasis: SavedLiveMatchup[] = new Array(rawBasis.length)
    for (let i = 0; i < rawBasis.length; i++) {
        const row = rawBasis[i]
        if (!Array.isArray(row) || row.length !== 8 || !Array.isArray(row[7])) throw new Error('Invalid saved live matchup')
        const homeMemberId = str(row[1])
        const awayMemberId = str(row[2])
        const rawPlayers = row[7]
        const players = new Array(rawPlayers.length)
        for (let j = 0; j < rawPlayers.length; j++) {
            const p = rawPlayers[j]
            if (!Array.isArray(p) || (p.length !== 10 && p.length !== 11) || (p[1] !== 0 && p[1] !== 1)) throw new Error('Invalid saved live player')
            players[j] = p.length === 11 ? {
                playerId: str(p[0]), memberId: p[1] === 0 ? homeMemberId : awayMemberId,
                nbaId: nullableStr(p[2]), espnId: nullableStr(p[3]), team: nullableStr(p[4]), gameId: nullableStr(p[5]),
                savedPoints: num(p[6]), savedAt: num(p[7]), starter: flag(p[8]), final: flag(p[9], true), gameDate: str(p[10]),
            } : {
                playerId: str(p[0]), memberId: p[1] === 0 ? homeMemberId : awayMemberId,
                nbaId: nullableStr(p[2]), espnId: nullableStr(p[3]), team: nullableStr(p[4]), gameId: nullableStr(p[5]),
                savedPoints: num(p[6]), savedAt: num(p[7]), starter: flag(p[8]), final: flag(p[9], true),
            }
        }
        liveBasis[i] = {
            id: str(row[0]),
            homeMemberId,
            awayMemberId,
            homePoints: num(row[3]),
            awayPoints: num(row[4]),
            finalized: flag(row[5]),
            ready: flag(row[6]),
            players,
        }
    }
    return { ...value, liveBasis }
}
