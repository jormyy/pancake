// @vitest-environment happy-dom
import { act } from '@testing-library/react'
import { expect, it } from 'vitest'
import { boundary, held } from '../helpers/screen-view-boundary'
import { playerHarness, playerPayload } from '../helpers/player-view-fixture'

const player = playerHarness()

// An open article and a league transaction belong to the player, not the selected stat season.
it('keeps expanded News and League history through a cold season read, but not a player change', async () => {
    const profile = playerPayload('player052')
    const previous = held<typeof profile>()
    boundary.read.mockImplementation(async ({ params }) => {
        if (params.section === 'news') return { news: [{ id: 'practice', title: 'E2E Player052 ready for the next game' }] }
        if (params.section === 'history') return { transactions: [{ id: 'drop', label: 'Dropped' }] }
        return params.seasonYear === profile.availableSeasons[1] ? previous.promise : profile
    })
    await player.render({ player: 'player052' })
    await act(async () => {
        player.latest.toggleSection('news')
        player.latest.toggleSection('history')
    })
    const { news, transactions } = player.latest
    expect(news[0].id).toBe('practice')
    expect(transactions[0].id).toBe('drop')
    player.frames.length = 0
    await act(async () => player.latest.handleSeasonSelect(profile.availableSeasons[1]))
    expect(player.latest.seasonLoading).toBe(true)
    await act(async () => previous.resolve(playerPayload('player052', 2)))
    expect(player.latest.gameLog).toHaveLength(2)
    expect(player.frames.every(frame => frame.news === news && frame.transactions === transactions)).toBe(true)
    await player.render({ player: 'player071' })
    expect(player.latest.news).toEqual([])
    expect(player.latest.transactions).toEqual([])
})
