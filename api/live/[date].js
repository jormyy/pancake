var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toCommonJS = (from) => {
  var entry = (__moduleCache ??= new WeakMap).get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function") {
    for (var key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(entry, key))
        __defProp(entry, key, {
          get: __accessProp.bind(from, key),
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
        });
  }
  __moduleCache.set(from, entry);
  return entry;
};
var __moduleCache;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true
    });
};

// server/live/vercel.ts
var exports_vercel = {};
__export(exports_vercel, {
  default: () => handler
});
module.exports = __toCommonJS(exports_vercel);

// supabase/functions/_shared/gameId.ts
function isRegularSeasonGameId(gameId) {
  const id = gameId?.trim();
  if (!id)
    return false;
  if (id.startsWith("002"))
    return true;
  if (/^00\d/.test(id))
    return false;
  return true;
}

// supabase/functions/_shared/workContext.ts
var import_node_async_hooks = require("node:async_hooks");
var workContext = new import_node_async_hooks.AsyncLocalStorage;
async function withCombinedSignal(a, b, run) {
  const signal = AbortSignal.any([a, b]);
  const keepAlive = () => {
    return;
  };
  a.addEventListener("abort", keepAlive, { once: true });
  b.addEventListener("abort", keepAlive, { once: true });
  try {
    return await run(signal);
  } finally {
    a.removeEventListener("abort", keepAlive);
    b.removeEventListener("abort", keepAlive);
  }
}
function currentWorkContext() {
  return workContext.getStore();
}
function requestHeaders() {
  const context = currentWorkContext();
  return context?.requestId && context.requestActor ? { "x-request-id": context.requestId, "x-request-actor": context.requestActor } : {};
}
async function workFetch(input, init) {
  const context = currentWorkContext();
  if (!context)
    return fetch(input, init);
  context.signal.throwIfAborted();
  const outer = init?.signal ?? (input instanceof Request ? input.signal : null);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const url = new URL(input instanceof Request ? input.url : input);
  const runtime = globalThis;
  const databaseUrl = runtime.Deno?.env.get("SUPABASE_URL");
  const databaseOrigin = databaseUrl ? new URL(databaseUrl).origin : null;
  if (context.livePollHolder && url.origin === databaseOrigin)
    headers.set("x-pancake-live-holder", context.livePollHolder);
  else
    headers.delete("x-pancake-live-holder");
  if (context.livePollHolder && context.publicCheckpoint && url.origin === databaseOrigin)
    headers.set("x-pancake-public-checkpoint", "true");
  else
    headers.delete("x-pancake-public-checkpoint");
  if (context.workInvocation && url.origin === databaseOrigin)
    headers.set("x-pancake-work-key", context.workInvocation);
  else
    headers.delete("x-pancake-work-key");
  headers.delete("x-request-id");
  headers.delete("x-request-actor");
  if (url.origin === databaseOrigin && url.pathname.startsWith("/rest/v1/rpc/")) {
    for (const [name, value] of Object.entries(requestHeaders()))
      headers.set(name, value);
  }
  for (let attempt = 0;; attempt++) {
    const response = outer ? await withCombinedSignal(outer, context.signal, (signal) => fetch(input, { ...init, headers, signal })) : await fetch(input, { ...init, headers, signal: context.signal });
    if (response.ok || !context.livePollHolder || url.origin !== databaseOrigin || !url.pathname.startsWith("/rest/v1/rpc/"))
      return response;
    const error = await response.clone().json().catch(() => ({}));
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const rpc = url.pathname.split("/").at(-1);
    const details = {
      rpc,
      gameId: body.p_game_id,
      providerGameId: body.p_provider_game_id,
      leagueId: body.p_league_id,
      seasonId: body.p_league_season_id,
      week: body.p_week_number,
      code: error.code,
      message: error.message,
      details: error.details
    };
    const scoreRpc = ["capture_score_inputs", "get_stale_score_weeks", "update_score_points_atomic", "finalize_score_week_atomic"].includes(rpc ?? "");
    const contention = ["55P03", "40P01", "40001"].includes(error.code) || error.code === "PT409" && error.message === "Game inputs are being updated. Retry this operation.";
    if (context.retryScoreInputs && scoreRpc && contention && attempt < 3 && !context.signal.aborted && !outer?.aborted) {
      context.onScoreInputRetry?.();
      console.warn("[live-poll] retrying score input:", JSON.stringify({ ...details, attempt: attempt + 1 }));
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
      context.signal.throwIfAborted();
      outer?.throwIfAborted();
      continue;
    }
    console.error("[live-poll] database input failed:", JSON.stringify(details));
    return response;
  }
}

// supabase/functions/_shared/retry.ts
function shouldRetry(res) {
  return !res.ok && (res.status >= 500 || res.status === 429);
}
async function attempt(url, init, timeoutMs) {
  const outer = init?.signal ?? null;
  if (outer?.aborted)
    throw outer.reason ?? new DOMException("The operation was aborted.", "AbortError");
  const controller = new AbortController;
  const onOuterAbort = () => controller.abort(outer?.reason);
  outer?.addEventListener("abort", onOuterAbort, { once: true });
  const timer = timeoutMs == null ? null : setTimeout(() => controller.abort(new DOMException("Attempt timed out.", "TimeoutError")), timeoutMs);
  try {
    const response = await workFetch(url, { ...init, signal: controller.signal });
    return { response, unlink: () => outer?.removeEventListener("abort", onOuterAbort) };
  } catch (error) {
    outer?.removeEventListener("abort", onOuterAbort);
    throw error;
  } finally {
    if (timer != null)
      clearTimeout(timer);
  }
}
async function fetchWithRetry(url, init, options = {}) {
  const timeoutMs = options.attemptTimeoutMs;
  const delay = options.retryDelayMs ?? (() => 300 + Math.random() * 400);
  let firstError = null;
  try {
    const first = await attempt(url, init, timeoutMs);
    if (!shouldRetry(first.response))
      return first.response;
    first.unlink();
    await first.response.body?.cancel();
  } catch (error) {
    firstError = error;
  }
  const signal = init?.signal;
  if (signal?.aborted)
    throw firstError ?? signal.reason;
  await new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(waitTimer);
      reject(firstError ?? signal.reason);
    };
    const waitTimer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delay());
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  return (await attempt(url, init, timeoutMs)).response;
}

// supabase/functions/_shared/sourceTimestamp.ts
function sourceTimestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(value.trim()))
    return;
  const normalized = value.trim().replace(" ", "T");
  const timestamp = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : `${normalized}Z`;
  return Number.isFinite(Date.parse(timestamp)) ? timestamp : undefined;
}

// supabase/functions/_shared/sourceEnvironment.ts
function sourceEnvironment(name) {
  const runtime = globalThis;
  return runtime.Deno?.env.get(name) ?? runtime.process?.env[name];
}

// supabase/functions/_shared/nba.ts
var NBA_CDN = sourceEnvironment("NBA_CDN_BASE_URL") ?? "https://cdn.nba.com/static/json";
var NBA_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  "Origin": "https://www.nba.com",
  "Referer": "https://www.nba.com/"
};

class CdnHttpError extends Error {
  status;
  constructor(status, path) {
    super(`CDN ${status} for ${path}`);
    this.status = status;
  }
}
var CDN_ATTEMPT_TIMEOUT_MS = 20000;
var CDN_TOTAL_TIMEOUT_MS = 45000;
async function cdnGet(path, timeoutMs, onRevision) {
  const res = await fetchWithRetry(`${NBA_CDN}${path}`, { headers: NBA_HEADERS, signal: AbortSignal.timeout(timeoutMs ?? CDN_TOTAL_TIMEOUT_MS) }, { attemptTimeoutMs: timeoutMs ?? CDN_ATTEMPT_TIMEOUT_MS });
  if (!res.ok) {
    throw new CdnHttpError(res.status, path);
  }
  const modified = Date.parse(res.headers.get("last-modified") ?? "");
  onRevision?.(Number.isFinite(modified) ? new Date(modified).toISOString() : undefined);
  return await res.json();
}
function parseNBAMinutes(iso) {
  if (!iso)
    return null;
  const m = iso.match(/PT(\d+)M([\d.]+)S/);
  if (!m)
    return null;
  const mins = parseInt(m[1]);
  const secs = parseFloat(m[2]);
  return Math.round((mins + secs / 60) * 100) / 100;
}
async function fetchTodaysGames(timeoutMs) {
  let modified;
  const data = await cdnGet("/liveData/scoreboard/todaysScoreboard_00.json", timeoutMs, (value) => {
    modified = value;
  });
  const time = data.meta?.time ?? data.scoreboard?.time;
  const revision = modified ?? (typeof time === "string" && /(?:Z|[+-]\d{2}:?\d{2})$/.test(time) ? sourceTimestamp(time) : undefined);
  return (data?.scoreboard?.games ?? []).filter((game) => isRegularSeasonGameId(game?.gameId)).map((game) => revision ? { ...game, sourceUpdatedAt: revision } : game);
}
async function fetchBoxScore(gameId, timeoutMs) {
  let modified;
  const data = await cdnGet(`/liveData/boxscore/boxscore_${gameId}.json`, timeoutMs, (value) => {
    modified = value;
  });
  if (!data.game)
    throw new Error(`NBA box score missing game payload for ${gameId}`);
  const revision = sourceTimestamp(data.meta?.time);
  const offset = data.game.gameEt?.match(/([+-]\d{2}:\d{2})$/)?.[1];
  const explicit = typeof data.meta?.time === "string" && /(?:Z|[+-]\d{2}:?\d{2})$/.test(data.meta.time);
  const localTime = explicit ? revision : typeof data.meta?.time === "string" && offset ? sourceTimestamp(data.meta.time + offset) : undefined;
  return { ...data.game, ...revision ? { sourceUpdatedAt: revision } : {}, liveSourceUpdatedAt: localTime ?? modified };
}

// supabase/functions/_shared/gamePhase.ts
var UNAVAILABLE_TEXT = /postpon|cancel|suspend|(^|[^a-z])ppd([^a-z]|$)/i;
var PERIOD_LABEL = /\b(?:Q[1-4]|[1-4](?:st|nd|rd|th)(?:\s+(?:qtr|quarter|period))?|(?:\d+)?OT(?:\d+)?|\d+(?:st|nd|rd|th)\s+overtime|overtime)\b/i;
function periodBreakPeriod(text) {
  const trimmed = text?.trim() ?? "";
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
  return PERIOD_LABEL.test(text ?? "");
}
function gameAvailable(game) {
  return (game.status === "Scheduled" || game.status === "InProgress" || game.status === "Final") && !UNAVAILABLE_TEXT.test(game.game_status_text ?? "");
}

// supabase/functions/_shared/gameProgress.ts
var isoClock = /^PT(?:(\d+)M)?(\d+(?:\.\d+)?)S$/;
var nonClockSubMinute = /\b(?:delay(?:ed)?|min(?:ute)?s?)\b/i;
function providerClock(game) {
  const raw = game.gameClock?.trim();
  if (raw || game.gameStatus !== 2)
    return raw;
  const text = game.gameStatusText?.trim() ?? "";
  if (/\b(?:am|pm)\b/i.test(text))
    return;
  const match = /(?:^|\s)(\d{1,2}):(\d{2}(?:\.\d+)?)(?=\s|$)/.exec(text);
  if (match)
    return `PT${match[1]}M${match[2]}S`;
  if (!hasPeriodLabel(text) || nonClockSubMinute.test(text) || !gameAvailable({ status: "InProgress", game_status_text: text }))
    return;
  const subMinute = /(?:^|\s):(\d{1,2}(?:\.\d+)?)(?=\s|$)/.exec(text) ?? /(?:^|\s)(\d{1,2}\.\d+)(?=\s|$)/.exec(text);
  if (subMinute && Number(subMinute[1]) < 60)
    return `PT0M${subMinute[1]}S`;
  return;
}
function gameElapsedSeconds(game) {
  if (game.gameStatus === 1)
    return 0;
  const period = game.period ?? 0;
  const raw = providerClock(game);
  const text = game.gameStatusText?.trim() ?? "";
  if (!raw && game.gameStatus === 2) {
    const breakPeriod = periodBreakPeriod(text);
    if (breakPeriod !== null && period === breakPeriod) {
      return Math.min(period, 4) * 720 + Math.max(period - 4, 0) * 300;
    }
  }
  const clock = isoClock.exec(raw ?? "");
  if (!Number.isInteger(period) || period < 1 || !clock)
    throw new Error("Live game progress is missing or invalid");
  const remaining = Number(clock[1] ?? 0) * 60 + Number(clock[2]);
  const length = period <= 4 ? 720 : 300;
  if (!Number.isFinite(remaining) || Number(clock[2]) >= 60 || remaining > length)
    throw new Error("Live game clock is outside its period");
  return Math.min(period - 1, 4) * 720 + Math.max(period - 5, 0) * 300 + length - remaining;
}
function preRestartBreakOverride(nba, espn) {
  if (!espn || nba.gameStatus !== 2 || espn.gameStatus !== 2)
    return null;
  const nbaPeriod = nba.period ?? 0;
  if (!Number.isInteger(nbaPeriod) || nbaPeriod < 2)
    return null;
  const breakPeriod = periodBreakPeriod(espn.gameStatusText);
  if (breakPeriod !== nbaPeriod - 1 || espn.period !== breakPeriod)
    return null;
  if (nba.homeTeam.score !== espn.homeTeam.score || nba.awayTeam.score !== espn.awayTeam.score)
    return null;
  const clock = isoClock.exec(providerClock(nba) ?? "");
  if (!clock)
    return null;
  const remaining = Number(clock[1] ?? 0) * 60 + Number(clock[2]);
  const length = nbaPeriod <= 4 ? 720 : 300;
  if (remaining !== length)
    return null;
  const text = espn.gameStatusText?.trim();
  if (!text)
    return null;
  return { period: breakPeriod, gameClock: "PT0M00S", gameStatusText: text };
}
function withBoardClock(box, board) {
  if (!board || providerClock(box) || box.gameStatus !== 2 || board.gameStatus !== 2 || box.gameId !== board.gameId || box.period !== board.period || box.homeTeam.teamTricode !== board.homeTeam.teamTricode || box.awayTeam.teamTricode !== board.awayTeam.teamTricode || box.homeTeam.score !== board.homeTeam.score || box.awayTeam.score !== board.awayTeam.score || /half|end|delay/i.test(box.gameStatusText ?? "") || !gameAvailable({ status: "InProgress", game_status_text: box.gameStatusText }))
    return box;
  const clock = providerClock(board);
  return clock ? { ...box, gameClock: clock, gameStatusText: board.gameStatusText || box.gameStatusText } : box;
}

// supabase/functions/_shared/liveSourceChoice.ts
function nbaBoxIsCurrent(box, reference, observedAt, breakStatusText) {
  const timestamp = Date.parse(box.liveSourceUpdatedAt ?? box.sourceUpdatedAt ?? "");
  if (!Number.isFinite(timestamp) || observedAt - timestamp > 1e4)
    return false;
  if (!reference)
    return true;
  const input = !box.gameStatusText?.trim() && isPeriodBreakStatus(breakStatusText) ? { ...box, gameStatusText: breakStatusText } : box;
  try {
    return gameElapsedSeconds(input) >= gameElapsedSeconds(reference) && box.homeTeam.score === reference.homeTeam.score && box.awayTeam.score === reference.awayTeam.score;
  } catch {
    return false;
  }
}
function espnWouldUndoNbaReversal(nba, espn) {
  if (!nba || !espn || nba.gameStatus !== 2)
    return false;
  const homeScore = nba.homeTeam?.score;
  const awayScore = nba.awayTeam?.score;
  if (typeof homeScore !== "number" || typeof awayScore !== "number")
    return false;
  const sumPoints = (players) => (players ?? []).reduce((sum, player) => sum + (typeof player.statistics?.points === "number" && Number.isFinite(player.statistics.points) ? player.statistics.points : 0), 0);
  const homeReversal = sumPoints(nba.homeTeam?.players) > homeScore && espn.homeTeam.score > homeScore;
  const awayReversal = sumPoints(nba.awayTeam?.players) > awayScore && espn.awayTeam.score > awayScore;
  if (!homeReversal && !awayReversal)
    return false;
  try {
    return gameElapsedSeconds(espn) <= gameElapsedSeconds(nba);
  } catch {
    return false;
  }
}

// supabase/functions/_shared/runBounded.ts
async function runBounded(jobs, concurrency) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError("concurrency must be a positive integer");
  }
  let next = 0;
  const failures = [];
  const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      try {
        await job();
      } catch (error) {
        failures.push(error);
      }
    }
  });
  await Promise.all(workers);
  if (failures.length > 0) {
    throw new AggregateError(failures, `${failures.length} bounded job${failures.length === 1 ? "" : "s"} failed`);
  }
}

// supabase/functions/live-poll/espn.ts
var ESPN = sourceEnvironment("ESPN_LIVE_BASE_URL") ?? "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";
var teamCode = (code) => ({ GS: "GSW", NY: "NYK", NO: "NOP", SA: "SAS", UTAH: "UTA", WSH: "WAS" })[code] ?? code;
function firstText(...values) {
  for (const value of values) {
    const text = typeof value === "string" ? value.trim() : "";
    if (text)
      return text;
  }
  return null;
}
async function get(path, timeoutMs = 2500) {
  const response = await workFetch(`${ESPN}${path}`, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
  if (!response.ok)
    throw new EspnHttpError(response.status, path);
  return await response.json();
}

class EspnHttpError extends Error {
  status;
  constructor(status, path) {
    super(`ESPN ${status} for ${path}`);
    this.status = status;
  }
}

class EspnSnapshotError extends Error {
}

class EspnBackoff extends Error {
}

class EspnLiveSource {
  backoffs = new Map;
  now;
  timeoutMs;
  constructor(now = () => Date.now(), timeoutMs = 2500) {
    this.now = now;
    this.timeoutMs = timeoutMs;
  }
  async request(key, run) {
    const previous = this.backoffs.get(key);
    if (previous && this.now() < previous.retryAt)
      throw new EspnBackoff(`ESPN ${key}: backoff until ${new Date(previous.retryAt).toISOString()}`);
    try {
      const value = await run();
      this.backoffs.delete(key);
      return value;
    } catch (error) {
      const failures = error instanceof EspnSnapshotError ? 1 : Math.min((previous?.failures ?? 0) + 1, 4);
      const delay = error instanceof EspnSnapshotError ? 1e4 : error instanceof EspnHttpError && error.status === 403 ? 120000 : Math.min(120000, 20000 * 2 ** (failures - 1));
      this.backoffs.set(key, { failures, retryAt: this.now() + delay });
      throw error;
    }
  }
  scoreboard(dates) {
    return this.request("scoreboard", async () => {
      const days = [...new Set(dates)].sort().map((date) => date.replaceAll("-", ""));
      const pages = await Promise.all(days.map((day) => get(`/scoreboard?dates=${day}&limit=100`, this.timeoutMs)));
      if (pages.some((page) => !Array.isArray(page.events)))
        throw new Error("ESPN scoreboard has invalid events");
      const payload = { events: pages.flatMap((page) => page.events) };
      const counts = new Map;
      for (const event of payload.events)
        if (event && typeof event.id === "string")
          counts.set(event.id, (counts.get(event.id) ?? 0) + 1);
      const events = payload.events.filter((event) => {
        if (!event || typeof event.id !== "string" || !Number.isFinite(Date.parse(event.date)) || !["pre", "in", "post"].includes(event.status?.type?.state) || !Array.isArray(event.competitions) || event.competitions.length !== 1 || !Array.isArray(event.competitions[0]?.competitors) || counts.get(event.id) !== 1)
          return false;
        const sides = event.competitions[0].competitors;
        if (sides.length !== 2 || sides.some((side) => !side || !["home", "away"].includes(side.homeAway) || !/^[A-Z]{2,4}$/.test(side.team?.abbreviation)))
          return false;
        if (new Set(sides.map((side) => side.homeAway)).size !== 2)
          return false;
        try {
          if (event.status.type.state !== "pre")
            espnGame(event.id, { ...event.competitions[0], status: event.status });
          return true;
        } catch {
          return false;
        }
      });
      if (!events.length && payload.events.length)
        throw new Error([...counts.values()].some((count) => count > 1) ? "ESPN scoreboard has duplicate games" : "ESPN scoreboard has invalid events");
      return events;
    });
  }
  summary(event) {
    return this.request(event.id, async () => {
      const payload = await get(`/summary?event=${encodeURIComponent(event.id)}`, this.timeoutMs);
      try {
        const parsed = parseEspnSummary(payload, event);
        if (Date.parse(parsed.sourceUpdatedAt) > this.now() + 5000)
          throw new Error(`ESPN ${event.id}: future source timestamp`);
        return parsed;
      } catch (error) {
        throw new EspnSnapshotError(error instanceof Error ? error.message : String(error), { cause: error });
      }
    });
  }
}
var liveEspnSource = new EspnLiveSource;
function espnGame(id, competition) {
  const home = competition.competitors.find((team) => team.homeAway === "home");
  const away = competition.competitors.find((team) => team.homeAway === "away");
  const status = competition.status;
  if (!home || !away || !["in", "post"].includes(status.type.state))
    throw new Error(`ESPN ${id}: live sides/status missing`);
  const detail = firstText(status.type.detail, status.type.shortDetail, status.type.description);
  const rawClock = typeof status.displayClock === "string" ? status.displayClock.trim() : "";
  const clock = rawClock ? /^(?:(\d+):)?(\d{1,2})(?:\.(\d+))?$/.exec(rawClock) : null;
  const breakPeriod = periodBreakPeriod(detail);
  const blankBreak = !rawClock && (status.type.state === "post" || breakPeriod !== null && status.period === breakPeriod);
  if (!clock && !blankBreak)
    throw new Error(`ESPN ${id}: invalid clock`);
  const period = status.period;
  const game = {
    gameId: id,
    gameStatus: 2,
    period,
    gameClock: clock ? `PT${clock[1] ?? "0"}M${clock[2].padStart(2, "0")}${clock[3] ? "." + clock[3] : ""}S` : "PT0M00S",
    gameStatusText: status.type.state === "post" ? "Awaiting final stats" : firstText(status.type.detail) ?? (rawClock ? `${rawClock} Q${period}` : detail ?? `Q${period}`),
    homeTeam: { teamTricode: teamCode(home.team.abbreviation), score: Number(home.score) },
    awayTeam: { teamTricode: teamCode(away.team.abbreviation), score: Number(away.score) }
  };
  if ([home.score, away.score].some((score) => !/^\d+$/.test(score) || !Number.isSafeInteger(Number(score)) || Number(score) > 2147483647))
    throw new Error(`ESPN ${id}: invalid score`);
  gameElapsedSeconds(game);
  return game;
}
function matchEspnGame(game, events) {
  const matches = events.filter((event) => {
    if (event.season?.type !== 2 || event.season.year !== game.season_year)
      return false;
    const date = new Date(event.date).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const competitors = event.competitions[0]?.competitors ?? [];
    return date === game.game_date && competitors.some((team) => team.homeAway === "home" && teamCode(team.team.abbreviation) === game.home_team) && competitors.some((team) => team.homeAway === "away" && teamCode(team.team.abbreviation) === game.away_team);
  });
  if (matches.length > 1)
    throw new Error(`Ambiguous ESPN game for ${game.away_team}@${game.home_team}/${game.game_date}`);
  return matches[0];
}
function parseEspnSummary(summary, event) {
  if (summary.header.id !== event.id || summary.header.season.type !== 2 || summary.header.season.year !== event.season?.year)
    throw new Error(`ESPN ${event.id}: summary identity changed`);
  const header = summary.header.competitions[0];
  const final = header.status.type.state === "post" && !firstText(header.status.displayClock);
  const game = espnGame(event.id, final ? { ...header, status: { ...event.status, type: header.status.type } } : header);
  const reference = espnGame(event.id, { ...event.competitions[0], status: event.status });
  if (game.homeTeam.teamTricode !== reference.homeTeam.teamTricode || game.awayTeam.teamTricode !== reference.awayTeam.teamTricode)
    throw new Error(`ESPN ${event.id}: summary sides changed`);
  const sourceUpdatedAt = sourceTimestamp(summary.meta?.lastUpdatedAt);
  if (!sourceUpdatedAt)
    throw new Error(`ESPN ${event.id}: summary source timestamp missing`);
  const sides = summary.boxscore?.players ?? [];
  if (sides.length !== 2 || new Set(sides.map((side) => teamCode(side.team.abbreviation))).size !== 2)
    throw new Error(`ESPN ${event.id}: incomplete box sides`);
  const seen = new Set;
  const players = sides.flatMap((side) => {
    const team = teamCode(side.team.abbreviation);
    if (![game.homeTeam.teamTricode, game.awayTeam.teamTricode].includes(team))
      throw new Error(`ESPN ${event.id}: unexpected box side`);
    const groups = side.statistics.filter((group) => group.names.includes("PTS"));
    if (groups.length !== 1)
      throw new Error(`ESPN ${event.id}: ambiguous statistics`);
    const group = groups[0];
    const result = group.athletes.map((row) => {
      const id = row.athlete.id;
      if (!/^\d+$/.test(id) || seen.has(id))
        throw new Error(`ESPN ${event.id}: duplicate/invalid athlete ${id}`);
      seen.add(id);
      if (row.didNotPlay === true)
        return { espnId: id, team, player: {
          personId: 0,
          name: row.athlete.displayName,
          played: 0,
          statistics: {
            minutes: "PT0M00S",
            points: 0,
            reboundsTotal: 0,
            reboundsOffensive: 0,
            reboundsDefensive: 0,
            assists: 0,
            steals: 0,
            blocks: 0,
            turnovers: 0,
            foulsPersonal: 0,
            plusMinusPoints: 0,
            fieldGoalsMade: 0,
            fieldGoalsAttempted: 0,
            threePointersMade: 0,
            threePointersAttempted: 0,
            freeThrowsMade: 0,
            freeThrowsAttempted: 0
          }
        } };
      const values = Object.fromEntries(group.names.map((name, index) => [name, row.stats[index]]));
      const count = (name, signed = false) => {
        if (!(signed ? /^[+-]?\d+$/ : /^\d+$/).test(values[name] ?? ""))
          throw new Error(`ESPN ${event.id}/${id}: invalid ${name}`);
        const value = Number(values[name]);
        if (!Number.isSafeInteger(value) || value > 2147483647 || value < (signed ? -2147483648 : 0))
          throw new Error(`ESPN ${event.id}/${id}: out-of-range ${name}`);
        return value;
      };
      const pair = (name) => {
        const match = /^(\d+)-(\d+)$/.exec(values[name] ?? "");
        if (!match || Number(match[1]) > Number(match[2]) || !Number.isSafeInteger(Number(match[2])) || Number(match[2]) > 2147483647)
          throw new Error(`ESPN ${event.id}/${id}: invalid ${name}`);
        return [Number(match[1]), Number(match[2])];
      };
      const rawMin = (values.MIN ?? "").trim();
      const unknownMin = rawMin === "-" || rawMin === "--";
      const minutes = unknownMin ? null : /^(\d+)(?::(\d{2}))?$/.exec(rawMin);
      if (!unknownMin && (!minutes || Number(minutes[2] ?? 0) > 59))
        throw new Error(`ESPN ${event.id}/${id}: invalid MIN`);
      const [fgm, fga] = pair("FG"), [tpm, tpa] = pair("3PT"), [ftm, fta] = pair("FT");
      const statistics = {
        minutes: minutes ? `PT${minutes[1]}M${minutes[2] ?? "00"}S` : "",
        points: count("PTS"),
        reboundsTotal: count("REB"),
        assists: count("AST"),
        reboundsOffensive: count("OREB"),
        reboundsDefensive: count("DREB"),
        steals: count("STL"),
        blocks: count("BLK"),
        turnovers: count("TO"),
        foulsPersonal: count("PF"),
        plusMinusPoints: count("+/-", true),
        fieldGoalsMade: fgm,
        fieldGoalsAttempted: fga,
        threePointersMade: tpm,
        threePointersAttempted: tpa,
        freeThrowsMade: ftm,
        freeThrowsAttempted: fta
      };
      return { espnId: id, team, player: { personId: 0, name: row.athlete.displayName, played: 1, oncourt: row.active === true ? "1" : "0", statistics } };
    });
    if (!result.length || result.reduce((sum, row) => sum + row.player.statistics.points, 0) !== (team === game.homeTeam.teamTricode ? game.homeTeam.score : game.awayTeam.score))
      throw new Error(`ESPN ${event.id}: incomplete team points`);
    return result;
  });
  return { game: { ...game, sourceUpdatedAt }, players, sourceUpdatedAt };
}

// core/src/live/codec.ts
function isDigits(s) {
  if (typeof s !== "string" || s.length === 0)
    return false;
  for (let i = 0;i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 48 || c > 57)
      return false;
  }
  return true;
}
function isValidLiveLine(row) {
  if (row.length !== 15 || !isDigits(row[0]))
    return false;
  for (let i = 1;i < 13; i++) {
    const v = row[i];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 2147483647)
      return false;
  }
  const minutes = row[13];
  if (minutes !== null && (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 0 || minutes > 2147483647))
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
    points: pts,
    rebounds: reb,
    assists: ast,
    steals: stl,
    blocks: blk,
    turnovers: row[6],
    threePointersMade: row[7],
    fieldGoalsMade: row[8],
    fieldGoalsAttempted: row[9],
    freeThrowsMade: row[10],
    freeThrowsAttempted: row[11],
    fouls: row[12],
    minutesPlayed: row[13],
    didNotPlay: dnp === 1,
    doubleDouble: doubles >= 2,
    tripleDouble: doubles >= 3
  };
}

// core/src/live/phase.ts
function periodBreakPeriod2(text) {
  const trimmed = text?.trim() ?? "";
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
function isPeriodBreakStatus2(text) {
  return periodBreakPeriod2(text) !== null;
}

// server/live/snapshot.ts
var etDate = (value) => new Date(value).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
function firstText2(...values) {
  for (const value of values) {
    const text = typeof value === "string" ? value.trim() : "";
    if (text)
      return text;
  }
  return null;
}
function clockSeconds(clock) {
  const match = /^PT(?:(\d+)M)?([\d.]+)S$/.exec(clock ?? "");
  if (!match)
    return null;
  const seconds = Number(match[1] ?? 0) * 60 + Number(match[2]);
  return Number.isFinite(seconds) ? seconds : null;
}
function statusTextFor(box, board, event) {
  return firstText2(box.gameStatusText, board?.gameStatusText, event?.status.type.detail);
}
function elapsedSeconds(game, statusText) {
  const input = !game.gameStatusText?.trim() && isPeriodBreakStatus2(statusText) ? { ...game, gameStatusText: statusText } : game;
  try {
    return gameElapsedSeconds(input);
  } catch {}
  return -1;
}
function newerNba(nba, espn, board, event) {
  if (nba.gameStatus === 3)
    return true;
  if (nba.gameStatus !== 2)
    return false;
  const timestamp = nba.liveSourceUpdatedAt ?? nba.sourceUpdatedAt;
  return (timestamp ? Date.parse(timestamp) : NaN) >= Date.parse(espn.sourceUpdatedAt ?? "") || elapsedSeconds(nba, statusTextFor(nba, board, event)) > elapsedSeconds(espn, espn.gameStatusText);
}
function reuseWindow(game, now) {
  if (game.status === "Final")
    return 300000;
  if (game.completionPending)
    return now - game.updatedAt >= 1800000 ? Infinity : 300000;
  return 0;
}
function boardDate(game, now) {
  const extra = game;
  if (extra.gameEt && Number.isFinite(Date.parse(extra.gameEt)))
    return etDate(extra.gameEt);
  const date = /^(\d{4})(\d{2})(\d{2})\//.exec(extra.gameCode ?? "");
  return date ? `${date[1]}-${date[2]}-${date[3]}` : etDate(now);
}
function compactPlayer(player, id = String(player.personId === 196295686 ? 1641794 : player.personId), allowUnknownMinutes = false) {
  if (!/^\d+$/.test(id))
    throw new Error("Invalid provider player identity");
  const s = player.statistics;
  const unknownMinutes = allowUnknownMinutes && s.minutes === "";
  const minutes = unknownMinutes ? null : parseNBAMinutes(s.minutes);
  const didNotPlay = player.played === "0" || player.played === 0;
  const required = [
    s.points,
    s.reboundsTotal,
    s.assists,
    s.steals,
    s.blocks,
    s.turnovers,
    s.threePointersMade,
    s.fieldGoalsMade,
    s.fieldGoalsAttempted,
    s.freeThrowsMade,
    s.freeThrowsAttempted,
    s.foulsPersonal
  ];
  if (!didNotPlay && (!unknownMinutes && minutes == null || required.some((value) => typeof value !== "number" || !Number.isFinite(value) || value < 0)))
    throw new Error("Provider player line is incomplete");
  const row = [
    id,
    s.points ?? 0,
    s.reboundsTotal ?? 0,
    s.assists ?? 0,
    s.steals ?? 0,
    s.blocks ?? 0,
    s.turnovers ?? 0,
    s.threePointersMade ?? 0,
    s.fieldGoalsMade ?? 0,
    s.fieldGoalsAttempted ?? 0,
    s.freeThrowsMade ?? 0,
    s.freeThrowsAttempted ?? 0,
    s.foulsPersonal ?? 0,
    didNotPlay ? minutes ?? 0 : minutes,
    didNotPlay ? 1 : 0
  ];
  if (!liveLineStats(row))
    throw new Error("Invalid provider stat line");
  return row;
}
function compactBox(box, board, event, observedAt, ids, fallbackNbaId) {
  if (![2, 3].includes(box.gameStatus))
    throw new Error("Provider box has not started");
  const resolvedText = statusTextFor(box, board, event);
  const breakFallback = !box.gameStatusText?.trim() && isPeriodBreakStatus2(resolvedText) ? resolvedText : undefined;
  if (box.gameStatus !== 3)
    gameElapsedSeconds(breakFallback ? { ...box, gameStatusText: breakFallback } : box);
  const updatedAt = Date.parse(box.liveSourceUpdatedAt ?? box.sourceUpdatedAt ?? board?.sourceUpdatedAt ?? "");
  if (!Number.isFinite(updatedAt) || updatedAt > observedAt + 5000)
    throw new Error("Provider snapshot has an invalid source timestamp");
  const sides = [box.homeTeam, box.awayTeam].map((side) => {
    const players = side.players.map((player) => compactPlayer(player, ids?.get(player), Boolean(ids)));
    if (!players.length || new Set(players.map((row) => row[0])).size !== players.length || !Number.isFinite(side.score) || players.reduce((sum, row) => sum + row[1], 0) !== side.score)
      throw new Error("Provider box is incomplete");
    if (box.gameStatus === 3 && side.statistics?.points != null && side.statistics.points !== side.score) {
      throw new Error("Final score disagrees with team statistics");
    }
    return { team: side.teamTricode, score: side.score, players };
  });
  const identities = sides.flatMap((side) => side.players.map((player) => player[0]));
  const completionPending = box.gameStatus !== 3 && (event?.status.type.state === "post" || box.gameStatusText === "Awaiting final stats");
  let espnRef;
  if (!ids && event?.status.type.state === "in") {
    try {
      espnRef = espnGame(event.id, { ...event.competitions[0], status: event.status });
    } catch {}
  }
  const breakOverride = !ids && !completionPending ? preRestartBreakOverride(box, espnRef) : null;
  const boardGame = ids && event?.status.type.state === "in" ? espnGame(event.id, { ...event.competitions[0], status: event.status }) : board;
  const ahead = !breakOverride && box.gameStatus === 2 && !completionPending && boardGame?.gameStatus === 2 && boardGame.period === box.period && boardGame.homeTeam.score === box.homeTeam.score && boardGame.awayTeam.score === box.awayTeam.score && elapsedSeconds(boardGame, boardGame.gameStatusText) > elapsedSeconds(box, box.gameStatusText);
  const timing = breakOverride ? { ...box, ...breakOverride } : ahead ? boardGame : box;
  const statusText = breakOverride ? breakOverride.gameStatusText : ahead ? firstText2(boardGame.gameStatusText) : statusTextFor(box, board, event);
  const clock = breakOverride ? breakOverride.gameClock : providerClock(timing);
  const paused = box.gameStatus === 3 || completionPending || Boolean(breakOverride) || clockSeconds(clock) === 0 || isPeriodBreakStatus2(statusText) || /\b(?:delay|suspend|postpon|cancel)/i.test(statusText ?? "");
  const onCourt = paused ? [] : [box.homeTeam, box.awayTeam].flatMap((side) => side.players.filter((player) => String(player.oncourt) === "1" && String(player.played) !== "0").map((player) => ids?.get(player) ?? String(player.personId === 196295686 ? 1641794 : player.personId)));
  if (new Set(identities).size !== identities.length)
    throw new Error("Provider player appears on both sides");
  const nbaId = board?.gameId ?? fallbackNbaId ?? null;
  return {
    id: nbaId ?? `espn:${event.id}`,
    nbaId,
    espnId: event?.id ?? null,
    source: ids ? "espn" : "nba",
    status: box.gameStatus === 3 ? "Final" : "InProgress",
    updatedAt,
    ...completionPending ? { completionPending: true } : {},
    period: timing.period,
    clock,
    statusText: statusText ?? undefined,
    home: sides[0],
    away: sides[1],
    ...onCourt.length ? { onCourt } : {}
  };
}
function nbaIsCurrent(box, board, event, observedAt) {
  if (box.gameStatus === 3 || !event)
    return true;
  if (event.status.type.state === "pre")
    return nbaBoxIsCurrent(box, undefined, observedAt);
  const reference = espnGame(event.id, { ...event.competitions[0], status: event.status });
  return nbaBoxIsCurrent(box, reference, observedAt, statusTextFor(box, board, event));
}
function scoreboardState(board, event) {
  const espn = event && ["in", "post"].includes(event.status.type.state) ? espnGame(event.id, { ...event.competitions[0], status: event.status }) : undefined;
  const reference = board ?? espn;
  return {
    key: JSON.stringify([
      board && [board.gameStatus, board.period, board.gameClock, board.homeTeam.score, board.awayTeam.score, firstText2(board.gameStatusText)],
      event && [event.status.type.state, event.status.period, event.status.displayClock, event.competitions[0].competitors.map((side) => side.score), firstText2(event.status.type.shortDetail, event.status.type.description), firstText2(event.status.type.detail)]
    ]),
    home: reference?.homeTeam.score,
    away: reference?.awayTeam.score
  };
}
function createSnapshotSource(now = Date.now) {
  const espn = new EspnLiveSource(now, 1500);
  const unchanged = new Map;
  const lastValid = new Map;
  const knownNbaIds = new Map;
  let nbaBlockedUntil = 0;
  return async (date) => {
    for (const [id, entry] of unchanged)
      if (now() - entry.at > 43200000)
        unchanged.delete(id);
    for (const [id, entry] of lastValid)
      if (now() - entry.at > 43200000)
        lastValid.delete(id);
    for (const [key, entry] of knownNbaIds)
      if (now() - entry.at > 43200000)
        knownNbaIds.delete(key);
    const nbaBoardRequest = now() < nbaBlockedUntil ? Promise.reject(new Error("NBA scoreboard is backing off")) : fetchTodaysGames(1500).then((value) => {
      nbaBlockedUntil = 0;
      return value;
    }, (error) => {
      if (error?.status === 403)
        nbaBlockedUntil = now() + 120000;
      throw error;
    });
    const results = await Promise.allSettled([nbaBoardRequest, espn.scoreboard([date])]);
    if (results.every((result) => result.status === "rejected"))
      throw new Error("Both public score providers are unavailable");
    const nbaBoardFailed = results[0].status === "rejected";
    const boards = results[0].status === "fulfilled" ? results[0].value : [];
    const events = results[1].status === "fulfilled" ? results[1].value.filter((event) => etDate(event.date) === date && event.season?.type === 2) : [];
    const year = Number(date.slice(0, 4)) + (Number(date.slice(5, 7)) >= 10 ? 1 : 0);
    const catalog = [];
    const failures = [];
    for (const board of boards) {
      try {
        if (boardDate(board, now()) !== date)
          continue;
        if (![1, 2, 3].includes(board.gameStatus) || ![board.homeTeam, board.awayTeam].every((team) => team && /^[A-Z]{2,4}$/.test(team.teamTricode) && Number.isFinite(team.score) && team.score >= 0) || board.homeTeam.teamTricode === board.awayTeam.teamTricode)
          throw new Error("Invalid scoreboard row");
        knownNbaIds.set(`${date}:${board.homeTeam.teamTricode}:${board.awayTeam.teamTricode}`, {
          gameId: board.gameId,
          home: board.homeTeam.teamTricode,
          away: board.awayTeam.teamTricode,
          at: now()
        });
        const event = matchEspnGame({
          game_date: date,
          season_year: year,
          home_team: board.homeTeam.teamTricode,
          away_team: board.awayTeam.teamTricode
        }, events);
        if (board.gameStatus !== 1 || event && ["in", "post"].includes(event.status.type.state))
          catalog.push({ board, event });
      } catch {
        failures.push(board.gameId);
      }
    }
    for (const event of events) {
      if (!["in", "post"].includes(event.status.type.state) || catalog.some((item) => item.event?.id === event.id))
        continue;
      let knownNba;
      if (nbaBoardFailed) {
        try {
          const ref = espnGame(event.id, { ...event.competitions[0], status: event.status });
          const hit = knownNbaIds.get(`${date}:${ref.homeTeam.teamTricode}:${ref.awayTeam.teamTricode}`);
          if (hit)
            knownNba = { gameId: hit.gameId, home: hit.home, away: hit.away };
        } catch {}
      }
      catalog.push({ event, knownNba });
    }
    if (catalog.length > 15)
      throw new Error("Public slate is larger than the supported limit");
    const games = [];
    await runBounded(catalog.map(({ board, event, knownNba }) => async () => {
      const expectedNbaId = board?.gameId ?? knownNba?.gameId;
      const expectedHome = board?.homeTeam.teamTricode ?? knownNba?.home;
      const expectedAway = board?.awayTeam.teamTricode ?? knownNba?.away;
      const id = `${date}:${expectedNbaId ?? `espn:${event.id}`}`;
      let state;
      try {
        state = scoreboardState(board, event);
      } catch {
        state = undefined;
      }
      const kept = unchanged.get(id);
      if (state && kept?.key === state.key && now() - kept.at < reuseWindow(kept.game, now())) {
        games.push(kept.game);
        return;
      }
      const remember = (game) => {
        if (state && game.home.score === state.home && game.away.score === state.away)
          unchanged.set(id, { key: state.key, game, at: now() });
        else
          unchanged.delete(id);
        lastValid.set(id, { game, at: now() });
        games.push(game);
      };
      try {
        const nbaResult = await (expectedNbaId ? fetchBoxScore(expectedNbaId, 1500) : Promise.resolve(undefined)).then((value) => ({ status: "fulfilled", value }), (reason) => ({ status: "rejected", reason }));
        let nba = nbaResult.status === "fulfilled" ? nbaResult.value : undefined;
        if (nba && (nba.gameId !== expectedNbaId || nba.gameEt && etDate(nba.gameEt) !== date || nba.homeTeam.teamTricode !== expectedHome || nba.awayTeam.teamTricode !== expectedAway))
          nba = undefined;
        let inconsistentNba;
        let nbaCompact;
        if (nba) {
          try {
            nba = withBoardClock(nba, board);
            nbaCompact = compactBox(nba, board, event, now(), undefined, expectedNbaId);
          } catch {
            inconsistentNba = nba;
            nba = undefined;
          }
        }
        if (nba && nbaCompact && nbaIsCurrent(nba, board, event, now())) {
          remember(nbaCompact);
          return;
        }
        const other = event && ["in", "post"].includes(event.status.type.state) ? await espn.summary(event).catch(() => {
          return;
        }) : undefined;
        if (nba && nbaCompact && (!other || newerNba(nba, other.game, board, event)))
          remember(nbaCompact);
        else if (other) {
          if (inconsistentNba && espnWouldUndoNbaReversal(inconsistentNba, other.game)) {
            throw new Error("NBA score reversal pending; refusing older ESPN score");
          }
          const identities = new Map(other.players.map((row) => [row.player, row.espnId]));
          const box = {
            ...other.game,
            gameEt: null,
            homeTeam: { ...other.game.homeTeam, players: other.players.filter((row) => row.team === other.game.homeTeam.teamTricode).map((row) => row.player) },
            awayTeam: { ...other.game.awayTeam, players: other.players.filter((row) => row.team === other.game.awayTeam.teamTricode).map((row) => row.player) }
          };
          remember(compactBox(box, board, event, now(), identities));
        } else if (nbaCompact)
          remember(nbaCompact);
        else
          throw new Error("No valid live box");
      } catch (error) {
        const prior = lastValid.get(id);
        const reversal = error instanceof Error && error.message.includes("reversal");
        const finished = board?.gameStatus === 3 || event?.status.type.state === "post";
        const keepPending = Boolean(prior && !reversal && prior.game.completionPending && board?.gameStatus !== 3 && (!state || kept?.key === state.key));
        if (keepPending && prior) {
          if (state)
            unchanged.set(id, { key: state.key, game: prior.game, at: now() });
          games.push(prior.game);
        } else if (prior && !reversal && !finished && prior.game.status === "InProgress" && now() - prior.at <= 120000) {
          games.push({ ...prior.game, observedAt: prior.at });
        } else {
          failures.push(expectedNbaId ?? `espn:${event.id}`);
        }
      }
    }), 8);
    if ((catalog.length || failures.length) && !games.length)
      throw new Error("No public game snapshot is usable");
    return {
      version: 1,
      mode: "public",
      date,
      capturedAt: now(),
      games: games.sort((a, b) => a.id.localeCompare(b.id)),
      ...failures.length ? { unavailable: failures.sort() } : {}
    };
  };
}

// server/live/handler.ts
var REFRESH_MS = 20000;
var cachePolicy = "public, max-age=0, s-maxage=20, stale-while-revalidate=10, stale-if-error=90";
function offSwitch() {
  const runtime = globalThis;
  return (runtime.Deno?.env.get("LIVE_SCORES_OFF") ?? runtime.process?.env.LIVE_SCORES_OFF) === "1";
}
function entityTag(body) {
  let low = 2166136261, high = 84696351;
  for (let index = 0;index < body.length; index++) {
    low = Math.imul(low ^ body.charCodeAt(index), 16777619);
    high = Math.imul(high ^ body.charCodeAt(index), 16777619);
  }
  return `"${body.length.toString(16)}-${(low >>> 0).toString(16)}-${(high >>> 0).toString(16)}"`;
}
function reply(request, body, headers) {
  const etag = entityTag(body);
  if (request.headers.get("if-none-match")?.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) {
    return new Response(null, { status: 304, headers: { ...headers, etag } });
  }
  return new Response(request.method === "HEAD" ? null : body, { headers: { ...headers, etag } });
}
function createLiveHandler(options = {}) {
  const now = options.now ?? Date.now;
  const disabled = options.disabled ?? offSwitch;
  const source = options.source ?? createSnapshotSource(now);
  const lastGood = new Map;
  const refreshAt = new Map;
  const inFlight = new Map;
  return async (request) => {
    const headers = { "content-type": "application/json", "access-control-allow-origin": "*", "x-content-type-options": "nosniff" };
    if (!["GET", "HEAD"].includes(request.method))
      return new Response(null, { status: 405, headers: { ...headers, allow: "GET, HEAD", "cache-control": "no-store" } });
    const url = new URL(request.url);
    const date = url.searchParams.get("date") ?? url.pathname.split("/").at(-1) ?? "";
    const day = new Date(now()).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const previous = new Date(Date.parse(`${day}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
    for (const key of refreshAt.keys())
      if (key !== day && key !== previous) {
        lastGood.delete(key);
        refreshAt.delete(key);
      }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || ![day, previous].includes(date) || url.searchParams.getAll("date").length > 1 || [...url.searchParams.keys()].some((key) => key !== "date"))
      return Response.json({ error: "Date is outside the live window" }, { status: 400, headers: { ...headers, "cache-control": "no-store" } });
    const canonical = `/api/live/${date}`;
    if (url.pathname !== "/api/live/[date]" && url.pathname !== canonical) {
      return new Response(null, { status: 308, headers: { ...headers, location: canonical, "cache-control": "no-store" } });
    }
    try {
      let snapshot;
      if (disabled()) {
        lastGood.clear();
        refreshAt.clear();
        snapshot = { version: 1, mode: "database", date, capturedAt: now(), games: [] };
      } else {
        let pending = inFlight.get(date);
        if (!pending) {
          if (now() < (refreshAt.get(date) ?? 0)) {
            const saved = lastGood.get(date);
            if (!saved || now() - saved.capturedAt > 120000)
              throw new Error("Live refresh is backing off");
            return reply(request, saved.body, {
              ...headers,
              "cache-control": `public, max-age=0, s-maxage=${Math.max(1, Math.ceil(Math.min(refreshAt.get(date) - now(), 120000 - (now() - saved.capturedAt)) / 1000))}`
            });
          }
          refreshAt.set(date, now() + REFRESH_MS);
          pending = source(date).finally(() => {
            inFlight.delete(date);
          });
          inFlight.set(date, pending);
        }
        snapshot = await pending;
      }
      const body = JSON.stringify(snapshot);
      if (new TextEncoder().encode(body).length > 1e6)
        throw new Error("Live snapshot exceeds the payload budget");
      if (snapshot.mode === "public")
        lastGood.set(date, { body, capturedAt: snapshot.capturedAt });
      return reply(request, body, { ...headers, "cache-control": cachePolicy });
    } catch {
      const saved = lastGood.get(date);
      const remaining = saved ? 120000 - (now() - saved.capturedAt) : 0;
      if (saved && remaining > 0 && remaining <= 120000)
        return reply(request, saved.body, { ...headers, "cache-control": `public, max-age=0, s-maxage=${Math.min(REFRESH_MS / 1000, Math.ceil(remaining / 1000))}`, "x-live-snapshot-fallback": "1" });
      return Response.json({ error: "Live scores are temporarily unavailable" }, { status: 503, headers: { ...headers, "cache-control": "no-store" } });
    }
  };
}

// server/live/vercel.ts
var liveHandler = createLiveHandler();
async function handler(request, response) {
  const result = await liveHandler(new Request(`http://localhost${request.url ?? "/"}`, {
    method: request.method ?? "GET",
    headers: { "if-none-match": request.headers?.["if-none-match"] ?? "" }
  }));
  response.statusCode = result.status;
  for (const [name, value] of result.headers)
    response.setHeader(name, value);
  response.end(request.method === "HEAD" ? undefined : await result.text());
}
