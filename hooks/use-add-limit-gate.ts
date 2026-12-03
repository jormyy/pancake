import { useCallback } from 'react'
import { showAlert } from '@/lib/alert'
import { ADD_LIMIT_BLOCKED_TITLE, addLimitBlockedReason, type AddLimitSource } from '@/lib/pickup'

type AddLimitGateOptions = {
    transactionState: AddLimitSource | null | undefined
    refresh?: () => void
}

export function useAddLimitGate({ transactionState, refresh }: AddLimitGateOptions) {
    const addBlockedReason = addLimitBlockedReason(transactionState)

    const explainBlock = useCallback(() => {
        if (!addBlockedReason) return false
        showAlert(ADD_LIMIT_BLOCKED_TITLE, addBlockedReason)
        refresh?.()
        return true
    }, [addBlockedReason, refresh])

    return { addBlockedReason, explainBlock }
}
