import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { useLeagueContext } from '@/contexts/league-context'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { useAuth } from '@/hooks/use-auth'
import { publishLeagueAnnouncement } from '@/lib/notification-preferences'
import { holdPwaUpdate } from '@/lib/pwa-update-guard'
import { decide } from '@/lib/decision'
import { useSending } from '@/hooks/use-sending'
import { isSending } from '@/lib/sending'
import { UnconfirmedError } from '@/lib/shared/errors'
import styles from './NotificationAnnouncementComposer.module.css'

const FIELD = { flex: 1, minWidth: 0 }

export function NotificationAnnouncementComposer() {
    const { current, currentLeague, membershipValidated, isCommissioner } = useLeagueContext()
    const { user } = useAuth()
    const key = membershipValidated && isCommissioner && user && current && currentLeague ? `${user.id}:${sessionGeneration()}:${current.id}:${currentLeague.id}` : null
    const latest = useRef(key)
    latest.current = key
    const open = useRef(true)
    useEffect(() => { open.current = true; return () => { open.current = false } }, [])
    const [state, setState] = useState({ key, body: '', requestId: crypto.randomUUID(), status: '' })
    const { target: sending, run: send } = useSending(currentLeague ? `league:announcement:${currentLeague.id}` : null)
    const owned = state.key === key
    const body = owned ? state.body : ''
    // Any words may be typed, and a plus sign would split the name of what is being sent.
    const target = encodeURIComponent(body.trim())
    const busy = isSending(sending, target)
    const hasInput = body.length > 0
    useEffect(() => key && hasInput ? holdPwaUpdate('announcement editor') : undefined, [key, hasInput])
    if (!key || !currentLeague) return null
    function change(text: string) {
        setState({ key, body: text, requestId: crypto.randomUUID(), status: '' })
    }
    async function publish() {
        if (!body.trim() || !currentLeague) return
        const requestId = state.requestId
        const decision = decide('publish your announcement')
        await send(decision, target, async write => {
            setState(value => ({ ...value, status: '' }))
            try {
                await write(() => publishLeagueAnnouncement(currentLeague.id, body, requestId), requestId)
                if (latest.current === key) setState({ key, body: '', requestId: crypto.randomUUID(), status: 'Published' })
            } catch (error) {
                const unconfirmed = error instanceof UnconfirmedError
                if (latest.current === key && !unconfirmed) setState(value => ({ ...value, status: 'Publish failed. Retry.' }))
                if (unconfirmed || !open.current || latest.current !== key) decision.fail(error)
            }
        })
    }
    return <div className={styles.group}>
        <div className={styles.row}>
            <Input aria-label="League announcement" placeholder="League announcement"
                value={body} onChange={change} readOnly={busy} maxLength={500} containerStyle={FIELD} />
            <Button title={busy ? 'Sending…' : 'Publish'} aria-label="Publish announcement" loading={busy}
                disabled={busy || !body.trim()} onClick={() => void publish()} />
        </div>
        {owned && state.status ? <span role="status" className={styles.meta}>{state.status}</span> : null}
        {owned && state.status === 'Published' ? <span className={styles.meta}>Members see this in the app. Only members who turned on Commissioner messages also get a push.</span> : null}
    </div>
}
