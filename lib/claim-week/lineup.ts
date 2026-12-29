import { canPlayLineupSlot, gameAvailable, isIREligible } from '@pancake/core'
import type { LineupView } from '@/lib/cache/view-types'
import type { LineupPlayer, LineupSlot } from '@/lib/lineup'
import type { LineupPin } from '@/lib/lineup/pins'

export type WeekPlayer = Pick<LineupPlayer, 'playerId' | 'displayName' | 'nbaTeam' | 'position' | 'eligiblePositions' | 'injuryStatus'>
export type Day = Pick<LineupView, 'date' | 'games' | 'startedTeams' | 'starters' | 'bench'>
type Move = { name: string; from: string; to: string }
type Opening = { slot: string; moves: Move[]; replaces?: string }
type Result = 'Before claim' | 'Eligible slots full' | 'Unconfirmed' | Opening
type Loss = { date: string; slot: string; pin: LineupPin }
export type WeekComparison = {
    games: { date: string; result: Result }[]
    losses: Loss[]
    uncertain: boolean
    fits: number | null
}

function gameFor(day: Day, team: string | null, now: number, run: number) {
    if (!team) return 'unknown'
    const games = day.games.filter(g => g.home_team === team || g.away_team === team)
    if (day.startedTeams.includes(team)) return 'locked'
    const available = games.filter(gameAvailable)
    if (available.length > 1 || games.some(g => !gameAvailable({ status: g.status }))) return 'unknown'
    const game = available[0]
    if (!game) return 'off'
    if (game.status !== 'Scheduled') return 'locked'
    const tip = Date.parse(game.game_time ?? '')
    if (!Number.isFinite(tip) || tip <= now || /\b(tbd|delayed)\b/i.test(game.game_status_text ?? '')) return 'unknown'
    if (tip <= run) return 'before'
    // Once the slate starts the public view cannot rule out a lock from an
    // earlier appearance for another team. Never move a player on that evidence.
    return day.startedTeams.length ? 'unknown' : 'playing'
}

function knownPin(pin: unknown): pin is LineupPin {
    return pin === null || pin === 'start' || pin === 'bench'
}

function eligible(player: WeekPlayer, slot: string) {
    return canPlayLineupSlot(player.position, player.eligiblePositions, slot)
}

// An augmenting path ends in a vacancy. Searching by distance keeps the fewest
// position changes and never trades one playing starter for another.
function place(slots: LineupSlot[], frozen: Set<number>, incoming: LineupPlayer): Opening | null {
    const queue = [{ player: incoming, from: -1 }]
    const previous = new Map<number, number>()
    for (const { player, from } of queue) {
        for (const [index, slot] of slots.entries()) {
            if (frozen.has(index) || previous.has(index) || !eligible(player, slot.slotType)) continue
            previous.set(index, from)
            if (slot.player) {
                queue.push({ player: slot.player, from: index })
                continue
            }
            const moves: Move[] = []
            let dest = index
            for (let src = from; src !== -1; src = previous.get(src)!) {
                const moved = slots[src].player!
                moves.push({ name: moved.displayName, from: slots[src].slotType, to: slots[dest].slotType })
                slots[dest].player = moved
                dest = src
            }
            slots[dest].player = incoming
            return { slot: slots[dest].slotType, moves }
        }
    }
    return null
}

function opening(day: Day, pickup: WeekPlayer, dropId: string | undefined, now: number, run: number): Result {
    if (!day.starters.length || !eligible(pickup, 'UTIL')) return 'Unconfirmed'
    const frozen = new Set<number>()
    const slots = day.starters.map(slot => ({ ...slot }))
    const seen = new Set<string>()
    const reserves: LineupPlayer[] = []
    const pins: LineupPlayer[] = []
    for (const [index, { player }] of [...slots, ...day.bench.map(player => ({ player }))].entries()) {
        if (!player) continue
        if (!player.playerId || seen.has(player.playerId) || player.playerId === pickup.playerId) return 'Unconfirmed'
        seen.add(player.playerId)
        const game = gameFor(day, player.nbaTeam, now, run)
        const starter = index < slots.length
        if (game === 'locked' || game === 'before' || !player.rosterPlayerId) {
            if (starter) frozen.add(index)
            continue
        }
        if (starter) slots[index].player = null
        if (game === 'unknown') return 'Unconfirmed'
        if (player.playerId === dropId) continue
        if (!eligible(player, 'UTIL') || player.injuryStatus === undefined || !knownPin(player.lineupPin)) return 'Unconfirmed'
        if (game === 'off') {
            if (player.lineupPin !== 'bench') reserves.push(player)
        } else if (starter) {
            if (!eligible(player, slots[index].slotType)) return 'Unconfirmed'
            slots[index].player = player
        } else if (player.lineupPin === 'start' && !isIREligible(player.injuryStatus)) pins.push(player)
        else if (player.lineupPin !== 'bench') reserves.push(player)
    }
    const moves: Move[] = []
    for (const pin of pins) {
        const start = place(slots, frozen, pin)
        if (!start) return 'Unconfirmed'
        moves.push(...start.moves, { name: pin.displayName, from: 'BE', to: start.slot })
    }
    const fit = place(slots, frozen, { ...pickup, rosterPlayerId: '', nbaId: null })
    if (!fit) return 'Eligible slots full'
    // Bench yields even to a non-playing fallback. Check flex paths too, but
    // do not choose between changing a saved starter and violating the pin.
    for (const [index, slot] of slots.entries()) {
        if (frozen.has(index) || slot.player?.lineupPin !== 'bench') continue
        const vacant = slots.map((s, i) => ({ ...s, player: i === index ? null : s.player }))
        if (reserves.some(other => place(vacant, frozen, other))) return 'Unconfirmed'
    }
    return { ...fit, moves: [...moves, ...fit.moves] }
}

export function compareClaimWeek(days: Day[], pickup: WeekPlayer, drop: WeekPlayer | null, run: number, now: number): WeekComparison {
    const games: WeekComparison['games'] = []
    const losses: Loss[] = []
    let uncertain = false
    for (const day of days) {
        const candidate = gameFor(day, pickup.nbaTeam, now, run)
        const saved = drop && day.starters.find(s => s.player?.playerId === drop.playerId)
        const cost = saved && gameFor(day, drop.nbaTeam, now, run)
        const atRisk = cost === 'playing' && saved?.player
        if (atRisk && knownPin(atRisk.lineupPin)) losses.push({ date: day.date, slot: saved.slotType, pin: atRisk.lineupPin })
        if (cost === 'unknown' || (atRisk && !knownPin(atRisk.lineupPin))) uncertain = true
        if (candidate === 'locked' || candidate === 'off') continue
        const result = candidate === 'before' ? 'Before claim' : candidate === 'unknown' || cost === 'unknown' ? 'Unconfirmed'
            : opening(day, pickup, drop?.playerId, now, run)
        if (result === 'Unconfirmed') uncertain = true
        if (typeof result === 'object' && atRisk) result.replaces = atRisk.displayName
        games.push({ date: day.date, result })
    }
    return { games, losses, uncertain, fits: uncertain ? null : games.filter(g => typeof g.result === 'object').length }
}
