import type { ReactNode } from 'react'
import { ScreenFrame } from '@/components/ui/ScreenFrame'
import { ScrollArea } from '@/components/ui/ScrollArea'
import styles from './PromptFrame.module.css'

type PromptFrameProps = {
    children: ReactNode
    fullScreen?: boolean
    framed?: boolean
    cardMaxWidth?: number
    /** Wider side padding inside the card. */
    roomy?: boolean
}

// The scroller fills the frame from a zero basis, as its React Native `flex: 1` did.
const SCROLLER = { flex: 1 }

export function PromptFrame({
    children,
    fullScreen = true,
    framed,
    cardMaxWidth = 440,
    roomy = false,
}: PromptFrameProps) {
    const carded = fullScreen || framed
    const card = carded
        ? <div className={roomy ? styles.cardRoomy : styles.card} style={{ maxWidth: cardMaxWidth }}>{children}</div>
        : <div className={styles.plain}>{children}</div>

    if (!fullScreen) {
        return <div className={styles.inner}>{card}</div>
    }

    return (
        <ScreenFrame className={styles.container}>
            <ScrollArea style={SCROLLER} contentClassName={styles.fullScreenContent}>
                {card}
            </ScrollArea>
        </ScreenFrame>
    )
}
