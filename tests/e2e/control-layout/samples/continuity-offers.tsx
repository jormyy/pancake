import { useMemo, useState } from 'react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { TradeCard } from '@/components/trades/TradeCard'
import { ScreenStatusOverlay, ScreenStatusProvider, useScreenStatusScroll } from '@/components/ui/ScreenStatusOverlay'
import { VirtualList } from '@/components/ui/VirtualList'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { usePageWindow } from '@/hooks/use-page-window'
import { BeforeTradePlayer, useTradePlayerReturn } from '@/hooks/use-trade-player-return'
import type { TradePage } from '@/hooks/use-trade-view-page'
import { trade } from '@/tests/helpers/fixtures'
import styles from '@/components/screens/tabs/trades.module.css'

const replies = Array.from({ length: 11 }, (_, i) => trade({
    id: `offer-${i}`, status: 'pending', completedAt: null, proposerTeamName: `Team ${i}`,
    routedItems: [{ kind: 'player', playerId: `p${i}`, playerName: `Player ${i}`, position: 'PG', nbaTeam: 'LAL', fromMemberId: 'member-a', toMemberId: 'member-b' }],
}))
const noop = () => {}

function Offers() {
    const online = useOnlineStatus()
    const status = useScreenStatusScroll()
    const back = useTradePlayerReturn('offers')
    // Reconnect and a fresh mount each supply a new first page. Hold its cursor until the check has measured the last reply.
    const first = useMemo(() => {
        const base = { context: { leagueId: 'league', memberId: 'member-b', seasonId: 'season', seasonYear: 2027, today: '2026-11-01', weekNumber: 1, version: 1, stale: !online },
            trades: replies.slice(0, 10), nextCursor: { token: 'after-ten' }, hasMore: true, pendingIncomingCount: replies.length }
        return { identity: 'offers', base, trades: base.trades, cursor: base.nextCursor, hasMore: true }
    }, [online])
    const [tail] = useState(() => Promise.withResolvers<void>())
    const full = { ...first, trades: replies, cursor: null, hasMore: false }
    const { selected, setPage, rebuilding } = usePageWindow<TradePage>(first, back.view?.page, online,
        page => page.trades.length, async () => { await tail.promise; return full })
    return <BeforeTradePlayer.Provider value={() => back.remember({ page: selected })}>
        <VirtualList data-testid="offers" style={{ height: '80vh' }} contentClassName={styles.offers}
            ref={back.restoreList} data={selected.trades} keyExtractor={item => item.id}
            onEndReached={selected.hasMore ? () => setPage(full) : undefined}
            onScroll={event => { status.onScroll(event); back.track(event, status.paddingBottom) }}
            contentContainerStyle={{ paddingBottom: Math.max(status.paddingBottom, back.extraSpace) }}
            renderItem={({ item }) => <TradeCard trade={item} myMemberId="member-b" tab="offers" acting={false}
                onAccept={noop} onWithdraw={noop} onVeto={noop} onReject={noop} onAnalyze={noop} />} />
        <ScreenStatusOverlay>{!online && 'Offline. Showing saved trades.'}</ScreenStatusOverlay>
        {online && rebuilding && <button onClick={() => tail.resolve()}>Finish refresh</button>}
    </BeforeTradePlayer.Provider>
}

function Profile() {
    const navigate = useNavigate()
    return <button onClick={() => navigate(-1)}>Back</button>
}

export default function OfferReturn() {
    return <MemoryRouter><Routes>
        <Route path="/" element={<ScreenStatusProvider><Offers /></ScreenStatusProvider>} />
        <Route path="/player/:id" element={<Profile />} />
    </Routes></MemoryRouter>
}
