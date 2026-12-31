import { type ComponentType, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { themeVariablesCss, webChrome } from '@/constants/tokens'
import { PlayerPeriodControl } from '@/components/players/PlayerPeriodControl'
import { MemoryRouter } from 'react-router'
import { RosterClaimItem } from '@/components/roster/RosterItems'
import { GameLogTable } from '@/components/player/GameLogTable'
import { summarizePlayerSeason } from '@/components/player/season-data'
import { seasonLine } from '../../components/player/season-fixtures'
import CommissionerSettingsScreen from '@/components/screens/modals/commissioner-settings'
import { createDeferredScreen } from '@/lib/deferred-screen'

const Failure = createDeferredScreen(async () => { throw new Error('Screen chunk unavailable') })
const period = { kind: 'custom', from: '2026-11-01', to: '2026-11-30' } as const

const controls = <>
    <Failure />
    <MemoryRouter><PendingClaim /></MemoryRouter>
    <div style={{ display: 'flex' }}>
        {['Left', 'Right'].map(label => <PlayerPeriodControl key={label} label={label} period={period}
            today={period.to} seasons={[2026]} onChange={() => {}} />)}
    </div>
    <GameLogTable games={summarizePlayerSeason([seasonLine()], 'LAL', null).games} fantasyPointsMap={null}
        compact hasMore={false} loadingMore={false} onLoadMore={() => {}} />
    <CommissionerSettingsScreen />
</>

// Mount one surface per document so a sheet or focus trap cannot mask another test's controls.
const samples = import.meta.glob<ComponentType>('./samples/*.tsx', { eager: true, import: 'default' })
const Sample = samples[`./samples${location.pathname}.tsx`]
if (location.pathname !== '/' && !Sample) throw new Error(`No sample for ${location.pathname}`)
createRoot(document.getElementById('root')!).render(<>
    <style>{themeVariablesCss() + webChrome.rootBackgroundCss}</style>
    {Sample ? <Sample /> : controls}
</>)

function PendingClaim() {
    const [cancelled, cancel] = useState(false)
    if (cancelled) return null
    const claim = {
        id: 'pending', playerId: 'starter', playerName: 'Jordan Smith', playerNbaId: null,
        dropPlayerId: null, dropPlayerName: null, dropPlayerNbaId: null, status: 'pending',
        submittedAt: '2026-11-01T22:30:00Z', processDate: '2026-11-02',
        priorityAtSubmission: 1, bidAmount: 0, claimOrder: 1, failureReason: null,
        assetLocks: [{ assetKind: 'player', assetId: 'starter', sourceKind: 'claim', sourceId: 'pending', reason: 'Pending claim' }],
    }
    return <RosterClaimItem claim={claim} cancellingId={null} onCancel={id => cancel(id === claim.id)}
        onEditBid={async () => false} onReorder={() => {}} />
}
