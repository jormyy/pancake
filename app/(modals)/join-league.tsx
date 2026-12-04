import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { StyleSheet } from 'react-native'
import { Stack } from 'expo-router'
import { useState } from 'react'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueContext } from '@/contexts/league-context'
import { joinLeague } from '@/lib/league'
import { fontWeight, typeScale } from '@/constants/tokens'
import { Button, Input } from '@/components/ui'
import { ModalForm, modalFormStyles, useCompactFormLayout } from '@/components/ui/ModalForm'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { getErrorMessage } from '@/lib/shared/errors'
import { useGoBack } from '@/components/ui/useGoBack'

export default function JoinLeagueScreen() {
    const { user } = useAuth()
    const { refresh } = useLeagueContext()
    const goBack = useGoBack('/profile')
    const [inviteCode, setInviteCode] = useState('')
    const [teamName, setTeamName] = useState('')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    useUnsentFormUpdate(Boolean(inviteCode || teamName), 'join league form')
    const isCompactLandscape = useCompactFormLayout()

    async function handleJoin() {
        if (!inviteCode.trim() || !teamName.trim()) {
            setError('Invite code and team name are required.')
            return
        }
        setLoading(true)
        setError(null)
        try {
            await joinLeague(inviteCode.trim(), user!.id, teamName.trim())
            await refresh()
            goBack()
        } catch (e) {
            setError(getErrorMessage(e) ?? 'Something went wrong.')
        } finally {
            setLoading(false)
        }
    }

    const codeField = (
        <Input
            label="Invite code"
            placeholder="16-character code"
            autoCapitalize="characters"
            autoCorrect={false}
            value={inviteCode}
            onChangeText={(t) => setInviteCode(t.toUpperCase())}
            accessibilityLabel="Invite code"
            style={styles.codeInput}
            containerStyle={isCompactLandscape ? modalFormStyles.compactField : undefined}
        />
    )
    const teamField = (
        <Input
            label="Your team name"
            placeholder="e.g. Buckets BC"
            value={teamName}
            onChangeText={setTeamName}
            accessibilityLabel="Your team name"
            containerStyle={isCompactLandscape ? modalFormStyles.compactField : undefined}
        />
    )

    return (
        <>
            <Stack.Screen options={{ title: 'Join League', presentation: 'modal', headerShown: false }} />
            <ModalScreen
                title="Join League"
                onBack={() => goBack()}
                actions={<Button title="Join" size="sm" onPress={handleJoin} loading={loading} accessibilityLabel="Join league" />}
            >
                <ModalForm compact={isCompactLandscape} rowFields={[codeField, teamField]} error={error} />
            </ModalScreen>
        </>
    )
}

const styles = StyleSheet.create({
    codeInput: {
        ...typeScale.heading,
        fontWeight: fontWeight.bold,
        textAlign: 'center',
    },
})
