import { DropPlayerPickerModal } from '@/components/DropPlayerPickerModal'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { useRosterHoldCheck } from '@/hooks/use-roster-hold-check'
import type { useQuickAdd } from '@/hooks/use-quick-add'
import { partitionRoster, type RosterLimits } from '@/lib/roster-capacity'

export function QuickAddModals({ quickAdd, memberId, limits, allowIR = true }: {
    quickAdd: ReturnType<typeof useQuickAdd>
    memberId: string | undefined
    limits: RosterLimits | null
    allowIR?: boolean
}) {
    const holdCheck = useRosterHoldCheck({
        memberId,
        addPlayerId: quickAdd.dropPickerPlayer?.id ?? null,
        enabled: quickAdd.dropPickerPlayer != null,
    })
    const pickup = quickAdd.dropPickerPlayer
    const irRoster = partitionRoster(quickAdd.irModal?.roster ?? [])
    return <>
        <DropPlayerPickerModal
            visible={quickAdd.dropPickerPlayer !== null}
            title={`Add ${quickAdd.dropPickerPlayer?.display_name ?? 'player'}`}
            roster={quickAdd.myRoster}
            dropping={quickAdd.dropping ?? (pickup && quickAdd.isAdding(pickup.id) ? pickup.id : null)}
            onDrop={quickAdd.handleDropAndAdd}
            destinations={quickAdd.dropDestinations}
            onAdd={quickAdd.taxiAvailable && quickAdd.canAddActive ? quickAdd.handleAddActive : undefined}
            onAddToTaxi={quickAdd.taxiAvailable ? quickAdd.handleAddToTaxi : undefined}
            irMoveCandidates={quickAdd.irMoveCandidates}
            onMoveToIR={quickAdd.handleMoveToIRAndAdd}
            holdConflicts={holdCheck.conflicts}
            onUndoHold={holdCheck.undoAcceptance}
            undoingHoldTradeId={holdCheck.undoingTradeId}
            holdNotice={holdCheck.undoNotice}
            onCancel={() => quickAdd.setDropPickerPlayer(null)}
        />
        <IRResolutionModal
            key={`${memberId}:${quickAdd.irModal?.action}:${quickAdd.irModal?.pendingPlayer.id}`}
            visible={quickAdd.irModal !== null}
            serverMessage={quickAdd.irModal?.serverMessage}
            ineligibleIR={quickAdd.irModal?.ineligible ?? []}
            activeRoster={irRoster.active}
            rosterSize={limits?.rosterSize}
            pendingPlayerName={quickAdd.irModal?.pendingPlayer.display_name ?? ''}
            onActivate={quickAdd.handleIRActivate}
            onDrop={quickAdd.handleResolutionDrop}
            onMoveToIR={quickAdd.handleResolutionMoveToIR}
            irAvailable={limits != null && irRoster.ir.length < limits.irSlots}
            allowIR={allowIR}
            irOverLimit={limits != null && (limits.irSlots === 0 || irRoster.ir.length > limits.irSlots)}
            onDropAndActivate={quickAdd.handleDropAndIRActivate}
            onSwapWithInjured={quickAdd.handleSwapWithInjured}
            onCancel={() => quickAdd.setIrModal(null)}
        />
    </>
}
