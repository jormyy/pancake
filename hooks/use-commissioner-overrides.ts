import { useFacts } from '@/hooks/use-facts'
import { useScope, type ScopeTicket } from '@/hooks/use-scope'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { useEffect, useRef, useState } from 'react'
import { adjustFaabBalance, overrideWeeklyAddCount } from '@/lib/league'
import { showAlert, showSuccess } from '@/lib/alert'
import { decide } from '@/lib/decision'

export function useCommissionerOverrides(
    ownerId: string | null,
    leagueId: string | undefined,
    members: { id: string }[],
) {
    const ownerKey = ownerId && leagueId ? `${ownerId}:${leagueId}` : null
    const owner = useScope(ownerKey)
    const facts = useFacts({ league: leagueId })
    const membersRef = useRef(members)
    membersRef.current = members
    const activeMutationRef = useRef<ScopeTicket | null>(null)
    const [fieldsOwnerKey, setFieldsOwnerKey] = useState(ownerKey)
    const [memberId, setMemberId] = useState<string | null>(null)
    const [faab, setFaab] = useState('')
    const [adds, setAdds] = useState('')
    const [saving, setSaving] = useState<ScopeTicket | null>(null)
    const recipient = useScope(ownerKey, memberId)

    useEffect(() => {
        setFieldsOwnerKey(ownerKey)
        setMemberId(membersRef.current[0]?.id ?? null)
        setFaab('')
        setAdds('')
    }, [ownerKey])

    useEffect(() => {
        if (!members.some((member) => member.id === memberId)) setMemberId(members[0]?.id ?? null)
    }, [memberId, members])

    const saveValue = async (
        value: string,
        label: string,
        update: (numericValue: number) => Promise<unknown>,
        clear: () => void,
    ) => {
        if (!ownerKey) return
        const decision = decide('save the override', facts.ticket())
        if (!decision.stands()) return
        if (activeMutationRef.current?.live()) { decision.stop('Another override is still being sent. Try again in a moment.'); return }
        const normalized = value.trim()
        const numericValue = /^\d+$/.test(normalized) ? Number(normalized) : Number.NaN
        if (!Number.isSafeInteger(numericValue) || numericValue < 0) {
            showAlert('Invalid', `${label} must be 0 or more.`)
            return
        }
        // The write belongs to the league, but only the submitted team still owns the draft.
        const mutation = owner.latest()
        const draft = recipient.latest()
        activeMutationRef.current = mutation
        setSaving(mutation)
        try {
            await update(numericValue)
            draft.commit(() => {
                clear()
                showSuccess('Done', `${label} updated.`)
            })
        } catch (error) {
            decision.fail(error, draft.live())
        } finally {
            mutation.commit(() => {
                activeMutationRef.current = null
                setSaving(null)
            })
        }
    }

    const ownsFields = fieldsOwnerKey === ownerKey
    useUnsentFormUpdate(Boolean(ownerKey && ownsFields && (faab || adds)), 'commissioner override form')

    return {
        overrideAdds: ownsFields ? adds : '',
        overrideFaab: ownsFields ? faab : '',
        overrideMemberId: ownsFields ? memberId : null,
        overrideSaving: saving?.live() ?? false,
        setOverrideAdds: setAdds,
        setOverrideFaab: setFaab,
        setOverrideMemberId: setMemberId,
        handleFaabOverride: () => {
            if (!ownerKey || !leagueId || !memberId || !ownsFields) return Promise.resolve()
            return saveValue(faab, 'FAAB balance', (balance) => adjustFaabBalance(leagueId, memberId, balance), () => setFaab(current => current === faab ? '' : current))
        },
        handleAddCountOverride: () => {
            if (!ownerKey || !leagueId || !memberId || !ownsFields) return Promise.resolve()
            return saveValue(adds, 'Weekly add count', (count) => overrideWeeklyAddCount(leagueId, memberId, count), () => setAdds(current => current === adds ? '' : current))
        },
    }
}
