// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ROSTER_SLOT_TAG_WIDTH, RosterSlotTag } from '@/components/roster/RosterItems'
import { layout, radii, themeVariablesCss } from '@/constants/tokens'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))

afterEach(cleanup)

it.each(['PG', 'UTIL', 'BE', 'IR', 'TX'])('keeps the %s code noninteractive and centers its Matchup-sized tint in the roster column', slotType => {
    render(React.createElement('style', null, themeVariablesCss()))
    const { getByText } = render(React.createElement(RosterSlotTag, { slotType }))
    const code = getByText(slotType)
    expect(code.closest('button, [role="button"], [tabindex]')).toBeNull()

    const tintWidth = 32
    const tag = getComputedStyle(code.parentElement!)
    expect(tag.width).toBe(`${tintWidth}px`)
    expect(tag.minHeight).toBe(`${layout.roster.tagHeight}px`)
    expect(tag.borderTopLeftRadius).toBe(`${radii.sm}px`)
    expect(tag.marginInline).toBe(`${(ROSTER_SLOT_TAG_WIDTH - tintWidth) / 2}px`)
})
