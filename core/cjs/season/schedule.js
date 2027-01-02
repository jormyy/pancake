"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.seasonYearForGameDate = seasonYearForGameDate;
exports.normalizedScheduleTimestamp = normalizedScheduleTimestamp;
exports.etDateKey = etDateKey;
exports.seasonEndYearFromScheduleLabel = seasonEndYearFromScheduleLabel;
exports.assertScheduleFresh = assertScheduleFresh;
exports.buildSeasonWeekRows = buildSeasonWeekRows;
exports.fantasyCalendar = fantasyCalendar;
exports.completeSeasonSchedule = completeSeasonSchedule;
exports.buildScheduleSyncPlan = buildScheduleSyncPlan;
exports.playoffFit = playoffFit;
const gameId_1 = require("./gameId");
function seasonYearForGameDate(gameDate) {
    const [yearText, monthText] = gameDate.split('-');
    const year = Number(yearText);
    const month = Number(monthText);
    if (!Number.isInteger(year) || !Number.isInteger(month)) {
        throw new Error(`Could not derive season year from game date: ${gameDate}`);
    }
    return month >= 10 ? year + 1 : year;
}
function normalizedScheduleTimestamp(value) {
    if (!value)
        return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime()))
        return null;
    return date.toISOString();
}
let etDateKeyFormatter = null;
function etDateKey(now = new Date()) {
    etDateKeyFormatter ??= new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    });
    return etDateKeyFormatter.format(now);
}
function seasonEndYearFromScheduleLabel(label) {
    const match = label?.match(/^(\d{4})-(\d{2}|\d{4})$/);
    if (!match)
        return null;
    const startYear = Number(match[1]);
    const endText = match[2];
    if (endText.length === 4)
        return Number(endText);
    const century = Math.floor(startYear / 100) * 100;
    const sameCenturyEnd = century + Number(endText);
    return sameCenturyEnd <= startYear ? sameCenturyEnd + 100 : sameCenturyEnd;
}
function assertScheduleFresh(regularSeason, seasonYear, now = new Date()) {
    const sourceSeasonYear = seasonEndYearFromScheduleLabel(regularSeason[0]?.scheduleSeasonYear);
    if (sourceSeasonYear != null && sourceSeasonYear !== seasonYear) {
        throw new Error(`NBA schedule season label ${regularSeason[0]?.scheduleSeasonYear} does not match game dates for season ${seasonYear}`);
    }
    let latestGameDate = '';
    for (let i = 0; i < regularSeason.length; i++) {
        const d = regularSeason[i].gameDate;
        if (d > latestGameDate)
            latestGameDate = d;
    }
    const today = etDateKey(now);
    if (latestGameDate && latestGameDate < today) {
        const month = Number(today.slice(5, 7));
        if (month >= 4 && month <= 8)
            return 'offseason-stale';
        throw new Error(`NBA schedule payload is stale; latest regular-season game ${latestGameDate} is before ${today}`);
    }
    return 'fresh';
}
function buildSeasonWeekRows(games, seasonYear) {
    const starts = [];
    const ends = [];
    for (let i = 0; i < games.length; i++) {
        const game = games[i];
        const w = game.week_number;
        if (!w)
            continue;
        const d = game.game_date;
        const s = starts[w];
        if (s === undefined) {
            starts[w] = d;
            ends[w] = d;
        }
        else {
            if (d < s)
                starts[w] = d;
            if (d > ends[w])
                ends[w] = d;
        }
    }
    const result = [];
    for (let w = 1; w < starts.length; w++) {
        const start = starts[w];
        if (start !== undefined) {
            result.push({
                season_year: seasonYear,
                week_number: w,
                week_start: start,
                week_end: ends[w],
            });
        }
    }
    return result;
}
function isoDateOrdinal(date) {
    const y = (date.charCodeAt(0) - 48) * 1000 + (date.charCodeAt(1) - 48) * 100 + (date.charCodeAt(2) - 48) * 10 + (date.charCodeAt(3) - 48);
    const m = (date.charCodeAt(5) - 48) * 10 + (date.charCodeAt(6) - 48);
    const d = (date.charCodeAt(8) - 48) * 10 + (date.charCodeAt(9) - 48);
    const yr = m <= 2 ? y - 1 : y;
    const era = Math.floor(yr / 400);
    const yoe = yr - era * 400;
    const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
}
function fantasyCalendar(dates) {
    const ordered = [...new Set(dates)].sort();
    const n = ordered.length;
    if (n === 0)
        return [];
    const ordinals = new Int32Array(n);
    for (let i = 0; i < n; i++)
        ordinals[i] = isoDateOrdinal(ordered[i]);
    const opening = ordinals[0];
    const dow = ((opening + 4) % 7 + 7) % 7;
    const monday = opening - (dow + 6) % 7;
    let postBreakWeek = Infinity;
    let breakCount = 0;
    for (let i = 1; i < n; i++) {
        if (ordinals[i] - ordinals[i - 1] >= 5) {
            const wCur = Math.floor((ordinals[i] - monday) / 7) + 1;
            const wPrev = Math.floor((ordinals[i - 1] - monday) / 7) + 1;
            if (wCur === wPrev + 1) {
                breakCount++;
                if (breakCount > 1)
                    throw new Error('The complete schedule has multiple long breaks; verify the calendar before publication');
                postBreakWeek = wCur;
            }
        }
    }
    const starts = [];
    const ends = [];
    for (let i = 0; i < n; i++) {
        const w0 = Math.floor((ordinals[i] - monday) / 7) + 1;
        const w = w0 >= postBreakWeek ? w0 - 1 : w0;
        const d = ordered[i];
        if (starts[w] === undefined) {
            starts[w] = d;
            ends[w] = d;
        }
        else {
            if (d < starts[w])
                starts[w] = d;
            if (d > ends[w])
                ends[w] = d;
        }
    }
    const result = [];
    for (let w = 1; w < starts.length; w++) {
        if (starts[w] !== undefined)
            result.push({ week_number: w, week_start: starts[w], week_end: ends[w] });
    }
    return result;
}
function completeSeasonSchedule(games) {
    if (games.length < 1230)
        return false;
    const appearances = new Map();
    let minDate = games[0].gameDate;
    let maxDate = minDate;
    for (let i = 0; i < games.length; i++) {
        const game = games[i];
        appearances.set(game.homeTeam, (appearances.get(game.homeTeam) ?? 0) + 1);
        appearances.set(game.awayTeam, (appearances.get(game.awayTeam) ?? 0) + 1);
        if (game.gameDate < minDate)
            minDate = game.gameDate;
        if (game.gameDate > maxDate)
            maxDate = game.gameDate;
    }
    if (appearances.size !== 30 || minDate.slice(5, 7) !== '10' || maxDate.slice(5, 7) !== '04')
        return false;
    for (const count of appearances.values())
        if (count < 82)
            return false;
    return true;
}
function buildScheduleSyncPlan(raw, now = new Date(), completeSnapshot = false) {
    const regularSeason = raw.filter((game) => (0, gameId_1.isRegularSeasonGameId)(game.gameId));
    const seasonStart = regularSeason.map((game) => game.gameDate).sort()[0] ?? null;
    if (!seasonStart) {
        return { regularSeason, seasonStart: null, seasonYear: null, rows: [], weeks: [] };
    }
    const seasonYear = seasonYearForGameDate(seasonStart);
    if (assertScheduleFresh(regularSeason, seasonYear, now) === 'offseason-stale') {
        return { regularSeason, seasonStart, seasonYear, rows: [], weeks: [], offseasonStale: true };
    }
    const complete = completeSeasonSchedule(regularSeason);
    const calendar = complete ? fantasyCalendar(regularSeason.map((game) => game.gameDate)) : [];
    const updatedAt = now.toISOString();
    const rows = regularSeason
        .filter((game) => game.homeTeam && game.awayTeam)
        .map((game) => ({
        nba_game_id: game.gameId,
        season_year: seasonYear,
        game_date: game.gameDate,
        home_team: game.homeTeam,
        away_team: game.awayTeam,
        status: game.status,
        ...(game.statusText == null ? {} : { game_status_text: game.statusText }),
        started_at: normalizedScheduleTimestamp(game.startedAt),
        game_time: normalizedScheduleTimestamp(game.startedAt),
        ended_at: null,
        week_number: calendar.find((week) => week.week_start <= game.gameDate && week.week_end >= game.gameDate)?.week_number ?? game.weekNumber ?? 1,
        schedule_complete: complete && completeSnapshot,
        updated_at: updatedAt,
    }));
    return {
        regularSeason,
        seasonStart,
        seasonYear,
        rows,
        weeks: buildSeasonWeekRows(rows, seasonYear),
    };
}
function playoffFit(weeks, start, rounds) {
    const lastAvailableWeek = weeks.length ? Math.max(...weeks) : null;
    const requiredWeeks = rounds.reduce((sum, length) => sum + length, 0);
    const endWeek = start + requiredWeeks - 1;
    if (lastAvailableWeek == null)
        return { status: 'calendar-unpublished', lastAvailableWeek, requiredWeeks, endWeek };
    if (!Number.isSafeInteger(start) || start < 1 || rounds.length === 0 || rounds.some(length => !Number.isSafeInteger(length) || length < 1)) {
        return { status: 'invalid-settings', lastAvailableWeek, requiredWeeks, endWeek };
    }
    const complete = Array.from({ length: Math.min(endWeek, lastAvailableWeek) }, (_, index) => index + 1).every(week => weeks.includes(week));
    return { status: endWeek <= lastAvailableWeek && complete ? 'fit' : 'does-not-fit', lastAvailableWeek, requiredWeeks, endWeek };
}
