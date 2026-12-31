import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { themeVariablesCss, webChrome } from '@/constants/tokens'
import { PlayerPeriodControl } from '@/components/players/PlayerPeriodControl'
import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import CommissionerSettingsScreen from '@/components/screens/modals/commissioner-settings'
import { Button } from '@/components/ui/Button'
import { createDeferredScreen } from '@/lib/deferred-screen'

const Failure = createDeferredScreen(async () => { throw new Error('Screen chunk unavailable') })
const period = { kind: 'custom', from: '2026-11-01', to: '2026-11-30' } as const

createRoot(document.getElementById('root')!).render(<>
    <style>{themeVariablesCss() + webChrome.rootBackgroundCss}</style>
    <Failure />
    <PendingClaim />
    <div style={{ display: 'flex' }}>
        {['Left', 'Right'].map(label => <PlayerPeriodControl key={label} label={label} period={period}
            today={period.to} seasons={[2026]} onChange={() => {}} />)}
    </div>
    <CommissionerSettingsScreen />
</>)

function PendingClaim() {
    const [cancelled, cancel] = useState(false)
    if (cancelled) return null
    return <div style={{ display: 'flex', justifyContent: 'center' }}>
        <LockedAssetNotice locks={[{ assetKind: 'player', assetId: 'starter', sourceKind: 'claim', sourceId: 'pending', reason: 'Pending claim' }]} />
        <Button title="Cancel" size="sm" onClick={() => cancel(true)} />
    </div>
}
