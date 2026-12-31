import { getRoster, type RosterPlayer } from '@/lib/roster'
import { partitionRoster, rosterLocation } from '@/lib/roster-capacity'
import { getRosterProblems } from '@/lib/roster-problems'

export async function readDropRoster(
    memberId: string,
    leagueId: string,
    saved: RosterPlayer[] = [],
) {
    const rows = await getRoster(memberId, leagueId)
    // The direct read bypasses pending screen reads but omits pins, trade values and asset locks.
    const extras = new Map(saved.map((row) => [row.id, row]))
    return rows.map((row) => {
        const previous = extras.get(row.id)
        return previous?.players.id === row.players.id ? { ...previous, ...row } : row
    })
}

function samePlace(row: RosterPlayer, expected: RosterPlayer) {
    return (
        row.id === expected.id &&
        row.players.id === expected.players.id &&
        rosterLocation(row) === rosterLocation(expected)
    )
}

export type DropReason = 'voluntary' | 'trim' | { activate: RosterPlayer }

export function dropStillApplies(
    rows: RosterPlayer[],
    size: number | null,
    target: RosterPlayer,
    reason: DropReason,
) {
    if (!rows.some((row) => samePlace(row, target))) return false
    if (reason === 'voluntary') return true
    const problems = getRosterProblems(rows, size)
    if (reason === 'trim') {
        return problems.some((problem) =>
            problem.player
                ? samePlace(problem.player, target)
                : rosterLocation(target) === 'active',
        )
    }
    return (
        size != null &&
        rosterLocation(target) === 'active' &&
        partitionRoster(rows).active.length >= size &&
        problems.some((problem) => problem.player && samePlace(problem.player, reason.activate))
    )
}
