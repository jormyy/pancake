// @vitest-environment happy-dom
import { act } from '@testing-library/react'
import { expect, it } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { playerHarness, playerPayload } from '../helpers/player-view-fixture'

const h = playerHarness()

it('keeps a verified empty overview offline without reporting a failed unrequested games read', async () => {
    boundary.read.mockResolvedValue(playerPayload('player', 0))
    await h.render()
    boundary.online = false
    await h.render()
    expect(h.latest.player?.id).toBe('player')
    expect(h.latest.gameLogLoading).toBe(false)
    expect(h.latest.gameLogError).toBeNull()
    expect(h.latest.gameLog).toEqual([])
})

// The split player read must never publish an empty season between the overview and the first games response.
it('keeps the first games read pending through activation, then distinguishes failure from a verified empty season', async () => {
    const { lines, context, ...profile } = playerPayload('player', 0)
    const firstGames = held<never>()
    boundary.read.mockImplementation(async scope => scope.params.section === 'games' ? firstGames.promise : { ...profile, context })
    await h.render()
    const overviewFrames = h.frames.filter(frame => frame.player)
    expect(overviewFrames.length).toBeGreaterThan(0)
    expect(overviewFrames.every(frame => frame.gameLogLoading)).toBe(true)

    boundary.focused = false
    await h.render()
    expect(h.latest.gameLogLoading).toBe(false)
    boundary.focused = true
    await h.render()
    await act(async () => firstGames.reject(new Error('Unable to load games')))
    expect(h.latest.gameLogLoading).toBe(false)
    expect(h.latest.gameLogError).toBeTruthy()

    boundary.read.mockResolvedValue({ context, lines, hasMoreGames: false, nextGameCursor: null })
    await act(async () => { await h.latest.retryGames(true) })
    expect(h.latest.gameLogError).toBeNull()
    expect(h.latest.gameLogLoading).toBe(false)
    expect(h.latest.gameLog).toEqual([])
    boundary.online = false
    await h.render()
    expect(h.latest.gameLogLoading).toBe(false)
    expect(h.latest.gameLogError).toBeNull()
    expect(h.latest.gameLog).toEqual([])
})
