import { Component, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { useGoBack } from '@/components/ui/useGoBack'
import TimelineScreen from '@/components/timeline/TimelineScreen'
import styles from './timeline.module.css'

function TimelineFrame({ children }: { children: ReactNode }) {
    const goBack = useGoBack('/roster')
    return <ModalScreen title="Timeline" onBack={goBack}>{children}</ModalScreen>
}

export default class TimelineRoute extends Component<object, { failed: boolean }> {
    state = { failed: false }
    static getDerivedStateFromError() { return { failed: true } }
    render() {
        if (this.state.failed) return <TimelineFrame><div className={styles.failed}>
            <span className={styles.message} role="alert">The season timeline could not load.</span>
            <Button title="Retry timeline" onPress={() => this.setState({ failed: false })} />
        </div></TimelineFrame>
        return <TimelineFrame><TimelineScreen /></TimelineFrame>
    }
}
