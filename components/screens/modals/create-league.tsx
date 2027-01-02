import { useSending } from '@/hooks/use-sending'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'

import { useEffect, useRef, useState } from 'react'
import { useAuth } from '@/hooks/use-auth'
import { useLeagueContext } from '@/contexts/league-context'
import { createLeague } from '@/lib/league'
import styles from './create-league.module.css'
import { Button, Input } from '@/components/ui'
import { ModalForm, modalFormStyles, useCompactFormLayout } from '@/components/ui/ModalForm'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { isSending } from '@/lib/sending'
import { getErrorMessage, SendError } from '@/lib/shared/errors'
import { useGoBack } from '@/components/ui/useGoBack'
import { shareInviteMessage } from '@/lib/invite-share'
import { clearEditorDraft, readEditorDraft, saveEditorDraft } from '@/lib/editor-draft'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { decide } from '@/lib/decision'
import { createRequestId } from '@/lib/api-client'

const confirmationKind = 'created-league'
const isInviteCode = (value: unknown): value is string => typeof value === 'string' && value.length > 0

export default function CreateLeagueScreen() {
    const { user } = useAuth()
    const { refresh } = useLeagueContext()
    const goBack = useGoBack('/profile')
    const [leagueName, setLeagueName] = useState('')
    const [teamName, setTeamName] = useState('')
    const [auctionBudget, setAuctionBudget] = useState('200')
    const typed = Boolean(leagueName || teamName || auctionBudget !== '200')
    const { target: creating, run: send } = useSending('league:create', sent => { if (sent && !typed) goBack() })
    // Any name may be typed, and a plus sign would split the name of what is being sent.
    const createTarget = encodeURIComponent(leagueName.trim())
    const loading = isSending(creating, createTarget)
    const [error, setError] = useState<string | null>(null)
    const [confirmation, setConfirmation] = useState<{ owner: string; generation: number; code: string | null; recoverable: boolean } | null>(null)
    const owner = user?.id
    const currentConfirmation = confirmation?.owner === owner && confirmation?.generation === sessionGeneration() ? confirmation : null
    const restoredCode = owner ? readEditorDraft(confirmationKind, owner, isInviteCode) : null
    const inviteCode = currentConfirmation?.code ?? restoredCode
    const recoverable = currentConfirmation?.recoverable ?? Boolean(restoredCode)
    useUnsentFormUpdate(inviteCode ? !recoverable : typed, 'create league form')
    const activeRef = useRef(true)
    useEffect(() => {
        activeRef.current = true
        return () => {
            activeRef.current = false
            if (owner) clearEditorDraft(confirmationKind, owner)
        }
    }, [owner])

    function dismiss() {
        if (owner) clearEditorDraft(confirmationKind, owner)
        goBack()
    }
    // A league can be there although no answer came back. Asking again with the same id finds it, and never makes a second one.
    const asked = useRef({ terms: '', requestId: '' })
    const sharingRef = useRef(false)
    const isCompactLandscape = useCompactFormLayout()

    async function handleCreate() {
        if (loading || inviteCode || !owner) return
        const generation = sessionGeneration()
        if (!leagueName.trim() || !teamName.trim()) {
            setError('League name and team name are required.')
            return
        }
        const budget = Number(auctionBudget)
        if (!/^\d+$/.test(auctionBudget.trim()) || !Number.isSafeInteger(budget)) {
            setError('Enter the auction budget in whole dollars.')
            return
        }
        if (budget < 100) {
            setError('Auction budget must be at least $100.')
            return
        }
        const terms = JSON.stringify([owner, leagueName.trim(), teamName.trim(), budget])
        if (asked.current.terms !== terms) asked.current = { terms, requestId: createRequestId() }
        const { requestId } = asked.current
        const decision = decide('create the league')
        await send(decision, createTarget, async write => {
            setError(null)
            try {
                const league = await write(() => createLeague(owner, leagueName.trim(), teamName.trim(), budget), { requestId })
                if (generation !== sessionGeneration()) return
                if (activeRef.current) {
                    const saved = saveEditorDraft(confirmationKind, owner, league.invite_code)
                    setConfirmation({ owner, generation, code: league.invite_code, recoverable: saved })
                }
                await refresh()
                return true
            } catch (e) {
                if (activeRef.current && !(e instanceof SendError)) setError(getErrorMessage(e) ?? 'Something went wrong.')
                else decision.fail(e)
            }
        })
    }

    async function handleShare() {
        if (sharingRef.current) return
        sharingRef.current = true
        try {
            await shareInviteMessage(`Join my dynasty basketball league on Pancake! Invite code: ${inviteCode}`)
        } finally {
            sharingRef.current = false
        }
    }

    if (inviteCode) {
        return (
            <>
                <ModalScreen title="League created" onBack={dismiss}>
                    <div className={isCompactLandscape ? styles.compactSuccessContainer : styles.successContainer}>
                        <div className={isCompactLandscape ? styles.compactSuccessCopy : styles.successCopy}>
                            <span className={styles.successSub}>Share this code with your managers.</span>
                            <div className={styles.codeBox}>
                                <span className={styles.codeText}>{inviteCode}</span>
                            </div>
                        </div>
                        <div className={isCompactLandscape ? styles.compactSuccessActions : styles.successActions}>
                            <Button title="Share Invite Code" icon="ios-share" onClick={handleShare} fullWidth aria-label="Share invite code" />
                            <Button title="Done" variant="secondary" onClick={dismiss} fullWidth aria-label="Done" />
                        </div>
                    </div>
                </ModalScreen>
            </>
        )
    }

    const leagueField = (
        <Input
            label="League name"
            placeholder="e.g. Hoops Dynasty"
            value={leagueName}
            onChange={setLeagueName}
            aria-label="League name"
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
    const budgetField = (
        <Input
            label="Auction budget per team ($)"
            placeholder="200"
            inputMode="numeric"
            value={auctionBudget}
            onChange={setAuctionBudget}
            aria-label="Auction budget per team"
            hint={isCompactLandscape ? undefined : 'Every manager gets the same budget.'}
            containerStyle={isCompactLandscape ? modalFormStyles.compactField : undefined}
        />
    )
    const createButton = (
        <Button title="Create" size="sm" onClick={handleCreate} loading={loading} aria-label="Create league" />
    )

    return (
        <>
            <ModalScreen title="Create League" onBack={dismiss} actions={createButton}>
                <ModalForm compact={isCompactLandscape} rowFields={[leagueField, teamField]} error={error}>{budgetField}</ModalForm>
            </ModalScreen>
        </>
    )
}
