import { useState } from 'react'
import { TradeHistory } from '@/components/trades/TradeHistory'
import { Page, usePageMetrics } from '@/components/ui/Page'
import type { HistoryFilters } from '@/lib/trade-history'
import fonts from '@/web/fonts.css?inline'

export default function HistoryFilter() {
    const { padX } = usePageMetrics()
    const [filters, change] = useState<HistoryFilters>({
        statuses: ['withdrawn', 'countered'],
        search: '',
        mine: false,
    })
    return (
        <Page title="Trades">
            <style>{fonts}</style>
            <TradeHistory
                padX={padX}
                filters={filters}
                onChange={change}
                count={0}
                visit={{ offset: 0 }}
                loading={false}
                offline={false}
                failed={false}
                rows={[]}
                renderItem={() => null}
                loadingMore={false}
            />
        </Page>
    )
}
