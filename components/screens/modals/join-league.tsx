import { useScope } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'

import { useState } from 'react'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueContext } from '@/contexts/league-context'
import { joinLeague } from '@/lib/league'
import { fontWeight, typeScale } from '@/constants/tokens'
import { Button, Input } from '@/components/ui'
import { ModalForm, modalFormStyles, useCompactFormLayout } from '@/components/ui/ModalForm'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { isSending } from '@/lib/sending'
import { getErrorMessage, UnconfirmedError } from '@/lib/shared/errors'
import { decide } from '@/lib/decision'
import { useGoBack } from '@/components/ui/useGoBack'

export default function JoinLeagueScreen() {
    const { user } = useAuth()
    const visit = useScope(user?.id)
    const { refresh } = useLeagueContext()
    const goBack = useGoBack('/profile')
    const [inviteCode, setInviteCode] = useState('')
    const [teamName, setTeamName] = useState('')
    const typed = Boolean(inviteCode || teamName)
    const { target: joining, run: send } = useSending('league:join', sent => { if (sent && !typed) goBack() })
    const [error, setError] = useState<string | null>(null)
    useUnsentFormUpdate(typed, 'join league form')
    const isCompactLandscape = useCompactFormLayout()

    // Any code may be typed, and a plus sign would split the name of what is being sent.
    const joinTarget = encodeURIComponent(inviteCode.trim())

    async function handleJoin() {
        if (!inviteCode.trim() || !teamName.trim()) {
            setError('Invite code and team name are required.')
            return
        }
        const decision = decide('join the league')
        await send(decision, joinTarget, async write => {
            const ticket = visit.latest()
            setError(null)
            try {
                await write(() => joinLeague(inviteCode.trim(), user!.id, teamName.trim()))
            } catch (e) {
                if (e instanceof UnconfirmedError || !ticket.commit(() => setError(getErrorMessage(e) ?? 'Something went wrong.'))) decision.fail(e)
                return false
            }
            await refresh()
            ticket.commit(goBack)
            return true
        })
    }

    const codeField = (
        <Input
            label="Invite code"
            placeholder="16-character code"
            autoCapitalize="characters"
            autoCorrect={false}
            value={inviteCode}
            onChange={(t) => setInviteCode(t.toUpperCase())}
            aria-label="Invite code"
            style={styles.codeInput}
            containerStyle={isCompactLandscape ? modalFormStyles.compactField : undefined}
        />
    )
    const teamField = (
        <Input
            label="Your team name"
            placeholder="e.g. Buckets BC"
            value={teamName}
            onChange={setTeamName}
            aria-label="Your team name"
            containerStyle={isCompactLandscape ? modalFormStyles.compactField : undefined}
        />
    )

    return (
        <>
            <ModalScreen
                title="Join League"
                onBack={() => goBack()}
                actions={<Button title="Join" size="sm" onClick={handleJoin} loading={isSending(joining, joinTarget)} aria-label="Join league" />}
            >
                <ModalForm compact={isCompactLandscape} rowFields={[codeField, teamField]} error={error} />
            </ModalScreen>
        </>
    )
}

const styles = {
    codeInput: {
        ...typeScale.heading,
        fontWeight: fontWeight.bold,
        textAlign: 'center',
    },
} as const
