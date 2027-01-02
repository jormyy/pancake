// @vitest-environment happy-dom
import { fireEvent, render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { TradeHistory } from '@/components/trades/TradeHistory'
import { openingHistory } from '@/lib/trade-history'
import { trade } from '../../helpers/fixtures'

// Typing and the following lookup must not replace a trade that matches both searches.
it('keeps matching history controls and marks the prior search busy until the result arrives', () => {
    const visit = { offset: 0 }
    const show = (search: string, ids: string[], loading = false) => <TradeHistory filters={{ ...openingHistory, search }}
        visit={visit} padX={16} loading={loading} loadingMore={false} failed={false} offline={false} onChange={() => {}}
        rows={ids.map(id => ({ _type: 'trade', trade: trade({ id }) }))}
        renderItem={({ item }) => item._type === 'trade' && <button type="button">{item.trade.id}</button>} />
    const ui = render(show('', ['Comets', 'Owls']))
    const row = ui.getByText('Comets')
    const input = ui.getByRole('textbox')
    input.focus()
    fireEvent.change(input, { target: { value: 'Comets' } })
    expect(row.isConnected).toBe(true)
    ui.rerender(show('Comets', [], true))
    expect(ui.getByText('Comets')).toBe(row)
    expect(row.closest('[inert]')).not.toBeNull()
    expect(ui.getByText('Searching trades…')).toBeTruthy()
    ui.rerender(show('Comets', ['Comets']))
    expect(ui.getByText('Comets')).toBe(row)
    expect(row.closest('[inert]')).toBeNull()
    expect(ui.queryByText('Owls')).toBeNull()
    expect(document.activeElement).toBe(input)
    ui.unmount()
})
