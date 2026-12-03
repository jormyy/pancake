"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.calculateFantasyPoints = calculateFantasyPoints;
exports.roundFantasyPoints = roundFantasyPoints;
exports.snakeToStatLine = snakeToStatLine;
const POW10 = [1n, 10n, 100n, 1000n, 10000n, 100000n, 1000000n];
function pow10(n) {
    return n < POW10.length ? POW10[n] : 10n ** BigInt(n);
}
function toCents(v) {
    const scaled = v * 100;
    const rounded = Math.round(scaled);
    return Math.abs(scaled - rounded) < 1e-9 && Math.abs(rounded) <= 1e7 ? rounded : NaN;
}
function fastTerm(amount, weight) {
    const w = weight ?? 0;
    if (!Number.isFinite(amount) || !Number.isFinite(w))
        return NaN;
    if (amount === 0 || w === 0)
        return 0;
    if (Number.isInteger(amount) && Math.abs(amount) <= 1e5) {
        const wc = toCents(w);
        if (!Number.isNaN(wc))
            return amount * wc;
    }
    return Infinity;
}
function calculateFantasyPoints(stats, settings) {
    if (stats.didNotPlay)
        return 0;
    let cents = 0;
    let t;
    t = fastTerm(stats.points, settings.points);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.rebounds, settings.rebounds);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.assists, settings.assists);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.steals, settings.steals);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.blocks, settings.blocks);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.turnovers, settings.turnovers);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.threePointersMade, settings.three_pointers_made);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.fieldGoalsMade, settings.field_goals_made);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.fieldGoalsAttempted, settings.field_goals_attempted);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.freeThrowsMade, settings.free_throws_made);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.freeThrowsAttempted, settings.free_throws_attempted);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.doubleDouble ? 1 : 0, settings.double_double);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    t = fastTerm(stats.tripleDouble ? 1 : 0, settings.triple_double);
    if (!Number.isFinite(t))
        return Number.isNaN(t) ? NaN : calculateFantasyPointsExact(stats, settings);
    cents += t;
    return cents / 100;
}
function calculateFantasyPointsExact(stats, settings) {
    const terms = [
        [stats.points, settings.points], [stats.rebounds, settings.rebounds],
        [stats.assists, settings.assists], [stats.steals, settings.steals],
        [stats.blocks, settings.blocks], [stats.turnovers, settings.turnovers],
        [stats.threePointersMade, settings.three_pointers_made],
        [stats.fieldGoalsMade, settings.field_goals_made], [stats.fieldGoalsAttempted, settings.field_goals_attempted],
        [stats.freeThrowsMade, settings.free_throws_made], [stats.freeThrowsAttempted, settings.free_throws_attempted],
        [stats.doubleDouble ? 1 : 0, settings.double_double], [stats.tripleDouble ? 1 : 0, settings.triple_double],
    ];
    const products = [];
    let scale = 2;
    for (let i = 0; i < terms.length; i++) {
        const amount = terms[i][0];
        const weight = terms[i][1] ?? 0;
        if (!Number.isFinite(amount) || !Number.isFinite(weight))
            return NaN;
        if (!amount || !weight)
            continue;
        const [left, leftScale] = decimalValue(amount);
        const [right, rightScale] = decimalValue(weight);
        const digits = leftScale + rightScale;
        if (digits > scale)
            scale = digits;
        products.push([left * right, digits]);
    }
    let total = 0n;
    for (let i = 0; i < products.length; i++) {
        total += products[i][0] * pow10(scale - products[i][1]);
    }
    const divisor = pow10(scale - 2);
    const sign = total < 0n ? -1n : 1n;
    return Number(sign * ((total * sign + divisor / 2n) / divisor)) / 100;
}
const decimalCache = new Map();
function decimalValue(value) {
    const cached = decimalCache.get(value);
    if (cached)
        return cached;
    const [coefficient, exponent = '0'] = value.toString().split('e');
    const parsed = [BigInt(coefficient.replace('.', '')), (coefficient.split('.')[1]?.length ?? 0) - Number(exponent)];
    if (decimalCache.size >= 4096)
        decimalCache.clear();
    decimalCache.set(value, parsed);
    return parsed;
}
function roundFantasyPoints(value) {
    const sign = Math.sign(value) || 1;
    const [coefficient, exponent = '0'] = Math.abs(value).toString().split('e');
    const shifted = Number(`${coefficient}e${Number(exponent) + 2}`);
    return sign * Number(`${Math.round(shifted)}e-2`);
}
function snakeToStatLine(row) {
    return {
        points: row.points ?? 0,
        rebounds: row.rebounds ?? 0,
        assists: row.assists ?? 0,
        steals: row.steals ?? 0,
        blocks: row.blocks ?? 0,
        turnovers: row.turnovers ?? 0,
        threePointersMade: row.three_pointers_made ?? 0,
        fieldGoalsMade: row.field_goals_made ?? 0,
        fieldGoalsAttempted: row.field_goals_attempted ?? 0,
        freeThrowsMade: row.free_throws_made ?? 0,
        freeThrowsAttempted: row.free_throws_attempted ?? 0,
        doubleDouble: row.double_double ?? false,
        tripleDouble: row.triple_double ?? false,
        didNotPlay: row.did_not_play ?? false,
    };
}
