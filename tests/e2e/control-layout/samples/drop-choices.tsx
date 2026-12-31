import { useState } from 'react'
import { DropPlayerPickerModal } from '@/components/DropPlayerPickerModal'
import type { RosterLocation } from '@/lib/roster-capacity'
import { rosterPlayer } from '@/tests/helpers/fixtures'

function choice(id: string, name: string, slot: RosterLocation, locked = false) {
    return rosterPlayer({
        id,
        is_on_ir: slot === 'ir',
        is_on_taxi: slot === 'taxi',
        players: {
            ...rosterPlayer().players,
            id: `player-${id}`,
            display_name: name,
            nba_team: 'BAY',
            eligible_positions: ['PG', 'SG'],
            injury_status: slot === 'ir' ? 'Out' : null,
        },
        assetLocks: locked
            ? [
                  {
                      assetKind: 'player',
                      assetId: `player-${id}`,
                      sourceKind: 'trade',
                      sourceId: 'pending',
                      reason: 'Pending trade',
                  },
              ]
            : [],
    })
}

const roster = [
    choice('bench', 'Casey North', 'active'),
    choice('ir-a', 'Alexandra Montgomery-Jones', 'ir'),
    choice('ir-b', 'Alexandra Montgomery-Jordan', 'ir', true),
    choice('taxi-a', 'Cameron Westbrook-Martin', 'taxi'),
    choice('taxi-b', 'Cameron Westbrook-Mason', 'taxi', true),
]

export default function DropChoices() {
    const [title, setTitle] = useState('Add Terry Lane')
    return (
        <DropPlayerPickerModal
            visible
            title={title}
            roster={roster}
            dropping={null}
            destinations={(row) => ({ active: true, ir: row.is_on_ir, taxi: row.is_on_taxi })}
            onDrop={(row, destination = 'active') => setTitle(`${row.id} to ${destination}`)}
            onCancel={() => {}}
        />
    )
}
