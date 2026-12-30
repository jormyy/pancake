"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.periodBreakPeriod = periodBreakPeriod;
exports.isPeriodBreakStatus = isPeriodBreakStatus;
exports.hasPeriodLabel = hasPeriodLabel;
exports.isPausedClockStatusText = isPausedClockStatusText;
exports.gameAvailable = gameAvailable;
exports.gamePhase = gamePhase;
const UNAVAILABLE_TEXT = /postpon|cancel|suspend|(^|[^a-z])ppd([^a-z]|$)/i;
const PERIOD_LABEL = /\b(?:Q[1-4]|[1-4](?:st|nd|rd|th)(?:\s+(?:qtr|quarter|period))?|(?:\d+)?OT(?:\d+)?|\d+(?:st|nd|rd|th)\s+overtime|overtime)\b/i;
const PAUSED_STATUS_TEXT = /\b(?:delay(?:ed)?|awaiting|pending)\b/i;
function periodBreakPeriod(text) {
    const trimmed = text?.trim() ?? '';
    if (!trimmed)
        return null;
    if (/^half(?:time)?$/i.test(trimmed))
        return 2;
    const qCode = /^end(?:\s+of)?\s+q([1-4])$/i.exec(trimmed);
    if (qCode)
        return Number(qCode[1]);
    const qWord = /^end(?:\s+of)?\s+([1-4])(?:st|nd|rd|th)(?:\s+(?:qtr|quarter|period))?$/i.exec(trimmed);
    if (qWord)
        return Number(qWord[1]);
    const ot = /^end(?:\s+of)?\s+(?:(\d+)?ot(\d+)?|(\d+)(?:st|nd|rd|th)\s+(?:ot|overtime)|overtime)$/i.exec(trimmed);
    if (ot) {
        if (ot[1] && ot[2])
            return null;
        const count = Number(ot[1] ?? ot[2] ?? ot[3] ?? 1);
        if (!Number.isInteger(count) || count < 1)
            return null;
        return 4 + count;
    }
    return null;
}
function isPeriodBreakStatus(text) {
    return periodBreakPeriod(text) !== null;
}
function hasPeriodLabel(text) {
    return PERIOD_LABEL.test(text ?? '');
}
function isPausedClockStatusText(text) {
    const trimmed = text?.trim() ?? '';
    return isPeriodBreakStatus(trimmed) || PAUSED_STATUS_TEXT.test(trimmed) || /(?:^|\s)0:00(?:\.0+)?(?=\s|$)/.test(trimmed);
}
function gameAvailable(game) {
    return (game.status === 'Scheduled' || game.status === 'InProgress' || game.status === 'Final')
        && !UNAVAILABLE_TEXT.test(game.game_status_text ?? '');
}
function gamePhase(game) {
    if (!gameAvailable(game))
        return 'unavailable';
    if (game.status === 'Scheduled')
        return 'upcoming';
    if (game.status === 'InProgress')
        return 'live';
    return game.stats_synced_at === null ? 'finalPending' : 'settled';
}
