"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.liveLineStats = void 0;
exports.overlayLiveScores = overlayLiveScores;
const formula_1 = require("../scoring/formula");
const codec_1 = require("./codec");
const phase_1 = require("./phase");
var codec_2 = require("./codec");
Object.defineProperty(exports, "liveLineStats", { enumerable: true, get: function () { return codec_2.liveLineStats; } });
const ZERO_CLOCK_RE = /^PT(?:0+M)?0+(?:\.0+)?S$/;
function indexPlayers(players) {
    const map = new Map();
    for (let i = 0; i < players.length; i++) {
        const row = players[i];
        const id = row[0];
        map.set(id, map.has(id) ? null : row);
    }
    return map;
}
function addTeamEntry(map, key, entry) {
    let list = map.get(key);
    if (!list) {
        list = [];
        map.set(key, list);
    }
    list.push(entry);
}
function overlayLiveScores(saved, snapshot, settings, now) {
    const mode = snapshot?.mode ?? 'public';
    const maxUpdatedAt = now + 5000;
    const usable = snapshot?.version === 1 && Number.isFinite(snapshot.capturedAt)
        && snapshot.capturedAt <= maxUpdatedAt && now - snapshot.capturedAt <= 120000;
    const stats = {};
    const onCourt = new Set();
    const sources = {};
    let delayed = false;
    let byNbaId = null;
    let byDateTeam = null;
    let byDateTeamNullNbaId = null;
    let entries = null;
    let hasLiveGame = false;
    if (usable && mode === 'public' && snapshot) {
        byNbaId = new Map();
        const snapGames = snapshot.games;
        const snapDate = snapshot.date;
        entries = new Array(snapGames.length);
        for (let i = 0; i < snapGames.length; i++) {
            const game = snapGames[i];
            const isInProgress = game.status === 'InProgress';
            if (isInProgress)
                hasLiveGame = true;
            const gameDate = game.gameDate ?? snapDate;
            const validUpdatedAt = Number.isFinite(game.updatedAt) && game.updatedAt <= maxUpdatedAt;
            const observedAt = game.observedAt ?? snapshot.capturedAt;
            const current = observedAt <= maxUpdatedAt && now - observedAt <= 120000;
            const canBeOnCourt = validUpdatedAt && isInProgress && gameDate === snapDate && current
                && !game.completionPending && now - game.updatedAt <= 120000 && Boolean(game.onCourt?.length)
                && (0, phase_1.gameAvailable)({ status: game.status, game_status_text: game.statusText })
                && !(0, phase_1.isPausedClockStatusText)(game.statusText)
                && !ZERO_CLOCK_RE.test(game.clock ?? '');
            const entry = {
                game, gameDate, validUpdatedAt, current, canBeOnCourt,
                homePlayers: null, awayPlayers: null, onCourtSet: null,
            };
            entries[i] = entry;
            if (game.nbaId) {
                byNbaId.set(game.nbaId, byNbaId.has(game.nbaId) ? null : entry);
            }
            else {
                if (!byDateTeamNullNbaId)
                    byDateTeamNullNbaId = new Map();
                addTeamEntry(byDateTeamNullNbaId, `${gameDate}\0${game.home.team}`, entry);
                if (game.away.team !== game.home.team)
                    addTeamEntry(byDateTeamNullNbaId, `${gameDate}\0${game.away.team}`, entry);
            }
        }
    }
    const ensureByDateTeam = () => {
        if (byDateTeam || !entries)
            return byDateTeam;
        byDateTeam = new Map();
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            addTeamEntry(byDateTeam, `${entry.gameDate}\0${entry.game.home.team}`, entry);
            if (entry.game.away.team !== entry.game.home.team)
                addTeamEntry(byDateTeam, `${entry.gameDate}\0${entry.game.away.team}`, entry);
        }
        return byDateTeam;
    };
    const matchups = new Array(saved.length);
    let anyStale = false;
    for (let m = 0; m < saved.length; m++) {
        const matchup = saved[m];
        let homePoints = matchup.homePoints, awayPoints = matchup.awayPoints;
        let stale = !matchup.finalized && mode === 'public' && (!usable || matchup.ready === false);
        if (usable && mode === 'public' && !matchup.finalized && snapshot && byNbaId) {
            const rawPlayers = matchup.players;
            let needPartition = false;
            let sawNoGameId = false;
            for (let i = 0; i < rawPlayers.length; i++) {
                if (!rawPlayers[i].gameId)
                    sawNoGameId = true;
                else if (sawNoGameId) {
                    needPartition = true;
                    break;
                }
            }
            let ordered = rawPlayers;
            if (needPartition) {
                const tmp = [];
                for (let i = 0; i < rawPlayers.length; i++)
                    if (rawPlayers[i].gameId)
                        tmp.push(rawPlayers[i]);
                for (let i = 0; i < rawPlayers.length; i++)
                    if (!rawPlayers[i].gameId)
                        tmp.push(rawPlayers[i]);
                ordered = tmp;
            }
            // Track unique playerIds with one index map and zero wrapper allocations unless a playerId repeats.
            const firstSeenIdx = new Map();
            let seen = null;
            let resolved = null;
            let resolvedDates = null;
            let resolvedGameIds = null;
            const snapDate = snapshot.date;
            for (let i = 0; i < ordered.length; i++) {
                const player = ordered[i];
                if (player.final)
                    continue;
                const prevIdx = firstSeenIdx.get(player.playerId);
                if (prevIdx === undefined) {
                    firstSeenIdx.set(player.playerId, i);
                }
                else {
                    const prevSeen = ordered[prevIdx];
                    if (!seen)
                        seen = new Set();
                    seen.add(`${prevSeen.memberId}\0${prevSeen.playerId}\0${prevSeen.gameDate ?? ''}\0${prevSeen.gameId ?? ''}`);
                    const key = `${player.memberId}\0${player.playerId}\0${player.gameDate ?? ''}\0${player.gameId ?? ''}`;
                    if (seen.has(key)) {
                        stale = true;
                        continue;
                    }
                    seen.add(key);
                }
                let matched = null;
                let matchCount = 0;
                if (player.gameId) {
                    const byId = byNbaId.get(player.gameId);
                    if (byId === null) {
                        stale = true;
                        continue;
                    }
                    if (byId) {
                        matched = byId;
                        matchCount = 1;
                    }
                    if (byDateTeamNullNbaId) {
                        const fallback = byDateTeamNullNbaId.get(`${player.gameDate ?? snapDate}\0${player.team ?? ''}`);
                        if (fallback) {
                            for (let j = 0; j < fallback.length; j++) {
                                if (fallback[j] !== matched) {
                                    matched = fallback[j];
                                    matchCount++;
                                }
                            }
                        }
                    }
                }
                else {
                    const map = ensureByDateTeam();
                    const byTeam = map?.get(`${player.gameDate ?? snapDate}\0${player.team ?? ''}`);
                    if (byTeam) {
                        matchCount = byTeam.length;
                        if (matchCount === 1)
                            matched = byTeam[0];
                    }
                }
                if (matchCount === 0)
                    continue;
                if (matchCount !== 1 || !matched) {
                    stale = true;
                    continue;
                }
                const game = matched.game;
                if (player.gameDate && player.gameDate !== matched.gameDate) {
                    stale = true;
                    continue;
                }
                if (prevIdx === undefined) {
                    if (resolvedDates) {
                        resolvedDates[i] = matched.gameDate;
                        resolvedGameIds[i] = game.id;
                    }
                }
                else {
                    if (!resolved)
                        resolved = new Set();
                    const prevGameId = resolvedGameIds?.[prevIdx];
                    if (prevGameId !== undefined) {
                        const prevSeen = ordered[prevIdx];
                        resolved.add(`${prevSeen.memberId}\0${prevSeen.playerId}\0${resolvedDates[prevIdx]}\0${prevGameId}`);
                    }
                    else {
                        // First occurrence resolved before any duplicate appeared; recover its matched game once.
                        const prevSeen = ordered[prevIdx];
                        const prevMatch = prevSeen.gameId ? byNbaId.get(prevSeen.gameId) : ensureByDateTeam()?.get(`${prevSeen.gameDate ?? snapDate}\0${prevSeen.team ?? ''}`)?.[0];
                        if (prevMatch && (!prevSeen.gameDate || prevSeen.gameDate === prevMatch.gameDate)) {
                            resolved.add(`${prevSeen.memberId}\0${prevSeen.playerId}\0${prevMatch.gameDate}\0${prevMatch.game.id}`);
                        }
                    }
                    const resolvedKey = `${player.memberId}\0${player.playerId}\0${matched.gameDate}\0${game.id}`;
                    if (resolved.has(resolvedKey))
                        continue;
                    resolved.add(resolvedKey);
                    if (!resolvedDates) {
                        resolvedDates = new Array(ordered.length);
                        resolvedGameIds = new Array(ordered.length);
                    }
                    resolvedDates[i] = matched.gameDate;
                    resolvedGameIds[i] = game.id;
                }
                if (game.status === 'Scheduled')
                    continue;
                if (!matched.validUpdatedAt) {
                    stale = true;
                    continue;
                }
                if (!matched.current && game.status === 'InProgress')
                    delayed = true;
                const providerId = game.source === 'espn' ? player.espnId : player.nbaId;
                if (game.updatedAt < player.savedAt && game.status !== 'Final')
                    continue;
                let line = null;
                if (providerId) {
                    if (game.home.team === player.team) {
                        if (!matched.homePlayers)
                            matched.homePlayers = indexPlayers(game.home.players);
                        line = matched.homePlayers.get(providerId) ?? null;
                    }
                    else if (game.away.team === player.team) {
                        if (!matched.awayPlayers)
                            matched.awayPlayers = indexPlayers(game.away.players);
                        line = matched.awayPlayers.get(providerId) ?? null;
                    }
                }
                if (line && !line[14] && matched.canBeOnCourt && providerId) {
                    if (!matched.onCourtSet)
                        matched.onCourtSet = new Set(game.onCourt);
                    if (matched.onCourtSet.has(providerId))
                        onCourt.add(player.playerId);
                }
                if (game.updatedAt === player.savedAt && game.status !== 'Final')
                    continue;
                if (!line) {
                    if (player.starter)
                        stale = true;
                    continue;
                }
                const sameDay = matched.gameDate === snapDate;
                if (!sameDay && !player.starter)
                    continue;
                const values = (0, codec_1.liveLineStats)(line);
                if (!values) {
                    if (player.starter)
                        stale = true;
                    continue;
                }
                if (sameDay) {
                    // The weekly total needs a consistent checkpoint, but this player's line stands on its own.
                    stats[player.playerId] = values;
                    sources[player.playerId] = game.source;
                }
                if (!player.starter)
                    continue;
                const delta = (0, formula_1.calculateFantasyPoints)(values, settings) - player.savedPoints;
                if (player.memberId === matchup.homeMemberId)
                    homePoints += delta;
                else if (player.memberId === matchup.awayMemberId)
                    awayPoints += delta;
                else
                    stale = true;
            }
        }
        if (stale)
            anyStale = true;
        matchups[m] = { id: matchup.id, homeMemberId: matchup.homeMemberId, awayMemberId: matchup.awayMemberId,
            homePoints: stale ? matchup.homePoints : (0, formula_1.roundFantasyPoints)(homePoints),
            awayPoints: stale ? matchup.awayPoints : (0, formula_1.roundFantasyPoints)(awayPoints), stale };
    }
    return { mode, matchups, stats, sources, onCourt: [...onCourt], stale: anyStale || delayed, live: hasLiveGame };
}
