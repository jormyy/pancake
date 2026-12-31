// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ROSTER_SLOT_TAG_WIDTH, RosterSlotTag } from '@/components/roster/RosterItems'
import { componentTokens, radii, themeVariablesCss } from '@/constants/tokens'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))

afterEach(cleanup)

it.each(['PG', 'UTIL', 'BE', 'IR', 'TX'])(
    'centers the noninteractive %s label at Matchup size within the roster column',
    (slotType) => {
        render(React.createElement('style', null, themeVariablesCss()))
        const { getByText } = render(React.createElement(RosterSlotTag, { slotType }))
        const code = getByText(slotType)
        expect(code.closest('button, [role="button"], [tabindex]')).toBeNull()

        const { compactSlotWidth, slotHeight } = componentTokens.matchupRow
        const inset = (ROSTER_SLOT_TAG_WIDTH - compactSlotWidth) / 2
        const tag = getComputedStyle(code.parentElement!)
        expect(tag.width).toBe(`${compactSlotWidth}px`)
        expect(tag.minHeight).toBe(`${slotHeight}px`)
        expect(tag.borderTopLeftRadius).toBe(`${radii.sm}px`)
        expect(tag.marginInline).toBe(`${inset}px`)
    },
)
