import { useRef } from 'react'
import { feedbackBridge } from '@/components/ui/feedback'
import type { Confirmed } from '@/lib/confirmed-action'
import { useScope } from '@/hooks/use-scope'
import type { RosterPlayer } from '@/lib/roster'
import { holdPwaUpdate } from '@/lib/pwa-update-guard'

type Decision<T> = T extends string ? Confirmed<'cancel'> : Confirmed<'drop', T>

type Prompt = { title: string; message: string; confirmText: string; cancelText?: string }

export function useRosterConfirmation(...identity: readonly unknown[]) {
    const scope = useScope(...identity)
    const asking = useRef(false)
    return async <T extends RosterPlayer | string>(target: T, prompt: Prompt, proceed: (target: Decision<T>) => void | Promise<void>) => {
        // Feedback queues requests, so a second tap must not enqueue a second decision.
        if (asking.current) return
        asking.current = true
        const ticket = scope.latest()
        const release = holdPwaUpdate('confirmation')
        try {
            const api = feedbackBridge.api
            const approved = api
                ? await api.confirm({ ...prompt, destructive: true })
                : window.confirm(`${prompt.title}\n\n${prompt.message}`)
            // Activation checks the game lock before its write acquires a separate update hold.
            if (approved && ticket.live()) await proceed(target as Decision<T>)
        } finally {
            asking.current = false
            release()
        }
    }
}
