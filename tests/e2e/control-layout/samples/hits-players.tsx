import { TransactionHistory } from '@/components/player/TransactionHistory'
import { RosterTrimBanner } from '@/components/roster/RosterTrimBanner'
import { rosterPlayer } from '@/tests/helpers/fixtures'
import fonts from '@/web/fonts.css?inline'

const injured = rosterPlayer()
injured.players.injury_status = 'Out'
const transactions = Array.from({ length: 20 }, (_, i) => ({
    id: `tx-${i}`,
    transactionType: 'waiver_add',
    label: 'Claimed',
    teamName: 'Harbor City',
    occurredAt: `2026-10-${31 - i}T22:30:00Z`,
}))

export default function Players() {
    return (
        <>
            <style>{fonts}</style>
            <RosterTrimBanner
                players={[injured]}
                excess={1}
                irAvailable
                busyId={null}
                onDrop={() => {}}
                onMoveToIR={() => {}}
            />
            <TransactionHistory
                playerId={injured.players.id}
                leagueId="league"
                transactions={transactions}
            />
        </>
    )
}
