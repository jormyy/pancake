import { useRef } from 'react'
import { feedbackBridge } from '@/components/ui/feedback'
import { useScope } from '@/hooks/use-scope'
import { holdPwaUpdate } from '@/lib/pwa-update-guard'

type Prompt = { title: string; message: string; confirmText: string; cancelText?: string }

export function useRosterConfirmation(...identity: readonly unknown[]) {
    const scope = useScope(...identity)
    const asking = useRef(false)
    return async (prompt: Prompt, proceed: () => void) => {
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
            if (approved) ticket.commit(proceed)
        } finally {
            asking.current = false
            release()
        }
    }
}
