"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.chooseBestAssignments = chooseBestAssignments;
const lineupSlots_1 = require("../positions/lineupSlots");
let posBit = null;
let slotMaskMap = null;
function ensureSlotTables() {
    if (slotMaskMap)
        return slotMaskMap;
    const bits = new Map();
    const masks = {};
    for (const [slot, positions] of Object.entries(lineupSlots_1.LINEUP_SLOT_ALLOWED_POSITIONS)) {
        // G and F need distinct bits: eligibility for a flexible slot does not imply a specific position.
        let mask = 0;
        for (const position of positions) {
            let bit = bits.get(position);
            if (bit === undefined) {
                bit = 1 << bits.size;
                bits.set(position, bit);
            }
            mask |= bit;
        }
        masks[slot] = mask;
    }
    posBit = bits;
    slotMaskMap = masks;
    return masks;
}
function positionMask(positions) {
    const bits = posBit;
    let mask = 0;
    for (let i = 0; i < positions.length; i++)
        mask |= bits.get(positions[i]) ?? 0;
    return mask;
}
let poolCols = 0;
let poolRows = 0;
let poolAvail = 0;
let rowPotPool = null;
let colPotPool = null;
let distPool = null;
let hasDistPool = null;
let visitedPool = null;
let matchedRowPool = null;
let prevColPool = null;
let slotMaskPool = null;
let w0Pool = null;
let w1Pool = null;
let w2Pool = null;
let w3Pool = null;
let playerMaskPool = null;
function ensurePool(rows, cols, avail) {
    if (rows > poolRows) {
        poolRows = rows + 8;
        rowPotPool = new Float64Array((poolRows + 1) * 4);
        slotMaskPool = new Uint8Array(poolRows);
    }
    if (cols > poolCols) {
        poolCols = cols + 16;
        colPotPool = new Float64Array((poolCols + 1) * 4);
        distPool = new Float64Array((poolCols + 1) * 4);
        hasDistPool = new Uint8Array(poolCols + 1);
        visitedPool = new Uint8Array(poolCols + 1);
        matchedRowPool = new Int32Array(poolCols + 1);
        prevColPool = new Int32Array(poolCols + 1);
    }
    if (avail > poolAvail) {
        poolAvail = avail + 16;
        w0Pool = new Float64Array(poolAvail);
        w1Pool = new Float64Array(poolAvail);
        w2Pool = new Float64Array(poolAvail);
        w3Pool = new Float64Array(poolAvail);
        playerMaskPool = new Uint8Array(poolAvail);
    }
}
function chooseBestAssignments(slots, players, hasGame, objective = 'filled') {
    const rowCount = slots.length;
    if (rowCount === 0)
        return [];
    const isFilled = objective === 'filled';
    const available = [];
    for (let i = 0; i < players.length; i++) {
        const player = players[i];
        if (isFilled || (!player.avoidInLineup && hasGame(player)))
            available.push(player);
    }
    const availCount = available.length;
    if (availCount === 0)
        return [];
    const slotMaskTable = ensureSlotTables();
    const columnCount = availCount + rowCount;
    ensurePool(rowCount, columnCount, availCount);
    const w0 = w0Pool;
    const w1 = w1Pool;
    const w2 = w2Pool;
    const w3 = w3Pool;
    const playerMasks = playerMaskPool;
    for (let i = 0; i < availCount; i++) {
        const player = available[i];
        playerMasks[i] = positionMask(player.eligiblePositions);
        // Quantize to exact safe integers so Float64 dual potentials never drift past exact zero checks.
        const proj = Number.isFinite(player.projected) ? player.projected : 0;
        const quantized = Math.round(Math.min(Math.max(proj, -1e8), 1e8) * 1e4);
        if (isFilled) {
            w0[i] = -1;
            w1[i] = player.avoidInLineup ? 0 : -1;
            w2[i] = hasGame(player) ? -1 : 0;
            w3[i] = -quantized;
        }
        else {
            w0[i] = -quantized;
            w1[i] = -1;
            w2[i] = 0;
            w3[i] = 0;
        }
    }
    const slotMasks = slotMaskPool;
    for (let r = 0; r < rowCount; r++)
        slotMasks[r] = slotMaskTable[slots[r]] ?? 0;
    const rowPot = rowPotPool;
    const colPot = colPotPool;
    const dist = distPool;
    const hasDist = hasDistPool;
    const visited = visitedPool;
    const matchedRow = matchedRowPool;
    const prevCol = prevColPool;
    rowPot.fill(0, 0, (rowCount + 1) * 4);
    colPot.fill(0, 0, (columnCount + 1) * 4);
    matchedRow.fill(0, 0, columnCount + 1);
    prevCol.fill(0, 0, columnCount + 1);
    for (let row = 1; row <= rowCount; row++) {
        matchedRow[0] = row;
        hasDist.fill(0, 0, columnCount + 1);
        visited.fill(0, 0, columnCount + 1);
        let column = 0;
        do {
            visited[column] = 1;
            const currentRow = matchedRow[column];
            const rpOff = currentRow * 4;
            const rp0 = rowPot[rpOff], rp1 = rowPot[rpOff + 1], rp2 = rowPot[rpOff + 2], rp3 = rowPot[rpOff + 3];
            const sMask = slotMasks[currentRow - 1];
            let hasDelta = false;
            let d0 = 0, d1 = 0, d2 = 0, d3 = 0;
            let nextColumn = 0;
            for (let candidate = 1; candidate <= columnCount; candidate++) {
                if (visited[candidate])
                    continue;
                const cpOff = candidate * 4;
                let eligible = true;
                let c0 = 0, c1 = 0, c2 = 0, c3 = 0;
                if (candidate <= availCount) {
                    const idx = candidate - 1;
                    if ((playerMasks[idx] & sMask) === 0) {
                        eligible = false;
                    }
                    else {
                        c0 = w0[idx];
                        c1 = w1[idx];
                        c2 = w2[idx];
                        c3 = w3[idx];
                    }
                }
                if (eligible) {
                    const r0 = c0 - rp0 - colPot[cpOff];
                    const r1 = c1 - rp1 - colPot[cpOff + 1];
                    const r2 = c2 - rp2 - colPot[cpOff + 2];
                    const r3 = c3 - rp3 - colPot[cpOff + 3];
                    if (!hasDist[candidate] || (r0 - dist[cpOff] || r1 - dist[cpOff + 1] || r2 - dist[cpOff + 2] || r3 - dist[cpOff + 3]) < 0) {
                        dist[cpOff] = r0;
                        dist[cpOff + 1] = r1;
                        dist[cpOff + 2] = r2;
                        dist[cpOff + 3] = r3;
                        hasDist[candidate] = 1;
                        prevCol[candidate] = column;
                    }
                }
                if (hasDist[candidate]) {
                    const cd0 = dist[cpOff], cd1 = dist[cpOff + 1], cd2 = dist[cpOff + 2], cd3 = dist[cpOff + 3];
                    if (!hasDelta || (cd0 - d0 || cd1 - d1 || cd2 - d2 || cd3 - d3) < 0) {
                        hasDelta = true;
                        d0 = cd0;
                        d1 = cd1;
                        d2 = cd2;
                        d3 = cd3;
                        nextColumn = candidate;
                    }
                }
            }
            if (!hasDelta)
                throw new Error('No lineup assignment is available');
            if (d0 !== 0 || d1 !== 0 || d2 !== 0 || d3 !== 0) {
                for (let candidate = 0; candidate <= columnCount; candidate++) {
                    const cpOff = candidate * 4;
                    if (visited[candidate]) {
                        const mrOff = matchedRow[candidate] * 4;
                        rowPot[mrOff] += d0;
                        rowPot[mrOff + 1] += d1;
                        rowPot[mrOff + 2] += d2;
                        rowPot[mrOff + 3] += d3;
                        colPot[cpOff] -= d0;
                        colPot[cpOff + 1] -= d1;
                        colPot[cpOff + 2] -= d2;
                        colPot[cpOff + 3] -= d3;
                    }
                    else if (hasDist[candidate]) {
                        dist[cpOff] -= d0;
                        dist[cpOff + 1] -= d1;
                        dist[cpOff + 2] -= d2;
                        dist[cpOff + 3] -= d3;
                    }
                }
            }
            column = nextColumn;
        } while (matchedRow[column] !== 0);
        do {
            const previous = prevCol[column];
            matchedRow[column] = matchedRow[previous];
            column = previous;
        } while (column !== 0);
    }
    const result = [];
    for (let column = 1; column <= availCount; column++) {
        const row = matchedRow[column];
        if (row > 0)
            result.push({ playerId: available[column - 1].playerId, slotType: slots[row - 1] });
    }
    return result;
}
