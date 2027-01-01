// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useFacts, type Fact } from '@/hooks/use-facts'

const team = { member: 'harbor', league: 'bay' }

it.each<[string, Partial<Record<Fact, unknown>>, boolean]>([
    ['loading the role', { ...team, role: undefined, limits: 15 }, true],
    ['loading the team', { role: 'manager', limits: 15 }, true],
    ['a new value for a fact the action does not hold', { ...team, role: 'manager', limits: 12 }, true],
    ['another role', { ...team, role: 'commissioner', limits: 15 }, false],
    ['another league', { ...team, league: 'coast', role: 'manager', limits: 15 }, false],
])('holds a confirmed action through %s: %#', (_change, next, same) => {
    const known = { ...team, role: 'manager', limits: 15 }
    const { result, rerender } = renderHook(useFacts, { initialProps: known as Partial<Record<Fact, unknown>> })
    const ticket = result.current.ticket('role')
    rerender(next)
    expect(ticket.same()).toBe(same)
    // A fact that changed and changed back was still not what the person saw throughout.
    rerender(known)
    expect(ticket.same()).toBe(same)
})
