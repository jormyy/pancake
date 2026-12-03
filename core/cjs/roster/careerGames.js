"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.careerRegularSeasonGames = careerRegularSeasonGames;
exports.careerFirstSeasonYear = careerFirstSeasonYear;
exports.careerGamesBase = careerGamesBase;
function gamesIndex(category) {
    const names = category.names;
    if (Array.isArray(names)) {
        const index = names.indexOf('gamesPlayed');
        if (index >= 0)
            return index;
    }
    const labels = category.labels;
    return Array.isArray(labels) ? labels.indexOf('GP') : -1;
}
function gamesNumber(raw) {
    if (typeof raw === 'number')
        return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
    if (typeof raw !== 'string' || raw.length === 0)
        return null;
    for (let i = 0; i < raw.length; i++) {
        const c = raw.charCodeAt(i);
        if (c < 48 || c > 57)
            return null;
    }
    const games = Number(raw);
    return Number.isSafeInteger(games) ? games : null;
}
function findSeasonFilter(payload) {
    if (!payload || typeof payload !== 'object')
        return null;
    const source = payload;
    const filters = source.filters;
    if (!Array.isArray(filters))
        return null;
    if (source.categories !== undefined && !Array.isArray(source.categories))
        return null;
    let isNba = false;
    let hasSeason = false;
    let seasonValue;
    for (let i = 0; i < filters.length; i++) {
        const f = filters[i];
        if (!f)
            continue;
        if (f.name === 'league' && f.value === 'nba')
            isNba = true;
        else if (!hasSeason && f.name === 'seasontype') {
            hasSeason = true;
            seasonValue = f.value;
        }
    }
    return isNba ? { source, seasonValue, hasSeason } : null;
}
function careerRegularSeasonGames(payload, yearsExp = null) {
    const parsed = findSeasonFilter(payload);
    if (!parsed)
        return null;
    const { source, hasSeason, seasonValue } = parsed;
    if (!hasSeason && source.filters.length === 1 && !source.categories?.length && yearsExp === 0)
        return 0;
    if (seasonValue !== '2')
        return null;
    const categories = source.categories;
    if (!categories)
        return null;
    for (let i = 0; i < categories.length; i++) {
        const category = categories[i];
        if (!category)
            continue;
        const index = gamesIndex(category);
        if (index < 0)
            continue;
        return Array.isArray(category.totals) ? gamesNumber(category.totals[index]) : null;
    }
    return null;
}
function careerFirstSeasonYear(payload) {
    const parsed = findSeasonFilter(payload);
    if (!parsed || parsed.seasonValue !== '2')
        return null;
    const categories = parsed.source.categories;
    if (!categories)
        return null;
    let minYear = Infinity;
    for (let i = 0; i < categories.length; i++) {
        const category = categories[i];
        if (!category || !Array.isArray(category.statistics))
            continue;
        const index = gamesIndex(category);
        if (index < 0)
            continue;
        const stats = category.statistics;
        for (let j = 0; j < stats.length; j++) {
            const row = stats[j];
            const year = row?.season?.year;
            if (typeof year === 'number' && year > 1946 && year < minYear && Number.isInteger(year)) {
                const games = Array.isArray(row?.stats) ? gamesNumber(row.stats[index]) : null;
                if (games !== null && games > 0)
                    minYear = year;
            }
        }
    }
    return minYear < Infinity ? minYear : null;
}
const TOTAL_SUFFIX_RE = /\bTotals?$/i;
function careerGamesBase(payload, completedSeason) {
    if (!Number.isInteger(completedSeason) || completedSeason < 1946)
        return null;
    const parsed = findSeasonFilter(payload);
    if (!parsed || parsed.seasonValue !== '2')
        return null;
    const categories = parsed.source.categories;
    if (!categories)
        return null;
    for (let i = 0; i < categories.length; i++) {
        const category = categories[i];
        if (!category)
            continue;
        const index = gamesIndex(category);
        if (index < 0 || !Array.isArray(category.statistics) || category.statistics.length === 0)
            continue;
        const seasons = new Map();
        const stats = category.statistics;
        for (let j = 0; j < stats.length; j++) {
            const row = stats[j];
            const year = row?.season?.year;
            if (typeof year !== 'number' || !Number.isInteger(year) || year <= 1946)
                return null;
            const games = Array.isArray(row.stats) ? gamesNumber(row.stats[index]) : null;
            if (games === null) {
                if (year > completedSeason)
                    continue;
                return null;
            }
            let season = seasons.get(year);
            if (!season) {
                season = { parts: 0, total: null };
                seasons.set(year, season);
            }
            const dn = row.displayName;
            if (dn && TOTAL_SUFFIX_RE.test(dn)) {
                if (season.total !== null && season.total !== games)
                    return null;
                season.total = games;
            }
            else {
                season.parts += games;
            }
        }
        let base = 0;
        let total = 0;
        for (const [year, season] of seasons) {
            if (season.total !== null && season.parts > 0 && season.total !== season.parts)
                return null;
            const games = season.total ?? season.parts;
            total += games;
            if (year <= completedSeason)
                base += games;
        }
        const reported = Array.isArray(category.totals) ? gamesNumber(category.totals[index]) : null;
        if (reported !== null && Math.abs(reported - total) > 1)
            return null;
        return Number.isSafeInteger(base) && base <= 2147483647 ? base : null;
    }
    return null;
}
