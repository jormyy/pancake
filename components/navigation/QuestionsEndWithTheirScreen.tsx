import { useEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router'
import { feedbackBridge } from '@/components/ui/feedback'

/**
 * Answers No to a question once the screen that asked it is left, so it cannot act over another one.
 * Render it before the screens: the next screen may ask its own question as it opens.
 */
export function QuestionsEndWithTheirScreen() {
    const { key, pathname } = useLocation()
    const type = useNavigationType()
    const shown = useRef({ key, pathname })
    useEffect(() => {
        const last = shown.current
        if (last.key === key) return
        shown.current = { key, pathname }
        // A screen also replaces its own address, as when it notes the open tab or item.
        if (type !== 'REPLACE' || last.pathname !== pathname) feedbackBridge.api?.declineQuestions()
    }, [key, pathname, type])
    return null
}
