import { deepEqual, equal, throws } from 'node:assert/strict'
import { gameElapsedSeconds, isPausedLiveGame, liveStatusText, preRestartBreakOverride, providerClock } from './gameProgress.ts'

Deno.test('game progress orders regulation and overtime across resets', () => {
  equal(gameElapsedSeconds({ gameStatus: 1 }), 0)
  equal(gameElapsedSeconds({ gameStatus: 2, period: 1, gameClock: 'PT06M30.50S' }), 329.5)
  equal(gameElapsedSeconds({ gameStatus: 2, period: 2, gameClock: 'PT12M00.00S' }), 720)
  equal(gameElapsedSeconds({ gameStatus: 2, period: 5, gameClock: 'PT05M00.00S' }), 2880)
  equal(gameElapsedSeconds({ gameStatus: 2, period: 6, gameClock: 'PT04M00.00S' }), 3240)
})

Deno.test('missing or impossible live clocks fail closed', () => {
  for (const game of [
    { gameStatus: 2 },
    { gameStatus: 2, period: 1, gameClock: 'invalid' },
    { gameStatus: 2, period: 5, gameClock: 'PT12M00.00S' },
    { gameStatus: 2, period: 0, gameClock: 'PT00M00.00S' },
    { gameStatus: 2, period: 0, gameClock: '', gameStatusText: 'End Q1' },
    { gameStatus: 2, period: 2, gameClock: '', gameStatusText: 'End Q1' },
    { gameStatus: 2, period: 3, gameClock: '', gameStatusText: 'Halftime' },
    { gameStatus: 2, period: 4, gameClock: '', gameStatusText: 'End of OT' },
    { gameStatus: 2, period: 2, gameClock: '', gameStatusText: 'End of timeout' },
    { gameStatus: 2, period: 2, gameClock: '', gameStatusText: 'Weather delay 15.0 min' },
  ]) throws(() => gameElapsedSeconds(game))
})

Deno.test('blank-clock period breaks and halftime compute exact elapsed seconds', () => {
  equal(gameElapsedSeconds({ gameStatus: 2, period: 2, gameClock: '', gameStatusText: 'Half' }), 1440)
  equal(gameElapsedSeconds({ gameStatus: 2, period: 1, gameClock: '', gameStatusText: 'End Q1' }), 720)
  equal(gameElapsedSeconds({ gameStatus: 2, period: 1, gameClock: '', gameStatusText: 'End of 1st Qtr' }), 720)
  equal(gameElapsedSeconds({ gameStatus: 2, period: 3, gameClock: '', gameStatusText: 'End of 3rd Qtr' }), 2160)
  equal(gameElapsedSeconds({ gameStatus: 2, period: 5, gameClock: '', gameStatusText: 'End of OT' }), 3180)
})

Deno.test('sub-minute text clocks resolve to ISO durations without misreading tip times, delays, or out-of-range values', () => {
  equal(providerClock({ gameStatus: 2, period: 4, gameClock: '', gameStatusText: 'Q4 :45.2' }), 'PT0M45.2S')
  equal(providerClock({ gameStatus: 2, period: 4, gameClock: '', gameStatusText: 'Q4 45.2' }), 'PT0M45.2S')
  equal(providerClock({ gameStatus: 2, period: 4, gameClock: '', gameStatusText: '9.4 - 4th Quarter' }), 'PT0M9.4S')
  equal(providerClock({ gameStatus: 2, period: 4, gameClock: '', gameStatusText: 'Q4 :60.0' }), undefined)
  equal(providerClock({ gameStatus: 2, period: 1, gameClock: '', gameStatusText: '7:00 pm ET' }), undefined)
  equal(providerClock({ gameStatus: 2, period: 2, gameClock: '', gameStatusText: 'Weather delay 15.0 min' }), undefined)
  equal(providerClock({ gameStatus: 2, period: 2, gameClock: '', gameStatusText: '15.0' }), undefined)
})

Deno.test('positive sub-second clocks keep tenths in liveStatusText and stay unpaused', () => {
  const subSecond = { gameStatus: 2, period: 1, gameClock: 'PT00M00.30S', gameStatusText: 'Q1 :00.3' }
  equal(liveStatusText(subSecond), 'Q1 0:00.3')
  equal(isPausedLiveGame(subSecond), false)
  equal(liveStatusText({ gameStatus: 2, period: 1, gameClock: 'PT00M00.00S', gameStatusText: 'Q1 :00.0' }), 'Q1 0:00')
  equal(isPausedLiveGame({ gameStatus: 2, period: 1, gameClock: 'PT00M00.00S', gameStatusText: 'Q1 :00.0' }), true)
})

Deno.test('preRestartBreakOverride prefers an explicit ESPN prior-period break only on unchanged score and full next-period clock', () => {
  const espnHalf = { gameStatus: 2, period: 2, gameClock: 'PT0M00S', gameStatusText: 'Halftime', homeTeam: { score: 50 }, awayTeam: { score: 46 } }
  deepEqual(
    preRestartBreakOverride(
      { gameStatus: 2, period: 3, gameClock: 'PT12M00.00S', gameStatusText: 'Q3 12:00', homeTeam: { score: 50 }, awayTeam: { score: 46 } },
      espnHalf,
    ),
    { period: 2, gameClock: 'PT0M00S', gameStatusText: 'Halftime' },
  )
  equal(
    preRestartBreakOverride(
      { gameStatus: 2, period: 3, gameClock: 'PT11M49.00S', gameStatusText: 'Q3 11:49', homeTeam: { score: 50 }, awayTeam: { score: 46 } },
      espnHalf,
    ),
    null,
  )
  equal(
    preRestartBreakOverride(
      { gameStatus: 2, period: 3, gameClock: 'PT12M00.00S', gameStatusText: 'Q3 12:00', homeTeam: { score: 52 }, awayTeam: { score: 46 } },
      espnHalf,
    ),
    null,
  )
})
