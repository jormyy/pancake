import { useEffect, useRef, useState } from 'react'
import { useLeagueContext } from '@/contexts/league-context'
import { Button, ErrorBanner } from '@/components/ui'
import styles from '@/components/commissioner/settings.module.css'
import { TextField } from '@/components/ui/TextField'
import { getLeagueFuturePickYears, updateLeagueConfiguration } from '@/lib/league'
import { decide } from '@/lib/decision'
import { useSending } from '@/hooks/use-sending'
import { isSending } from '@/lib/sending'
import { getErrorMessage, UnconfirmedError } from '@/lib/shared/errors'

function FuturePickYearsEditor({ leagueId, disabled }: { leagueId: string; disabled: boolean }) {
    const [value, setValue] = useState('')
    const [baseline, setBaseline] = useState<number | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [saved, setSaved] = useState(false)
    const [attempt, setAttempt] = useState(0)
    const { target: changing, run: send } = useSending(`league:${leagueId}`, (_sent, target) => { if (isSending(target, 'pick-years')) setAttempt(value => value + 1) })
    const saving = isSending(changing, 'pick-years')
    const active = useRef(true)
    useEffect(() => {
        let current = true
        active.current = true
        getLeagueFuturePickYears(leagueId).then(years => {
            if (!current) return
            setBaseline(years)
            setValue(String(years))
            setError(null)
        }).catch(reason => { if (current) setError(getErrorMessage(reason) ?? 'Could not load future draft years.') })
        return () => { current = false; active.current = false }
    }, [leagueId, attempt])

    async function save() {
        const years = Number(value)
        if (!/^\d+$/.test(value) || !Number.isInteger(years) || years < 1 || years > 10) {
            setError('Future draft years must be a whole number between 1 and 10.')
            return
        }
        const decision = decide('save future draft years')
        await send(decision, 'pick-years', async write => {
            setError(null)
            try {
                await write(() => updateLeagueConfiguration(leagueId, { future_pick_years: years }, null))
                if (active.current) { setBaseline(years); setValue(String(years)); setSaved(true) }
            } catch (reason) {
                if (active.current && !(reason instanceof UnconfirmedError)) setError(getErrorMessage(reason) ?? 'Could not save future draft years.')
                else decision.fail(reason)
            }
        })
    }

    return <>
        <span className={styles.sectionTitle} role="heading" aria-level={2}>Future draft picks</span>
        <div className={styles.card}>
            <div className={styles.row}>
                <span className={styles.rowLabel}>Future Draft Years (1–10)</span>
                <TextField className={styles.scoreInput} aria-label="Future Draft Years (1–10)" inputMode="numeric"
                    value={value} readOnly={disabled || baseline === null || saving}
                    onChange={text => { setValue(text); setSaved(false); setError(null) }} />
            </div>
            <span className={styles.settingHint}>Increasing the window creates picks for every team. Lowering is blocked if a later pick has been traded or included in a trade.</span>
            {error ? <ErrorBanner message={error} onRetry={baseline === null ? () => setAttempt(attempt + 1) : save} /> : null}
            {baseline === null && !error ? <span className={styles.settingHint}>Loading future draft years…</span> : null}
            {saved ? <span className={styles.settingHint} aria-live="polite">Future draft years saved.</span> : null}
            <Button title={saving ? 'Saving…' : 'Save future draft years'} onClick={save}
                disabled={disabled || saving || baseline === null || value === String(baseline)} aria-label="Save future draft years" />
        </div>
    </>
}

export function FuturePickYearsSetting({ disabled }: { disabled: boolean }) {
    const { currentLeague } = useLeagueContext()
    return currentLeague ? <FuturePickYearsEditor key={currentLeague.id} leagueId={currentLeague.id} disabled={disabled} /> : null
}
