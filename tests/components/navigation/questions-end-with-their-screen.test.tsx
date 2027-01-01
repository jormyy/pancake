// @vitest-environment happy-dom
import { act, render, screen } from '@testing-library/react'
import { useEffect } from 'react'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { expect, it, vi } from 'vitest'
import { QuestionsEndWithTheirScreen } from '@/components/navigation/QuestionsEndWithTheirScreen'
import { FeedbackProvider } from '@/components/ui/feedback'
import { confirmAction } from '@/lib/alert'

const sent = vi.fn()
const closed = vi.fn()
function Asks({ name }: { name: string }) {
    useEffect(() => { confirmAction(`${name}?`, '', sent, 'Yes', true, closed) }, [name])
    return null
}
const open = async (entries: string[]) => {
    sent.mockClear(); closed.mockClear()
    const router = createMemoryRouter([{
        element: <><FeedbackProvider><QuestionsEndWithTheirScreen /></FeedbackProvider><Outlet /></>,
        children: [{ path: '/home', element: null }, { path: '/trades', element: <Asks name="Reject" /> }, { path: '/player', element: <Asks name="Drop" /> }],
    }], { initialEntries: entries })
    await act(async () => { render(<RouterProvider router={router} />) })
    return router
}

it.each([
    ['Back', (router: ReturnType<typeof createMemoryRouter>) => router.navigate(-1)],
    ['a link', (router: ReturnType<typeof createMemoryRouter>) => router.navigate('/home')],
    ['a redirect', (router: ReturnType<typeof createMemoryRouter>) => router.navigate('/home', { replace: true })],
])('answers No to an open and a waiting question when the screen is left by %s', async (_way, leave) => {
    const router = await open(['/home', '/trades'])
    act(() => confirmAction('Withdraw?', '', sent, 'Yes', true, closed))
    expect(screen.getByRole('dialog', { name: 'Reject?' })).toBeTruthy()
    await act(async () => { await leave(router) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(closed).toHaveBeenCalledTimes(2)
    expect(sent).not.toHaveBeenCalled()
})

it('keeps a question while its own screen changes its address, and one the next screen asks as it opens', async () => {
    const router = await open(['/home', '/trades'])
    await act(async () => { await router.navigate('/trades?tab=history', { replace: true }) })
    expect(screen.getByRole('dialog', { name: 'Reject?' })).toBeTruthy()
    await act(async () => { await router.navigate('/player') })
    expect(screen.queryByRole('dialog', { name: 'Reject?' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Drop?' })).toBeTruthy()
})
