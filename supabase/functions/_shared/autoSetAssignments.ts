import { LINEUP_SLOT_ALLOWED_POSITIONS } from './lineupSlots.ts'
import type { AssignablePlayer } from './lineupAssignments.ts'

const SLOT_ORDER: Record<string, number> = { PG: 0, SG: 1, SF: 2, PF: 3, C: 4, G: 5, F: 6, UTIL: 7 }
const POS_BIT = new Map<string, number>()
const SLOT_MASK: Record<string, number> = {}
const SLOT_FLEX: Record<string, number> = {}
for (const [slot, positions] of Object.entries(LINEUP_SLOT_ALLOWED_POSITIONS)) {
    if (!Object.hasOwn(SLOT_ORDER, slot)) continue
    // G and F need their own bits: a G-only player cannot fill PG or SG, and likewise for F.
    for (const position of positions) {
        if (!POS_BIT.has(position)) POS_BIT.set(position, 1 << POS_BIT.size)
    }
    SLOT_MASK[slot] = posMask(positions)
    SLOT_FLEX[slot] = positions.length
}

let poolRP = new Float64Array(0)
let poolCP = new Float64Array(0)
let poolDR = new Float64Array(0)
let poolCosts = new Float64Array(0)
let poolValid = new Uint8Array(0)
let poolMatch = new Int32Array(0)
let poolPrev = new Int32Array(0)
let poolHasD = new Uint8Array(0)
let poolVis = new Uint8Array(0)
let poolScratch = new Float64Array(0)
let poolDelta = new Float64Array(0)

function posMask(positions: readonly string[]): number {
    let mask = 0
    for (let i = 0; i < positions.length; i++) mask |= POS_BIT.get(positions[i]) ?? 0
    return mask
}

export function chooseAutoSetAssignments<Player extends AssignablePlayer & { gameTime?: string | null; lineupPin?: 'start' | 'bench' | null }>(
    slots: string[],
    players: Player[],
    hasGame: (player: Player) => boolean,
    current: { playerId: string; slotType: string }[] = [],
): { playerId: string; slotType: string }[] {
    const rowCount = slots.length
    if (rowCount === 0) return []
    const sortedSlots = [...slots].sort((a, b) => (SLOT_ORDER[a] ?? -1) - (SLOT_ORDER[b] ?? -1))
    const available = [...players].sort((a, b) => (a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0))
    const nPlayers = available.length

    let stored: Map<string, string> | null = null
    if (current.length) {
        stored = new Map()
        for (let i = 0; i < current.length; i++) stored.set(current[i].playerId, current[i].slotType)
    }

    const pHasGame = new Uint8Array(nPlayers)
    const pPlaying = new Uint8Array(nPlayers)
    const pMask = new Uint8Array(nPlayers)
    const pTime = new Float64Array(nPlayers)
    const pProj = new Float64Array(nPlayers)
    const pPin = new Int8Array(nPlayers)

    const finiteTimes: number[] = []
    for (let i = 0; i < nPlayers; i++) {
        const player = available[i]
        const hg = hasGame(player) ? 1 : 0
        pHasGame[i] = hg
        pPlaying[i] = hg && !player.avoidInLineup ? 1 : 0
        pMask[i] = posMask(player.eligiblePositions)
        const parsed = hg && player.gameTime ? Date.parse(player.gameTime) : NaN
        const t = Number.isFinite(parsed) ? parsed : Infinity
        pTime[i] = t
        if (t !== Infinity) finiteTimes.push(t)
        // Quantize to exact safe integers so Float64 dual potentials never drift past exact zero checks.
        const proj = Number.isFinite(player.projected) ? player.projected : 0
        pProj[i] = Math.round(Math.min(Math.max(proj, -1e8), 1e8) * 1e4)
        pPin[i] = player.lineupPin === 'bench' ? 1 : player.lineupPin === 'start' ? -1 : 0
    }

    let maxPlayingTime = -Infinity
    for (let i = 0; i < nPlayers; i++) {
        if (pPlaying[i] && pTime[i] > maxPlayingTime) maxPlayingTime = pTime[i]
    }

    finiteTimes.sort((a, b) => a - b)
    const cutoffs: number[] = []
    for (let i = 0; i < finiteTimes.length; i++) {
        const t = finiteTimes[i]
        if (t < maxPlayingTime && (cutoffs.length === 0 || cutoffs[cutoffs.length - 1] !== t)) {
            cutoffs.push(t)
        }
    }
    const nCutoffs = cutoffs.length
    const width = 9 + nCutoffs * 2
    const tail = 5 + nCutoffs * 2

    const sMask = new Uint8Array(rowCount)
    const sFlex = new Uint8Array(rowCount)
    const sOrder = new Int8Array(rowCount)
    const futureOptsByRow = new Int32Array(rowCount * nCutoffs)
    const futureCache = new Map<string, Int32Array>()

    for (let r = 0; r < rowCount; r++) {
        const slot = sortedSlots[r]
        const mask = SLOT_MASK[slot] ?? 0
        sMask[r] = mask
        sFlex[r] = SLOT_FLEX[slot] ?? 0
        sOrder[r] = SLOT_ORDER[slot] ?? -1
        if (nCutoffs > 0) {
            let cached = futureCache.get(slot)
            if (!cached) {
                cached = new Int32Array(nCutoffs)
                for (let c = 0; c < nCutoffs; c++) {
                    const cutoff = cutoffs[c]
                    let count = 0
                    for (let p = 0; p < nPlayers; p++) {
                        if (pPlaying[p] && pTime[p] > cutoff && (pMask[p] & mask) !== 0) count++
                    }
                    cached[c] = count
                }
                futureCache.set(slot, cached)
            }
            futureOptsByRow.set(cached, r * nCutoffs)
        }
    }

    const columnCount = nPlayers + rowCount
    const edgeLen = rowCount * nPlayers
    const costLen = edgeLen * width
    if (poolValid.length < edgeLen) poolValid = new Uint8Array(edgeLen)
    const validEdge = poolValid.subarray(0, edgeLen)
    validEdge.fill(0)
    if (poolCosts.length < costLen) poolCosts = new Float64Array(costLen)
    const costs = poolCosts.subarray(0, costLen)
    costs.fill(0)

    for (let r = 0; r < rowCount; r++) {
        const slot = sortedSlots[r]
        const mask = sMask[r]
        const flex = sFlex[r]
        const ord = sOrder[r]
        const optBase = r * nCutoffs
        for (let p = 0; p < nPlayers; p++) {
            if ((pMask[p] & mask) === 0) continue
            validEdge[r * nPlayers + p] = 1
            const base = (r * nPlayers + p) * width
            const playing = pPlaying[p]
            const proj = pProj[p]
            const time = pTime[p]
            const pin = pPin[p]
            costs[base] = -1
            costs[base + 1] = pin === 1 ? 1 : 0
            costs[base + 2] = playing && pin === -1 ? -1 : 0
            costs[base + 3] = playing ? -proj : 0
            costs[base + 4] = playing ? -1 : 0
            for (let c = 0; c < nCutoffs; c++) {
                if (time <= cutoffs[c]) {
                    costs[base + 5 + c * 2] = futureOptsByRow[optBase + c]
                    costs[base + 6 + c * 2] = flex
                }
            }
            costs[base + tail] = ord
            costs[base + tail + 1] = stored?.get(available[p].playerId) === slot ? -1 : 0
            costs[base + tail + 2] = available[p].avoidInLineup ? 0 : -1
            costs[base + tail + 3] = -proj
        }
    }

    const rpLen = (rowCount + 1) * width
    const cpLen = (columnCount + 1) * width
    const cLen = columnCount + 1
    if (poolRP.length < rpLen) poolRP = new Float64Array(rpLen)
    const rowPotential = poolRP.subarray(0, rpLen); rowPotential.fill(0)
    if (poolCP.length < cpLen) poolCP = new Float64Array(cpLen)
    const columnPotential = poolCP.subarray(0, cpLen); columnPotential.fill(0)
    if (poolDR.length < cpLen) poolDR = new Float64Array(cpLen)
    const distanceRows = poolDR.subarray(0, cpLen); distanceRows.fill(0)
    if (poolMatch.length < cLen) poolMatch = new Int32Array(cLen)
    const matchedRow = poolMatch.subarray(0, cLen); matchedRow.fill(0)
    if (poolPrev.length < cLen) poolPrev = new Int32Array(cLen)
    const previousColumn = poolPrev.subarray(0, cLen); previousColumn.fill(0)
    if (poolHasD.length < cLen) poolHasD = new Uint8Array(cLen)
    const hasDistance = poolHasD.subarray(0, cLen)
    if (poolVis.length < cLen) poolVis = new Uint8Array(cLen)
    const visited = poolVis.subarray(0, cLen)
    if (poolScratch.length < width) poolScratch = new Float64Array(width)
    const scratch = poolScratch.subarray(0, width)
    if (poolDelta.length < width) poolDelta = new Float64Array(width)
    const deltaSnapshot = poolDelta.subarray(0, width)

    for (let row = 1; row <= rowCount; row++) {
        matchedRow[0] = row
        hasDistance.fill(0)
        visited.fill(0)
        let column = 0
        do {
            visited[column] = 1
            const currentRow = matchedRow[column]
            const rpOff = currentRow * width
            const edgeRowOff = (currentRow - 1) * nPlayers
            let deltaCol = -1
            let nextColumn = 0

            for (let candidate = 1; candidate <= columnCount; candidate++) {
                if (visited[candidate]) continue
                const cpOff = candidate * width
                const isDummy = candidate > nPlayers
                if (isDummy || validEdge[edgeRowOff + candidate - 1]) {
                    if (isDummy) {
                        for (let k = 0; k < width; k++) scratch[k] = -rowPotential[rpOff + k] - columnPotential[cpOff + k]
                    } else {
                        const cOff = (edgeRowOff + candidate - 1) * width
                        for (let k = 0; k < width; k++) scratch[k] = costs[cOff + k] - rowPotential[rpOff + k] - columnPotential[cpOff + k]
                    }
                    let better = !hasDistance[candidate]
                    if (!better) {
                        for (let k = 0; k < width; k++) {
                            const diff = scratch[k] - distanceRows[cpOff + k]
                            if (diff !== 0) { better = diff < 0; break }
                        }
                    }
                    if (better) {
                        for (let k = 0; k < width; k++) distanceRows[cpOff + k] = scratch[k]
                        hasDistance[candidate] = 1
                        previousColumn[candidate] = column
                    }
                }
                if (hasDistance[candidate]) {
                    let isMin = deltaCol === -1
                    if (!isMin) {
                        const dOff = deltaCol * width
                        for (let k = 0; k < width; k++) {
                            const diff = distanceRows[cpOff + k] - distanceRows[dOff + k]
                            if (diff !== 0) { isMin = diff < 0; break }
                        }
                    }
                    if (isMin) {
                        deltaCol = candidate
                        nextColumn = candidate
                    }
                }
            }

            if (deltaCol === -1) throw new Error('No lineup assignment is available')
            const dOff = deltaCol * width
            for (let k = 0; k < width; k++) deltaSnapshot[k] = distanceRows[dOff + k]

            let allZero = true
            for (let k = 0; k < width; k++) if (deltaSnapshot[k] !== 0) { allZero = false; break }
            if (!allZero) {
                for (let candidate = 0; candidate <= columnCount; candidate++) {
                    const cpOff = candidate * width
                    if (visited[candidate]) {
                        const mrOff = matchedRow[candidate] * width
                        for (let k = 0; k < width; k++) {
                            const d = deltaSnapshot[k]
                            rowPotential[mrOff + k] += d
                            columnPotential[cpOff + k] -= d
                        }
                    } else if (hasDistance[candidate]) {
                        for (let k = 0; k < width; k++) distanceRows[cpOff + k] -= deltaSnapshot[k]
                    }
                }
            }
            column = nextColumn
        } while (matchedRow[column] !== 0)
        do {
            const previous = previousColumn[column]
            matchedRow[column] = matchedRow[previous]
            column = previous
        } while (column !== 0)
    }

    const result: { playerId: string; slotType: string }[] = []
    for (let col = 1; col <= nPlayers; col++) {
        const row = matchedRow[col]
        if (row > 0) result.push({ playerId: available[col - 1].playerId, slotType: sortedSlots[row - 1] })
    }
    return result
}
