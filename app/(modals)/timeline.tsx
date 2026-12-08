import { Component, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { Button } from '@/components/ui/Button'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { useGoBack } from '@/components/ui/useGoBack'
import TimelineScreen from '@/components/timeline/TimelineScreen'
import { spacing, textStyles } from '@/constants/tokens'

function TimelineFrame({ children }: { children: ReactNode }) {
    const goBack = useGoBack('/roster')
    return <ModalScreen title="Timeline" onBack={goBack}>{children}</ModalScreen>
}

export default class TimelineRoute extends Component<object, { failed: boolean }> {
    state = { failed: false }
    static getDerivedStateFromError() { return { failed: true } }
    render() {
        if (this.state.failed) return <TimelineFrame><View style={{ padding: spacing.lg, gap: spacing.md }}>
            <Text style={textStyles.body} accessibilityRole="alert">The season timeline could not load.</Text>
            <Button title="Retry timeline" onPress={() => this.setState({ failed: false })} />
        </View></TimelineFrame>
        return <TimelineFrame><TimelineScreen /></TimelineFrame>
    }
}
