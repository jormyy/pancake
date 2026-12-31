import { useInsertionEffect } from 'react'
import { holdPwaUpdate } from '@/lib/pwa-update-guard'

export function useUnsentFormUpdate(hasChanges: boolean, reason: string) {
    // Activity disconnects layout and passive effects while keeping the edit. An insertion
    // effect keeps the hold until the edit is cleared or the form actually unmounts.
    useInsertionEffect(() => (hasChanges ? holdPwaUpdate(reason) : undefined), [hasChanges, reason])
}
