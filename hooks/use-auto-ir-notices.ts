import { useCallback, useEffect, useRef, useState } from 'react'
import { onLifecycle, readsAllowed } from '@/lib/lifecycle'
import { readAutoIrNotices } from '@/lib/lineup/ir-notice-read'
import type { IrNotice } from '@/lib/lineup/ir-notices'

export function useAutoIrNotices({ leagueId, seasonId, ownerKey, online }: {
    leagueId: string | null
    seasonId: string | null
    ownerKey: string | null
    online: boolean
}) {
    const key = ownerKey && seasonId ? `${ownerKey}:${seasonId}` : null
    const [state, setState] = useState<{ key: string | null; notices: IrNotice[] }>({ key: null, notices: [] })
    const requestRef = useRef(0)
    const readingRef = useRef<string | null>(null)

    const refresh = useCallback(async () => {
        if (!leagueId || !seasonId || !key || !online || !readsAllowed()) return
        const requestId = ++requestRef.current
        readingRef.current = key
        try {
            const result = await readAutoIrNotices(leagueId, seasonId)
            if (requestRef.current !== requestId) return
            setState({ key, notices: result.enabled ? result.notices : [] })
        } catch {
            if (requestRef.current === requestId) setState({ key, notices: [] })
        } finally {
            if (requestRef.current === requestId) readingRef.current = null
        }
    }, [leagueId, seasonId, key, online])

    useEffect(() => { void refresh() }, [refresh])

    // Returning to the page fires both focus and visible; the read already out answers the second.
    useEffect(() => onLifecycle(['focus', 'visible'], () => { if (readingRef.current !== key) void refresh() }), [refresh, key])

    useEffect(() => () => { requestRef.current += 1 }, [])

    return { notices: state.key === key ? state.notices : [], refresh }
}
