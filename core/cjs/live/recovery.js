"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PAST_TIP_LIMIT_MS = void 0;
exports.recentlyTipped = recentlyTipped;
exports.nextLiveRecovery = nextLiveRecovery;
const phase_1 = require("./phase");
/** A game still "Scheduled" this long after tip-off was postponed or lost its status. */
exports.PAST_TIP_LIMIT_MS = 6 * 60 * 60_000;
/** Past tip-off, and recent enough to be under way while its status catches up. */
function recentlyTipped(gameTime, now) {
    const tip = Date.parse(gameTime ?? '');
    return tip <= now && now - tip < exports.PAST_TIP_LIMIT_MS;
}
function nextLiveRecovery(games, now, publicLive) {
    const interval = publicLive ? 600000 : 20000;
    const scheduled = games.filter(game => (0, phase_1.gamePhase)(game) === 'upcoming');
    if (games.some(game => ['live', 'finalPending'].includes((0, phase_1.gamePhase)(game))) || scheduled.some(game => recentlyTipped(game.game_time, now)))
        return interval;
    const times = scheduled.map(game => Date.parse(game.game_time ?? '')).filter(time => Number.isFinite(time) && time > now);
    if (times.length)
        return Math.min(Math.min(...times) - now, 2_147_483_647);
    return scheduled.some(game => !Number.isFinite(Date.parse(game.game_time ?? ''))) ? interval : null;
}
