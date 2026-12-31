"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isValidLiveLine = isValidLiveLine;
exports.liveLineStats = liveLineStats;
function isDigits(s) {
    if (typeof s !== 'string' || s.length === 0)
        return false;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 48 || c > 57)
            return false;
    }
    return true;
}
function isValidLiveLine(row) {
    if (row.length !== 15 || !isDigits(row[0]))
        return false;
    for (let i = 1; i < 13; i++) {
        const v = row[i];
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 2147483647)
            return false;
    }
    const minutes = row[13];
    if (minutes !== null && (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0 || minutes > 2147483647))
        return false;
    const dnp = row[14];
    return dnp === 0 || dnp === 1;
}
function liveLineStats(row) {
    if (!isValidLiveLine(row))
        return null;
    const dnp = row[14];
    const pts = row[1], reb = row[2], ast = row[3], stl = row[4], blk = row[5];
    const doubles = (pts >= 10 ? 1 : 0) + (reb >= 10 ? 1 : 0) + (ast >= 10 ? 1 : 0) + (stl >= 10 ? 1 : 0) + (blk >= 10 ? 1 : 0);
    return {
        points: pts, rebounds: reb, assists: ast, steals: stl, blocks: blk, turnovers: row[6],
        threePointersMade: row[7], fieldGoalsMade: row[8], fieldGoalsAttempted: row[9],
        freeThrowsMade: row[10], freeThrowsAttempted: row[11],
        fouls: row[12], minutesPlayed: row[13], didNotPlay: dnp === 1,
        doubleDouble: doubles >= 2, tripleDouble: doubles >= 3,
    };
}
