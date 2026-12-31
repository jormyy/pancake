import { useState } from 'react'
import { DropPlayerPickerModal } from '@/components/DropPlayerPickerModal'
import { rosterPlayer } from '@/tests/helpers/fixtures'

const roster = Array.from({ length: 16 }, (_, i) =>
    rosterPlayer({
        id: `roster-${i}`,
        is_on_taxi: i === 15,
        players: { ...rosterPlayer().players, id: `player-${i}`, display_name: `Player ${i}` },
    }),
)

export default function Overflow() {
    const [title, select] = useState('Add Jamie Lake')
    return (
        <DropPlayerPickerModal
            visible
            title={title}
            roster={roster}
            dropping={null}
            destinations={(row) => ({ active: !row.is_on_taxi, taxi: row.is_on_taxi, ir: false })}
            onDrop={(row, destination) => select(`${row.players.display_name} to ${destination}`)}
            onCancel={() => {}}
        />
    )
}
