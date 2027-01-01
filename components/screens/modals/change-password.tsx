import { useScope } from '@/hooks/use-scope'
import { useSending } from '@/hooks/use-sending'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'

import { useState } from 'react'
import { changePassword } from '@/lib/auth'
import { Input, Button, usePageMetrics } from '@/components/ui'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { getErrorMessage, UnconfirmedError } from '@/lib/shared/errors'
import { decide } from '@/lib/decision'
import { ScrollArea } from '@/components/ui/ScrollArea'
import styles from './change-password.module.css'
import { useGoBack } from '@/components/ui/useGoBack'

const MIN_PASSWORD_LENGTH = 8

export default function ChangePasswordScreen() {
    const visit = useScope('change-password')
    const back = useGoBack('/profile')
    const [currentPassword, setCurrentPassword] = useState('')
    const [newPassword, setNewPassword] = useState('')
    const [confirmPassword, setConfirmPassword] = useState('')
    const [error, setError] = useState<{ field: 'current' | 'new' | 'confirm'; message: string } | null>(null)
    const typed = Boolean(currentPassword || newPassword || confirmPassword)
    const { target: saving, run: send } = useSending('account:password', sent => { if (sent && !typed) back() })
    useUnsentFormUpdate(typed, 'password form')
    const { padX } = usePageMetrics()

    async function handleSave() {
        const current = currentPassword
        const next = newPassword
        if (!current) {
            setError({ field: 'current', message: 'Enter your current password.' })
            return
        }
        if (next.length < MIN_PASSWORD_LENGTH) {
            setError({ field: 'new', message: `New password must be at least ${MIN_PASSWORD_LENGTH} characters.` })
            return
        }
        if (next !== confirmPassword) {
            setError({ field: 'confirm', message: 'New passwords do not match.' })
            return
        }
        if (next === current) {
            setError({ field: 'new', message: 'New password must be different from your current password.' })
            return
        }
        const decision = decide('change your password')
        await send(decision, 'password', async write => {
            const ticket = visit.latest()
            setError(null)
            try {
                await write(() => changePassword(current, next))
                decision.done('Password Changed', 'Your password has been updated.')
                ticket.commit(() => {
                    setCurrentPassword('')
                    setNewPassword('')
                    setConfirmPassword('')
                    back()
                })
                return true
            } catch (e) {
                if (e instanceof UnconfirmedError || !ticket.commit(() => setError({ field: 'current', message: getErrorMessage(e) ?? 'Could not change your password.' }))) decision.fail(e)
            }
        })
    }

    return (
        <>
        <ModalScreen
            title="Change Password"
            onBack={() => back()}
            actions={<Button title="Save" size="sm" onClick={handleSave} loading={saving !== null} aria-label="Update password" />}
        >
        <div className={styles.container}>
            <ScrollArea contentClassName={styles.content} contentStyle={{ paddingInline: padX }}>

                <Input
                    label="Current password"
                    error={error?.field === 'current' ? error.message : undefined}
                    value={currentPassword}
                    onChange={setCurrentPassword}
                    type="password"
                    autoComplete="current-password"
                    leftIcon="lock-outline"
                    enterKeyHint="next"
                />
                <Input
                    label="New password"
                    error={error?.field === 'new' ? error.message : undefined}
                    value={newPassword}
                    onChange={setNewPassword}
                    type="password"
                    autoComplete="new-password"
                    leftIcon="lock"
                    enterKeyHint="next"
                    hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
                />
                <Input
                    label="Confirm new password"
                    value={confirmPassword}
                    onChange={setConfirmPassword}
                    type="password"
                    autoComplete="new-password"
                    leftIcon="lock"
                    error={error?.field === 'confirm' ? error.message : undefined}
                    enterKeyHint="done"
                    onSubmit={handleSave}
                />
            </ScrollArea>
        </div>
        </ModalScreen>
        </>
    )
}
