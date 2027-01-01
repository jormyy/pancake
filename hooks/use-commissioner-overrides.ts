import { useFacts } from '@/hooks/use-facts'
import { useScope } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { isSending } from '@/lib/sending'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { useEffect, useRef, useState } from 'react'
import { adjustFaabBalance, overrideWeeklyAddCount } from '@/lib/league'
import { showAlert, showSuccess } from '@/lib/alert'
import { decide, type Decision } from '@/lib/decision'

export function useCommissionerOverrides(
    ownerId: string | null,
    leagueId: string | undefined,
    members: { id: string }[],
    authorize?: (decision: Decision) => Promise<boolean>,
) {
    const ownerKey = ownerId && leagueId ? `${ownerId}:${leagueId}` : null
    const facts = useFacts({ league: leagueId })
    const membersRef = useRef(members)
    membersRef.current = members
    const [fieldsOwnerKey, setFieldsOwnerKey] = useState(ownerKey)
    const [memberId, setMemberId] = useState<string | null>(null)
    const [faab, setFaab] = useState('')
    const [adds, setAdds] = useState('')
    const { target: changing, run: send } = useSending(leagueId ? `league:${leagueId}` : null)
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
        const normalized = value.trim()
        const numericValue = /^\d+$/.test(normalized) ? Number(normalized) : Number.NaN
        if (!Number.isSafeInteger(numericValue) || numericValue < 0) {
            showAlert('Invalid', `${label} must be 0 or more.`)
            return
        }
        // The write belongs to the league, but only the submitted team still owns the draft.
        await send(decision, `${label}:${memberId}`, async write => {
            const draft = recipient.latest()
            try {
                if (authorize && !await authorize(decision)) return
                await write(() => update(numericValue))
                draft.commit(() => {
                    clear()
                    showSuccess('Done', `${label} updated.`)
                })
            } catch (error) {
                decision.fail(error, draft.live())
            }
        })
    }

    const ownsFields = fieldsOwnerKey === ownerKey
    useUnsentFormUpdate(Boolean(ownerKey && ownsFields && (faab || adds)), 'commissioner override form')

    return {
        overrideAdds: ownsFields ? adds : '',
        overrideFaab: ownsFields ? faab : '',
        overrideMemberId: ownsFields ? memberId : null,
        overrideFaabSaving: isSending(changing, `FAAB balance:${memberId}`),
        overrideAddsSaving: isSending(changing, `Weekly add count:${memberId}`),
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
