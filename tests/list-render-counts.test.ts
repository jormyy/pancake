// @vitest-environment happy-dom
import React, { useState } from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderCounts as renders } from './helpers/native-component-mocks'
import { PlayerSearchItem } from '@/components/PlayerSearchItem'
import { playerRow } from './helpers/fixtures'
vi.mock('@/hooks/use-league-timezone', () => ({ useLeagueTimezone: () => 'America/Los_Angeles' }))

vi.mock('@/lib/format', () => ({ countLabel: String, formatAvgPoints: String, formatPoints: String, formatStat: String, playerHeadshotUrl: () => null }))
vi.mock('@/lib/players', () => ({ getEligiblePositions: () => ['PG'] }))
vi.mock('@/lib/projections', () => ({ formatProjectionGame: () => null }))

const ROWS = 20
const players = Array.from({ length: ROWS }, (_, index) => playerRow({ id: `player-${index}`, display_name: `Player ${index}` }))
const stableProps = {
    currentMemberId: 'member', ownedMap: new Map(), waiverIds: new Set<string>(),
    animate: false, onAdd: () => {}, onClick: () => {},
}

let renderer: RenderResult | null = null
let setAdding!: (value: string | null) => void

function List() {
    const [adding, update] = useState<string | null>(null)
    setAdding = update
    return React.createElement(React.Fragment, null, players.map((item) => React.createElement(PlayerSearchItem, {
        key: item.id, item, isAdding: adding === item.id, ...stableProps,
    })))
}

beforeEach(() => { renders.avatar = 0 })
afterEach(async () => {
    if (renderer) await act(async () => { renderer?.unmount() })
    renderer = null
})

describe('player list render budget', () => {
    it('re-renders only the rows whose add state changed', async () => {
        await act(async () => { renderer = render(React.createElement(List)) })
        expect(renders.avatar).toBe(ROWS)

        renders.avatar = 0
        await act(async () => { setAdding('player-3') })
        const startRenders = renders.avatar

        renders.avatar = 0
        await act(async () => { setAdding(null) })
        const stopRenders = renders.avatar

        expect({ startRenders, stopRenders }).toEqual({ startRenders: 1, stopRenders: 1 })
    })
})
