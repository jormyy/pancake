"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LIVE_PHONE_POLL_MS = void 0;
exports.fetchLiveSnapshot = fetchLiveSnapshot;
exports.readLiveSnapshot = readLiveSnapshot;
exports.keepNewestGames = keepNewestGames;
exports.createLivePoller = createLivePoller;
const codec_1 = require("./codec");
exports.LIVE_PHONE_POLL_MS = 20000;
async function fetchLiveSnapshot(url, signal) {
    const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error', headers: { accept: 'application/json' } });
    if (!response.ok || Number(response.headers.get('content-length') ?? 0) > 1000000)
        throw new Error('Live snapshot is unavailable');
    const body = await response.text();
    if (new TextEncoder().encode(body).length > 1000000)
        throw new Error('Live snapshot is too large');
    return { body: JSON.parse(body), ageMs: Math.max(0, Number(response.headers.get('age') ?? 0) * 1000), cache: response.headers.get('x-vercel-cache') ?? '' };
}
function isTeamCode(team) {
    if (typeof team !== 'string')
        return false;
    const len = team.length;
    if (len < 2 || len > 4)
        return false;
    for (let i = 0; i < len; i++) {
        const c = team.charCodeAt(i);
        if (c < 65 || c > 90)
            return false;
    }
    return true;
}
function readLiveSnapshot(value, date, now) {
    if (!value || typeof value !== 'object')
        return null;
    const source = value;
    const mode = source.mode;
    if (source.version !== 1 || source.date !== date || (mode !== 'public' && mode !== 'database')
        || !Number.isFinite(source.capturedAt) || source.capturedAt > now + 5000 || source.capturedAt < now - 120000
        || !Array.isArray(source.games) || source.games.length > 15)
        return null;
    if (mode === 'database')
        return source.games.length ? null : { version: 1, mode: 'database', date, capturedAt: source.capturedAt, games: [] };
    const games = [];
    const ids = new Set();
    let duplicates = null;
    const srcGames = source.games;
    for (let g = 0; g < srcGames.length; g++) {
        const game = srcGames[g];
        if (!game || typeof game.id !== 'string' || (duplicates && duplicates.has(game.id)))
            continue;
        const st = game.status;
        if (st !== 'Scheduled' && st !== 'InProgress' && st !== 'Final')
            continue;
        if (game.nbaId !== null && typeof game.nbaId !== 'string')
            continue;
        if (game.espnId !== null && typeof game.espnId !== 'string')
            continue;
        if (game.completionPending !== undefined && typeof game.completionPending !== 'boolean')
            continue;
        if (game.observedAt !== undefined && !Number.isFinite(game.observedAt))
            continue;
        const src = game.source;
        if (src !== undefined && src !== 'nba' && src !== 'espn')
            continue;
        if (!Number.isFinite(game.updatedAt) || game.updatedAt > now + 5000)
            continue;
        if (game.statusText != null && typeof game.statusText !== 'string' || game.clock != null && typeof game.clock !== 'string')
            continue;
        const home = game.home, away = game.away;
        if (!home || !away || !isTeamCode(home.team) || !isTeamCode(away.team) || home.team === away.team
            || !Number.isFinite(home.score) || !Number.isFinite(away.score)
            || !Array.isArray(home.players) || home.players.length > 50
            || !Array.isArray(away.players) || away.players.length > 50)
            continue;
        const playerIds = new Set();
        let valid = true;
        const hp = home.players;
        for (let i = 0; i < hp.length; i++) {
            const row = hp[i];
            if (!Array.isArray(row) || !(0, codec_1.isValidLiveLine)(row) || playerIds.has(row[0])) {
                valid = false;
                break;
            }
            playerIds.add(row[0]);
        }
        if (valid) {
            const ap = away.players;
            for (let i = 0; i < ap.length; i++) {
                const row = ap[i];
                if (!Array.isArray(row) || !(0, codec_1.isValidLiveLine)(row) || playerIds.has(row[0])) {
                    valid = false;
                    break;
                }
                playerIds.add(row[0]);
            }
        }
        if (!valid)
            continue;
        if (ids.has(game.id)) {
            for (let k = 0; k < games.length; k++)
                if (games[k].id === game.id) {
                    games.splice(k, 1);
                    break;
                }
            (duplicates ??= new Set()).add(game.id);
            continue;
        }
        ids.add(game.id);
        if (game.onCourt != null && (!Array.isArray(game.onCourt) || game.onCourt.length > 10 || game.onCourt.some(id => !playerIds.has(id)))) {
            games.push({ ...game, onCourt: undefined });
        }
        else
            games.push(game);
    }
    const unavailable = Array.isArray(source.unavailable) ? source.unavailable.filter(id => typeof id === 'string').slice(0, 15) : [];
    return srcGames.length && !games.length ? null : { version: 1, mode: 'public', date, capturedAt: source.capturedAt, games,
        ...(unavailable.length ? { unavailable } : {}) };
}
function keepNewestGames(previous, next) {
    if (!next)
        return previous ?? null;
    if (next.mode !== 'public')
        return next;
    const prior = previous?.mode === 'public' && previous.date === next.date ? previous : null;
    const key = (game) => `${game.away.team}@${game.home.team}`;
    const games = new Map();
    if (prior)
        for (const game of prior.games)
            games.set(key(game), game.observedAt == null ? { ...game, observedAt: prior.capturedAt } : game);
    for (const game of next.games) {
        const kept = games.get(key(game));
        const nextObservedAt = game.observedAt ?? next.capturedAt;
        // A certified final supersedes a live hint even when provider timestamps disagree.
        const final = game.status === 'Final';
        const replace = !kept || ((kept.status === 'Final') !== final ? final
            : game.updatedAt > kept.updatedAt || game.updatedAt === kept.updatedAt && nextObservedAt >= (kept.observedAt ?? 0));
        if (replace)
            games.set(key(game), { ...game, observedAt: nextObservedAt });
    }
    return { ...next, capturedAt: Math.max(prior?.capturedAt ?? 0, next.capturedAt), games: [...games.values()] };
}
function createLivePoller(options) {
    const now = options.now ?? Date.now;
    let scope = null;
    let timer;
    let controller;
    let generation = 0;
    let retriedSnapshot = -1;
    let accepted = options.initialSnapshot ?? null;
    const stop = () => {
        generation++;
        clearTimeout(timer);
        timer = undefined;
        controller?.abort();
        controller = undefined;
    };
    const poll = async (version) => {
        if (!scope || generation !== version)
            return;
        const started = now(), date = scope.date;
        const request = new AbortController();
        let delay = exports.LIVE_PHONE_POLL_MS;
        controller = request;
        const timeout = setTimeout(() => request.abort(), 5000);
        try {
            const result = await options.load(date, request.signal);
            if (generation === version && !request.signal.aborted) {
                const snapshot = readLiveSnapshot(result.body, date, now());
                if (snapshot)
                    accepted = keepNewestGames(accepted, snapshot);
                options.onSnapshot(snapshot ? accepted : null);
                if (snapshot && result.cache === 'STALE' && retriedSnapshot !== snapshot.capturedAt) {
                    retriedSnapshot = snapshot.capturedAt;
                    delay = 1000;
                }
                else if (snapshot && result.cache !== 'STALE' && Number.isFinite(result.ageMs)) {
                    delay = Math.max(1000, exports.LIVE_PHONE_POLL_MS - result.ageMs + 500);
                }
            }
        }
        catch {
            if (generation === version)
                options.onSnapshot(null);
        }
        finally {
            clearTimeout(timeout);
            if (generation === version) {
                if (request.signal.aborted)
                    options.onSnapshot(null);
                controller = undefined;
                timer = setTimeout(() => { void poll(version); }, Math.max(1, delay - (now() - started)));
            }
        }
    };
    return {
        update(next) {
            if (scope && Object.keys(next).every(key => next[key] === scope[key]))
                return;
            stop();
            scope = next;
            options.onSnapshot(null);
            if (next.active && next.visible && next.online)
                void poll(generation);
        },
        dispose() { stop(); scope = null; },
    };
}
