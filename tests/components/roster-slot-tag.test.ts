// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RosterSlotTag } from '@/components/roster/RosterItems'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

let screen: RenderResult | undefined
afterEach(async () => { await act(async () => screen?.unmount()); screen = undefined })

it.each(['PG', 'UTIL', 'BE', 'IR', 'TX'])('labels the %s player slot with its short code', async slotType => {
    await act(async () => { screen = render(React.createElement(RosterSlotTag, { slotType })) })
    expect(screen!.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe(slotType)
})
