import { LINEUP_SLOT_ALLOWED_POSITIONS } from './lineupSlots.ts'
import type { AssignablePlayer } from './lineupAssignments.ts'

const SLOT_ORDER: Record<string, number> = { PG: 0, SG: 1, SF: 2, PF: 3, C: 4, G: 5, F: 6, UTIL: 7 }
const SLOT_MASK: Record<string, number> = { PG: 1, SG: 2, SF: 4, PF: 8, C: 16, G: 35, F: 76, UTIL: 127 }
const SLOT_FLEX: Record<string, number> = { PG: 1, SG: 1, SF: 1, PF: 1, C: 1, G: 3, F: 3, UTIL: 7 }
const POS_BIT = new Map<string, number>([['PG', 1], ['SG', 2], ['SF', 4], ['PF', 8], ['C', 16], ['G', 32], ['F', 64]])
for (const [slot, positions] of Object.entries(LINEUP_SLOT_ALLOWED_POSITIONS)) {
    if (!Object.hasOwn(SLOT_ORDER, slot)) continue
    let mask = 0
    for (let i = 0; i < positions.length; i++) {
        const position = positions[i]
        let bit = POS_BIT.get(position)
        if (bit === undefined) { bit = 1 << POS_BIT.size; POS_BIT.set(position, bit) }
        mask |= bit
    }
    SLOT_MASK[slot] = mask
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
let poolDelta = new Float64Array(0)
let poolPPlaying = new Uint8Array(0)
let poolPMask = new Uint8Array(0)
let poolPTime = new Float64Array(0)
let poolPProj = new Float64Array(0)
let poolPPin = new Int8Array(0)
let poolPAvoid = new Uint8Array(0)
let poolSMask = new Uint8Array(0)
let poolSFlex = new Uint8Array(0)
let poolSOrder = new Int8Array(0)
let poolFutureOpts = new Int32Array(0)
let poolSlotFuture = new Int32Array(0)
const poolSlotComputed = new Uint8Array(8)

function posMask(positions: readonly string[]): number {
    let mask = 0
    for (let i = 0; i < positions.length; i++) {
        const p = positions[i]
        const len = p.length
        if (len === 1) {
            const c = p.charCodeAt(0)
            mask |= c === 67 ? 16 : c === 71 ? 32 : c === 70 ? 64 : (POS_BIT.get(p) ?? 0)
        } else if (len === 2) {
            const c0 = p.charCodeAt(0), c1 = p.charCodeAt(1)
            if (c0 === 80) mask |= c1 === 71 ? 1 : c1 === 70 ? 8 : (POS_BIT.get(p) ?? 0)
            else if (c0 === 83) mask |= c1 === 71 ? 2 : c1 === 70 ? 4 : (POS_BIT.get(p) ?? 0)
            else mask |= POS_BIT.get(p) ?? 0
        } else {
            mask |= POS_BIT.get(p) ?? 0
        }
    }
    return mask
}

function parseGameTimeMs(value: string): number {
    // Pure arithmetic UTC parser for standard ISO-8601 timestamps ("YYYY-MM-DDTHH:MM:SSZ" or ".sssZ").
    if (typeof value !== 'string') return NaN
    const len = value.length
    if ((len === 20 || len === 24) && value.charCodeAt(4) === 45 && value.charCodeAt(7) === 45 &&
        value.charCodeAt(10) === 84 && value.charCodeAt(13) === 58 && value.charCodeAt(16) === 58 &&
        value.charCodeAt(len - 1) === 90 && (len === 20 || value.charCodeAt(19) === 46)) {
        const d0 = value.charCodeAt(0) - 48, d1 = value.charCodeAt(1) - 48, d2 = value.charCodeAt(2) - 48, d3 = value.charCodeAt(3) - 48
        const d5 = value.charCodeAt(5) - 48, d6 = value.charCodeAt(6) - 48
        const d8 = value.charCodeAt(8) - 48, d9 = value.charCodeAt(9) - 48
        const d11 = value.charCodeAt(11) - 48, d12 = value.charCodeAt(12) - 48
        const d14 = value.charCodeAt(14) - 48, d15 = value.charCodeAt(15) - 48
        const d17 = value.charCodeAt(17) - 48, d18 = value.charCodeAt(18) - 48
        let d20 = 0, d21 = 0, d22 = 0
        if (len === 24) {
            d20 = value.charCodeAt(20) - 48; d21 = value.charCodeAt(21) - 48; d22 = value.charCodeAt(22) - 48
        }
        if ((d0 | d1 | d2 | d3 | d5 | d6 | d8 | d9 | d11 | d12 | d14 | d15 | d17 | d18 | d20 | d21 | d22) >= 0 &&
            (((d0 + 6) | (d1 + 6) | (d2 + 6) | (d3 + 6) | (d5 + 6) | (d6 + 6) | (d8 + 6) | (d9 + 6) |
                (d11 + 6) | (d12 + 6) | (d14 + 6) | (d15 + 6) | (d17 + 6) | (d18 + 6) |
                (d20 + 6) | (d21 + 6) | (d22 + 6)) & ~15) === 0) {
            const y0 = d0 * 1000 + d1 * 100 + d2 * 10 + d3
            const mo = d5 * 10 + d6, d = d8 * 10 + d9
            const h = d11 * 10 + d12, mi = d14 * 10 + d15, s = d17 * 10 + d18
            const maxDay = mo === 2 ? ((y0 % 4 === 0 && (y0 % 100 !== 0 || y0 % 400 === 0)) ? 29 : 28)
                : (mo === 4 || mo === 6 || mo === 9 || mo === 11 ? 30 : 31)
            if (y0 >= 1970 && y0 <= 2999 && mo >= 1 && mo <= 12 && d >= 1 && d <= maxDay && h <= 23 && mi <= 59 && s <= 59) {
                // Howard Hinnant civil-from-days formula (exact UTC epoch days without Date.UTC C++ call).
                const y = mo <= 2 ? y0 - 1 : y0
                const era = (y / 400) | 0
                const yoe = y - era * 400
                const doy = (((153 * (mo > 2 ? mo - 3 : mo + 9) + 2) / 5) | 0) + d - 1
                const doe = yoe * 365 + ((yoe / 4) | 0) - ((yoe / 100) | 0) + doy
                const days = era * 146097 + doe - 719468
                return ((days * 86400 + h * 3600 + mi * 60 + s) * 1000) + (d20 * 100 + d21 * 10 + d22)
            }
        }
    }
    return Date.parse(value)
}

// Packing small lexicographic integer criteria into exact Float64 integers (rowCount <= 32, nPlayers <= 128;
// max dual < 2^39 << 2^53). Larger rosters fall back to the unpacked solver below.
const PACKED_MAX_ROWS = 32
const PACKED_MAX_PLAYERS = 128
const R_UNIT = 512 // 2^9 > 4 * 32 * 2
const R_UNIT2 = 262144 // 2^18
const R_C4_NO_CUTOFF = 1073741824 // 2^30 = 2^12 * 2^18 (ord radix 2^12)
const R_FLEX = 2048 // 2^11 > 4 * 32 * 7 * 2
const R_C4_CUTOFF = 134217728 // 2^27 = 2^16 * 2^11 (futureOpts radix 2^16)

export function chooseAutoSetAssignments<Player extends AssignablePlayer & { gameTime?: string | null; lineupPin?: 'start' | 'bench' | null }>(
    slots: string[],
    players: Player[],
    hasGame: (player: Player) => boolean,
    current: { playerId: string; slotType: string }[] = [],
): { playerId: string; slotType: string }[] {
    const rowCount = slots.length
    if (rowCount === 0) return []
    let slotsSorted = true
    for (let r = 1; r < rowCount; r++) {
        if ((SLOT_ORDER[slots[r - 1]] ?? -1) > (SLOT_ORDER[slots[r]] ?? -1)) { slotsSorted = false; break }
    }
    const sortedSlots = slotsSorted ? slots : [...slots].sort((a, b) => (SLOT_ORDER[a] ?? -1) - (SLOT_ORDER[b] ?? -1))

    const nPlayers = players.length
    let playersSorted = true
    for (let i = 1; i < nPlayers; i++) {
        if (players[i - 1].playerId > players[i].playerId) { playersSorted = false; break }
    }
    let available: Player[]
    if (playersSorted) {
        available = players
    } else if (nPlayers <= 24) {
        available = players.slice()
        for (let i = 1; i < nPlayers; i++) {
            const cur = available[i]
            const cid = cur.playerId
            let j = i - 1
            while (j >= 0 && available[j].playerId > cid) { available[j + 1] = available[j]; j-- }
            available[j + 1] = cur
        }
    } else {
        available = [...players].sort((a, b) => (a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0))
    }

    let stored: Map<string, string> | null = null
    if (current.length) {
        stored = new Map()
        for (let i = 0; i < current.length; i++) stored.set(current[i].playerId, current[i].slotType)
    }

    if (poolPPlaying.length < nPlayers) {
        const cap = nPlayers + 16
        poolPPlaying = new Uint8Array(cap)
        poolPMask = new Uint8Array(cap)
        poolPTime = new Float64Array(cap)
        poolPProj = new Float64Array(cap)
        poolPPin = new Int8Array(cap)
        poolPAvoid = new Uint8Array(cap)
    }
    const pPlaying = poolPPlaying
    const pMask = poolPMask
    const pTime = poolPTime
    const pProj = poolPProj
    const pPin = poolPPin
    const pAvoid = poolPAvoid

    const finiteTimes: number[] = []
    let maxPlayingTime = -Infinity
    for (let i = 0; i < nPlayers; i++) {
        const player = available[i]
        const hg = hasGame(player) ? 1 : 0
        const avoid = player.avoidInLineup ? 1 : 0
        const playing = hg && !avoid ? 1 : 0
        pPlaying[i] = playing
        pAvoid[i] = avoid
        pMask[i] = posMask(player.eligiblePositions)
        const parsed = hg && player.gameTime ? parseGameTimeMs(player.gameTime) : NaN
        const t = Number.isFinite(parsed) ? parsed : Infinity
        pTime[i] = t
        if (t !== Infinity) finiteTimes.push(t)
        if (playing && t > maxPlayingTime) maxPlayingTime = t
        // Quantize to exact safe integers so Float64 dual potentials never drift past exact zero checks.
        const proj = Number.isFinite(player.projected) ? player.projected : 0
        pProj[i] = Math.round(Math.min(Math.max(proj, -1e8), 1e8) * 1e4)
        pPin[i] = player.lineupPin === 'bench' ? 1 : player.lineupPin === 'start' ? -1 : 0
    }

    const cutoffs: number[] = []
    if (finiteTimes.length > 0 && maxPlayingTime > -Infinity) {
        for (let i = 1; i < finiteTimes.length; i++) {
            const v = finiteTimes[i]
            let j = i - 1
            while (j >= 0 && finiteTimes[j] > v) { finiteTimes[j + 1] = finiteTimes[j]; j-- }
            finiteTimes[j + 1] = v
        }
        for (let i = 0; i < finiteTimes.length; i++) {
            const t = finiteTimes[i]
            if (t < maxPlayingTime && (cutoffs.length === 0 || cutoffs[cutoffs.length - 1] !== t)) {
                cutoffs.push(t)
            }
        }
    }
    const nCutoffs = cutoffs.length
    const packed = rowCount <= PACKED_MAX_ROWS && nPlayers <= PACKED_MAX_PLAYERS
    const width = packed ? 4 + nCutoffs : 9 + nCutoffs * 2
    const tail = 5 + nCutoffs * 2

    if (poolSMask.length < rowCount) {
        const cap = rowCount + 8
        poolSMask = new Uint8Array(cap)
        poolSFlex = new Uint8Array(cap)
        poolSOrder = new Int8Array(cap)
    }
    const sMask = poolSMask
    const sFlex = poolSFlex
    const sOrder = poolSOrder

    const futureLen = rowCount * nCutoffs
    if (poolFutureOpts.length < futureLen) poolFutureOpts = new Int32Array(futureLen + 32)
    const futureOptsByRow = poolFutureOpts
    if (nCutoffs > 0) {
        if (poolSlotFuture.length < 8 * nCutoffs) poolSlotFuture = new Int32Array(8 * nCutoffs + 32)
        poolSlotComputed.fill(0)
    }

    for (let r = 0; r < rowCount; r++) {
        const slot = sortedSlots[r]
        const mask = SLOT_MASK[slot] ?? 0
        const ord = SLOT_ORDER[slot] ?? -1
        sMask[r] = mask
        sFlex[r] = SLOT_FLEX[slot] ?? 0
        sOrder[r] = ord
        if (nCutoffs > 0) {
            const rowOff = r * nCutoffs
            if (ord >= 0 && ord < 8) {
                const slotOff = ord * nCutoffs
                if (!poolSlotComputed[ord]) {
                    poolSlotComputed[ord] = 1
                    for (let c = 0; c < nCutoffs; c++) {
                        const cutoff = cutoffs[c]
                        let count = 0
                        for (let p = 0; p < nPlayers; p++) {
                            if (pPlaying[p] && pTime[p] > cutoff && (pMask[p] & mask) !== 0) count++
                        }
                        poolSlotFuture[slotOff + c] = count
                    }
                }
                for (let c = 0; c < nCutoffs; c++) futureOptsByRow[rowOff + c] = poolSlotFuture[slotOff + c]
            } else {
                for (let c = 0; c < nCutoffs; c++) futureOptsByRow[rowOff + c] = 0
            }
        }
    }

    const columnCount = nPlayers + rowCount
    const edgeLen = rowCount * nPlayers
    const costLen = edgeLen * width
    if (poolValid.length < edgeLen) poolValid = new Uint8Array(edgeLen + 64)
    const validEdge = poolValid
    validEdge.fill(0, 0, edgeLen)
    if (poolCosts.length < costLen) poolCosts = new Float64Array(costLen + 256)
    const costs = poolCosts

    if (packed) {
        for (let r = 0; r < rowCount; r++) {
            const slot = sortedSlots[r]
            const mask = sMask[r]
            const flex = sFlex[r]
            const ord = sOrder[r]
            const optBase = r * nCutoffs
            const rowEdgeOff = r * nPlayers
            for (let p = 0; p < nPlayers; p++) {
                if ((pMask[p] & mask) === 0) continue
                validEdge[rowEdgeOff + p] = 1
                const base = (rowEdgeOff + p) * width
                const playing = pPlaying[p]
                const proj = pProj[p]
                const time = pTime[p]
                const pin = pPin[p]
                const c1 = pin === 1 ? 1 : 0
                const c2 = playing && pin === -1 ? -1 : 0
                const c4 = playing ? -1 : 0
                const storedCost = stored?.get(available[p].playerId) === slot ? -1 : 0
                const avoidCost = pAvoid[p] ? 0 : -1
                costs[base] = -R_UNIT2 + c1 * R_UNIT + c2
                costs[base + 1] = playing ? -proj : 0
                if (nCutoffs === 0) {
                    costs[base + 2] = c4 * R_C4_NO_CUTOFF + ord * R_UNIT2 + storedCost * R_UNIT + avoidCost
                    costs[base + 3] = -proj
                } else {
                    const hit0 = time <= cutoffs[0]
                    costs[base + 2] = c4 * R_C4_CUTOFF + (hit0 ? futureOptsByRow[optBase] * R_FLEX + flex : 0)
                    for (let c = 1; c < nCutoffs; c++) {
                        costs[base + 2 + c] = time <= cutoffs[c] ? futureOptsByRow[optBase + c] * R_FLEX + flex : 0
                    }
                    costs[base + 2 + nCutoffs] = ord * R_UNIT2 + storedCost * R_UNIT + avoidCost
                    costs[base + 3 + nCutoffs] = -proj
                }
            }
        }
    } else {
        costs.fill(0, 0, costLen)
        for (let r = 0; r < rowCount; r++) {
            const slot = sortedSlots[r]
            const mask = sMask[r]
            const flex = sFlex[r]
            const ord = sOrder[r]
            const optBase = r * nCutoffs
            const rowEdgeOff = r * nPlayers
            for (let p = 0; p < nPlayers; p++) {
                if ((pMask[p] & mask) === 0) continue
                validEdge[rowEdgeOff + p] = 1
                const base = (rowEdgeOff + p) * width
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
                costs[base + tail + 2] = pAvoid[p] ? 0 : -1
                costs[base + tail + 3] = -proj
            }
        }
    }

    const rpLen = (rowCount + 1) * width
    const cpLen = (columnCount + 1) * width
    const cLen = columnCount + 1
    if (poolRP.length < rpLen) poolRP = new Float64Array(rpLen + 64)
    const rowPotential = poolRP
    rowPotential.fill(0, 0, rpLen)
    if (poolCP.length < cpLen) poolCP = new Float64Array(cpLen + 64)
    const columnPotential = poolCP
    columnPotential.fill(0, 0, cpLen)
    if (poolDR.length < cpLen) poolDR = new Float64Array(cpLen + 64)
    const distanceRows = poolDR
    if (poolMatch.length < cLen) poolMatch = new Int32Array(cLen + 16)
    const matchedRow = poolMatch
    matchedRow.fill(0, 0, cLen)
    if (poolPrev.length < cLen) poolPrev = new Int32Array(cLen + 16)
    const previousColumn = poolPrev
    previousColumn.fill(0, 0, cLen)
    if (poolHasD.length < cLen) poolHasD = new Uint8Array(cLen + 16)
    const hasDistance = poolHasD
    if (poolVis.length < cLen) poolVis = new Uint8Array(cLen + 16)
    const visited = poolVis
    if (poolDelta.length < width) poolDelta = new Float64Array(width + 16)
    const deltaSnapshot = poolDelta

    // All unmatched dummy columns have identical zero cost and zero potential, so scanning one suffices.
    let usedDummies = 0
    for (let row = 1; row <= rowCount; row++) {
        const activeCols = nPlayers + usedDummies + 1
        matchedRow[0] = row
        hasDistance.fill(0, 0, activeCols + 1)
        visited.fill(0, 0, activeCols + 1)
        let column = 0
        do {
            visited[column] = 1
            const currentRow = matchedRow[column]
            const rpOff = currentRow * width
            const rp0 = rowPotential[rpOff]
            const rp1 = rowPotential[rpOff + 1]
            const edgeRowOff = (currentRow - 1) * nPlayers
            let deltaCol = -1
            let delta0 = 0
            let delta1 = 0
            let nextColumn = 0

            for (let candidate = 1; candidate <= nPlayers; candidate++) {
                if (visited[candidate]) continue
                const cpOff = candidate * width
                const edgeIdx = edgeRowOff + candidate - 1
                if (validEdge[edgeIdx]) {
                    const cOff = edgeIdx * width
                    const r0 = costs[cOff] - rp0 - columnPotential[cpOff]
                    if (!hasDistance[candidate]) {
                        distanceRows[cpOff] = r0
                        distanceRows[cpOff + 1] = costs[cOff + 1] - rp1 - columnPotential[cpOff + 1]
                        for (let k = 2; k < width; k++) {
                            distanceRows[cpOff + k] = costs[cOff + k] - rowPotential[rpOff + k] - columnPotential[cpOff + k]
                        }
                        hasDistance[candidate] = 1
                        previousColumn[candidate] = column
                    } else {
                        const d0 = r0 - distanceRows[cpOff]
                        if (d0 <= 0) {
                            const r1 = costs[cOff + 1] - rp1 - columnPotential[cpOff + 1]
                            if (d0 < 0) {
                                distanceRows[cpOff] = r0
                                distanceRows[cpOff + 1] = r1
                                for (let k = 2; k < width; k++) {
                                    distanceRows[cpOff + k] = costs[cOff + k] - rowPotential[rpOff + k] - columnPotential[cpOff + k]
                                }
                                previousColumn[candidate] = column
                            } else {
                                const d1 = r1 - distanceRows[cpOff + 1]
                                if (d1 < 0) {
                                    distanceRows[cpOff + 1] = r1
                                    for (let k = 2; k < width; k++) {
                                        distanceRows[cpOff + k] = costs[cOff + k] - rowPotential[rpOff + k] - columnPotential[cpOff + k]
                                    }
                                    previousColumn[candidate] = column
                                } else if (d1 === 0) {
                                    let better = false
                                    let k = 2
                                    for (; k < width; k++) {
                                        const rk = costs[cOff + k] - rowPotential[rpOff + k] - columnPotential[cpOff + k]
                                        const diff = rk - distanceRows[cpOff + k]
                                        if (diff !== 0) {
                                            if (diff < 0) {
                                                distanceRows[cpOff + k] = rk
                                                better = true
                                            }
                                            break
                                        }
                                    }
                                    if (better) {
                                        for (k = k + 1; k < width; k++) {
                                            distanceRows[cpOff + k] = costs[cOff + k] - rowPotential[rpOff + k] - columnPotential[cpOff + k]
                                        }
                                        previousColumn[candidate] = column
                                    }
                                }
                            }
                        }
                    }
                }
                if (hasDistance[candidate]) {
                    const cand0 = distanceRows[cpOff]
                    if (deltaCol === -1 || cand0 < delta0) {
                        deltaCol = candidate
                        delta0 = cand0
                        delta1 = distanceRows[cpOff + 1]
                        nextColumn = candidate
                    } else if (cand0 === delta0) {
                        const cand1 = distanceRows[cpOff + 1]
                        if (cand1 < delta1) {
                            deltaCol = candidate
                            delta1 = cand1
                            nextColumn = candidate
                        } else if (cand1 === delta1) {
                            const dOff = deltaCol * width
                            for (let k = 2; k < width; k++) {
                                const diff = distanceRows[cpOff + k] - distanceRows[dOff + k]
                                if (diff !== 0) {
                                    if (diff < 0) {
                                        deltaCol = candidate
                                        nextColumn = candidate
                                    }
                                    break
                                }
                            }
                        }
                    }
                }
            }

            for (let candidate = nPlayers + 1; candidate <= activeCols; candidate++) {
                if (visited[candidate]) continue
                const cpOff = candidate * width
                const r0 = -rp0 - columnPotential[cpOff]
                if (!hasDistance[candidate]) {
                    distanceRows[cpOff] = r0
                    distanceRows[cpOff + 1] = -rp1 - columnPotential[cpOff + 1]
                    for (let k = 2; k < width; k++) {
                        distanceRows[cpOff + k] = -rowPotential[rpOff + k] - columnPotential[cpOff + k]
                    }
                    hasDistance[candidate] = 1
                    previousColumn[candidate] = column
                } else {
                    const d0 = r0 - distanceRows[cpOff]
                    if (d0 <= 0) {
                        const r1 = -rp1 - columnPotential[cpOff + 1]
                        if (d0 < 0) {
                            distanceRows[cpOff] = r0
                            distanceRows[cpOff + 1] = r1
                            for (let k = 2; k < width; k++) {
                                distanceRows[cpOff + k] = -rowPotential[rpOff + k] - columnPotential[cpOff + k]
                            }
                            previousColumn[candidate] = column
                        } else {
                            const d1 = r1 - distanceRows[cpOff + 1]
                            if (d1 < 0) {
                                distanceRows[cpOff + 1] = r1
                                for (let k = 2; k < width; k++) {
                                    distanceRows[cpOff + k] = -rowPotential[rpOff + k] - columnPotential[cpOff + k]
                                }
                                previousColumn[candidate] = column
                            } else if (d1 === 0) {
                                let better = false
                                let k = 2
                                for (; k < width; k++) {
                                    const rk = -rowPotential[rpOff + k] - columnPotential[cpOff + k]
                                    const diff = rk - distanceRows[cpOff + k]
                                    if (diff !== 0) {
                                        if (diff < 0) {
                                            distanceRows[cpOff + k] = rk
                                            better = true
                                        }
                                        break
                                    }
                                }
                                if (better) {
                                    for (k = k + 1; k < width; k++) {
                                        distanceRows[cpOff + k] = -rowPotential[rpOff + k] - columnPotential[cpOff + k]
                                    }
                                    previousColumn[candidate] = column
                                }
                            }
                        }
                    }
                }
                const cand0 = distanceRows[cpOff]
                if (deltaCol === -1 || cand0 < delta0) {
                    deltaCol = candidate
                    delta0 = cand0
                    delta1 = distanceRows[cpOff + 1]
                    nextColumn = candidate
                } else if (cand0 === delta0) {
                    const cand1 = distanceRows[cpOff + 1]
                    if (cand1 < delta1) {
                        deltaCol = candidate
                        delta1 = cand1
                        nextColumn = candidate
                    } else if (cand1 === delta1) {
                        const dOff = deltaCol * width
                        for (let k = 2; k < width; k++) {
                            const diff = distanceRows[cpOff + k] - distanceRows[dOff + k]
                            if (diff !== 0) {
                                if (diff < 0) {
                                    deltaCol = candidate
                                    nextColumn = candidate
                                }
                                break
                            }
                        }
                    }
                }
            }

            if (deltaCol === -1) throw new Error('No lineup assignment is available')
            const dOff = deltaCol * width
            let allZero = true
            for (let k = 0; k < width; k++) {
                const dk = distanceRows[dOff + k]
                deltaSnapshot[k] = dk
                if (dk !== 0) allZero = false
            }

            if (!allZero) {
                for (let candidate = 0; candidate <= activeCols; candidate++) {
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
        if (column === activeCols) usedDummies++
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
