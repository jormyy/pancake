import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { ParticipantTradePanel } from '@/components/trades/ParticipantTradePanel'
import { Page } from '@/components/ui/Page'
import { storedDraftYear } from '@/lib/picks'
import type { TradeParticipantView } from '@/lib/trade-ui-model'
import { rosterPlayer } from '@/tests/helpers/fixtures'
import fonts from '@/web/fonts.css?inline'

const teams: Record<string, string> = {
    home: 'Bay City',
    west: 'WEST HARBOR WOLVES & NORTHWOOD WARRIORS',
    east: 'Eastside Falcons',
}
const player = rosterPlayer()
player.players.display_name = 'Jordan Smith'
const sender: TradeParticipantView = {
    memberId: 'home',
    destinationIds: ['west', 'east'],
    defaultDestinationId: 'west',
    roster: [player],
    picks: [
        {
            kind: 'pick',
            pickId: 'first',
            seasonYear: storedDraftYear(2028),
            round: 1,
            originalTeamName: teams.home,
        },
    ],
    selectedPlayerIds: new Set([player.players.id]),
    selectedPickIds: new Set(['first']),
    playerDestinationIds: { [player.players.id]: 'west' },
    pickDestinationIds: { first: 'west' },
    faabInputs: {},
}

export default function TradeRoute() {
    const [participant, setParticipant] = useState(sender)
    const route =
        (field: 'playerDestinationIds' | 'pickDestinationIds') =>
        (member: string, asset: string, destination: string) => {
            if (member !== sender.memberId) throw new Error(`Unexpected sender: ${member}`)
            setParticipant((current) => ({
                ...current,
                [field]: { ...current[field], [asset]: destination },
            }))
        }
    return (
        <MemoryRouter>
            <Page title="Propose trade" padded>
                <style>{fonts}</style>
                <ParticipantTradePanel
                    participant={participant}
                    myMemberId={sender.memberId}
                    participantName={(id) => teams[id]}
                    faabEnabled={false}
                    avgMap={new Map()}
                    avgStatsMap={new Map()}
                    blockedPlayerIds={new Set()}
                    blockedPickIds={new Set()}
                    onTogglePlayer={() => {}}
                    onTogglePick={() => {}}
                    onPlayerDestinationChange={route('playerDestinationIds')}
                    onPickDestinationChange={route('pickDestinationIds')}
                    onFaabChange={() => {}}
                />
            </Page>
        </MemoryRouter>
    )
}
