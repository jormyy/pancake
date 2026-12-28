// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult, fireEvent } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TeamLogo, teamLogoUrl } from '@/components/TeamLogo'


let screen: RenderResult
afterEach(async () => { await act(async () => screen?.unmount()) })

it.each([['BOS', 'bos'], ['GSW', 'gs'], ['NOP', 'no'], ['NYK', 'ny'], ['SAS', 'sa'], ['UTA', 'utah'], ['WAS', 'wsh'], [' phx ', 'phx']])('maps %s to the ESPN %s logo', (team, code) => {
    expect(teamLogoUrl(team)).toBe(`https://a.espncdn.com/combiner/i?img=/i/teamlogos/nba/500/${code}.png&w=64&h=64`)
})

it.each([null, undefined, '', 'FA', 'XYZ'])('has no logo for %s', team => {
    expect(teamLogoUrl(team)).toBeNull()
})

it('shows the logo at text size, labelled with the team', async () => {
    await act(async () => { screen = render(React.createElement(TeamLogo, { team: 'MEM', size: 14 })) })
    const image = screen.baseElement.querySelector<HTMLElement>('img')!
    expect([image.style.width, image.style.height]).toEqual(['14px', '14px'])
    expect(image.className).toContain('logo')
    expect(image.getAttribute('alt')).toBe('MEM')
})

it('falls back to the abbreviation for unknown teams and failed images', async () => {
    await act(async () => { screen = render(React.createElement(TeamLogo, { team: 'XYZ', size: 14 })) })
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('XYZ')
    await act(async () => screen.rerender(React.createElement(TeamLogo, { key: 'MEM', team: 'MEM', size: 14 })))
    await act(async () => { fireEvent.error(screen.baseElement.querySelector<HTMLElement>('img')!) })
    expect(screen.baseElement.querySelector<HTMLElement>('span')!.textContent).toBe('MEM')
    expect([...screen.baseElement.querySelectorAll<HTMLElement>('img')]).toHaveLength(0)
})
