"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.liveLineStats = void 0;
exports.overlayLiveScores = overlayLiveScores;
const formula_1 = require("../scoring/formula");
const codec_1 = require("./codec");
var codec_2 = require("./codec");
Object.defineProperty(exports, "liveLineStats", { enumerable: true, get: function () { return codec_2.liveLineStats; } });
function indexPlayers(players) {
    const map = new Map();
    for (let i = 0; i < players.length; i++) {
        const row = players[i];
        const id = row[0];
        map.set(id, map.has(id) ? null : row);
    }
    return map;
}
function overlayLiveScores(saved, snapshot, settings, now) {
    const mode = snapshot?.mode ?? 'public';
    const usable = snapshot?.version === 1 && Number.isFinite(snapshot.capturedAt)
        && snapshot.capturedAt <= now + 5000 && now - snapshot.capturedAt <= 120000;
    const stats = {};
    const onCourt = new Set();
    let byNbaId = null;
    let byDateTeam = null;
    let byDateTeamNullNbaId = null;
    let hasLiveGame = false;
    if (usable && mode === 'public' && snapshot) {
        byNbaId = new Map();
        byDateTeam = new Map();
        byDateTeamNullNbaId = new Map();
        const snapGames = snapshot.games;
        for (let i = 0; i < snapGames.length; i++) {
            const game = snapGames[i];
            if (game.status === 'InProgress')
                hasLiveGame = true;
            const gameDate = game.gameDate ?? snapshot.date;
            const entry = { game, gameDate, homePlayers: null, awayPlayers: null, onCourtSet: null };
            if (game.nbaId) {
                byNbaId.set(game.nbaId, byNbaId.has(game.nbaId) ? null : entry);
            }
            const homeKey = `${gameDate}\0${game.home.team}`;
            let list = byDateTeam.get(homeKey);
            if (!list) {
                list = [];
                byDateTeam.set(homeKey, list);
            }
            list.push(entry);
            if (game.away.team !== game.home.team) {
                const awayKey = `${gameDate}\0${game.away.team}`;
                let awayList = byDateTeam.get(awayKey);
                if (!awayList) {
                    awayList = [];
                    byDateTeam.set(awayKey, awayList);
                }
                awayList.push(entry);
            }
            if (game.nbaId == null) {
                let nList = byDateTeamNullNbaId.get(homeKey);
                if (!nList) {
                    nList = [];
                    byDateTeamNullNbaId.set(homeKey, nList);
                }
                nList.push(entry);
                if (game.away.team !== game.home.team) {
                    const awayKey = `${gameDate}\0${game.away.team}`;
                    let nAway = byDateTeamNullNbaId.get(awayKey);
                    if (!nAway) {
                        nAway = [];
                        byDateTeamNullNbaId.set(awayKey, nAway);
                    }
                    nAway.push(entry);
                }
            }
        }
    }
    const matchups = saved.map(matchup => {
        let homePoints = matchup.homePoints, awayPoints = matchup.awayPoints;
        let stale = !matchup.finalized && mode === 'public' && (!usable || matchup.ready === false);
        const pendingStats = {};
        const seen = new Set();
        const resolved = new Set();
        if (usable && mode === 'public' && !matchup.finalized && snapshot && byNbaId && byDateTeam && byDateTeamNullNbaId) {
            const ordered = [];
            for (let i = 0; i < matchup.players.length; i++)
                if (matchup.players[i].gameId)
                    ordered.push(matchup.players[i]);
            for (let i = 0; i < matchup.players.length; i++)
                if (!matchup.players[i].gameId)
                    ordered.push(matchup.players[i]);
            for (let i = 0; i < ordered.length; i++) {
                const player = ordered[i];
                if (player.final)
                    continue;
                const key = `${player.memberId}:${player.playerId}:${player.gameDate}:${player.gameId}`;
                if (seen.has(key)) {
                    stale = true;
                    continue;
                }
                seen.add(key);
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
                    const fallback = byDateTeamNullNbaId.get(`${player.gameDate ?? snapshot.date}\0${player.team ?? ''}`);
                    if (fallback) {
                        for (let j = 0; j < fallback.length; j++) {
                            if (fallback[j] !== matched) {
                                matched = fallback[j];
                                matchCount++;
                            }
                        }
                    }
                }
                else {
                    const byTeam = byDateTeam.get(`${player.gameDate ?? snapshot.date}\0${player.team ?? ''}`);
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
                const resolvedKey = `${player.memberId}:${player.playerId}:${matched.gameDate}:${game.id}`;
                if (resolved.has(resolvedKey))
                    continue;
                resolved.add(resolvedKey);
                if (game.status === 'Scheduled')
                    continue;
                const providerId = game.source === 'espn' ? player.espnId : player.nbaId;
                if (game.status === 'InProgress' && providerId && Array.isArray(game.onCourt) && game.onCourt.length) {
                    if (!matched.onCourtSet)
                        matched.onCourtSet = new Set(game.onCourt);
                    if (matched.onCourtSet.has(providerId))
                        onCourt.add(player.playerId);
                }
                if (!Number.isFinite(game.updatedAt) || game.updatedAt > now + 5000) {
                    stale = true;
                    continue;
                }
                if (game.updatedAt <= player.savedAt)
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
                const values = line ? (0, codec_1.liveLineStats)(line) : null;
                if (!values) {
                    if (player.starter)
                        stale = true;
                    continue;
                }
                if (matched.gameDate === snapshot.date)
                    pendingStats[player.playerId] = values;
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
        if (!stale)
            Object.assign(stats, pendingStats);
        return { id: matchup.id, homeMemberId: matchup.homeMemberId, awayMemberId: matchup.awayMemberId,
            homePoints: stale ? matchup.homePoints : (0, formula_1.roundFantasyPoints)(homePoints),
            awayPoints: stale ? matchup.awayPoints : (0, formula_1.roundFantasyPoints)(awayPoints), stale };
    });
    return { mode, matchups, stats, onCourt: [...onCourt], stale: matchups.some(matchup => matchup.stale), live: hasLiveGame };
}
