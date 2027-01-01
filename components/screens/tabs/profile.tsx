import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from '@/lib/navigation'
import { pickImage } from '@/lib/pick-image'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { useAuth } from '@/hooks/use-auth'
import { saveProfileNames, uploadAvatar, signOut } from '@/lib/auth'
import { useProfileResource } from '@/hooks/use-profile-resource'
import { useLeagueContext } from '@/contexts/league-context'
import { colors, controlSize, layout } from '@/constants/tokens'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { Spinner } from '@/components/ui/Spinner'
import { TextField } from '@/components/ui/TextField'
import styles from './profile.module.css'
import { Avatar } from '@/components/Avatar'
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsGroup'
import { Button, ErrorBanner, Page, PageHeader, SegmentedControl, usePageMetrics } from '@/components/ui'
import { showAlert, showSuccess, confirmAction } from '@/lib/alert'
import { decide } from '@/lib/decision'
import { hasBlockingMutations, isSendingMutation } from '@/lib/cache/mutation-queue'
import { errorCode, getErrorMessage } from '@/lib/shared/errors'
import { sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'
import { useGoBack } from '@/components/ui/useGoBack'
import { DEFAULT_THEME, readThemePreference, setThemePreference, type ThemePreference } from '@/lib/theme-preference'

// The scroller fills its frame from a zero basis.
const FILL = { flex: 1 }

const THEME_OPTIONS: { label: string; value: ThemePreference; 'aria-label'?: string }[] = [
    { label: 'Light', value: 'light' },
    { label: 'Dark', value: 'dark' },
    { label: 'Auto', value: 'system', 'aria-label': 'Match device' },
]

export default function ProfileScreen() {
    const goBack = useGoBack('/')
    const { user } = useAuth()
    const router = useRouter()
    const { current, currentLeague, refresh, loading: leagueLoading } = useLeagueContext()
    const { padX } = usePageMetrics()
    const [editing, setEditing] = useState(false)
    const [displayName, setDisplayName] = useState('')
    const teamOwner = user && current ? `${user.id}:${current.id}` : null
    const [teamDraft, setTeamDraft] = useState<{ owner: string | null; value: string }>({ owner: null, value: '' })
    const teamName = teamDraft.owner === teamOwner ? teamDraft.value : current?.team_name ?? ''
    const setTeamName = (value: string) => setTeamDraft({ owner: teamOwner, value })
    const [savingOwners, setSavingOwners] = useState<Set<string>>(() => new Set())
    const submittingOwnersRef = useRef(new Set<string>())
    const saving = savingOwners.has(user?.id ?? '')
    const [avatarOwners, setAvatarOwners] = useState<Set<string>>(() => new Set())
    const pickingAvatarOwnersRef = useRef(new Set<string>())
    const avatarUploading = avatarOwners.has(user?.id ?? '')

    const [theme, setTheme] = useState<ThemePreference>(DEFAULT_THEME)
    useEffect(() => { setTheme(readThemePreference()) }, [])
    const preferenceUserId = user?.id
    const activeUserIdRef = useRef(preferenceUserId)
    activeUserIdRef.current = preferenceUserId
    useEffect(() => {
        activeUserIdRef.current = preferenceUserId
        return () => { activeUserIdRef.current = undefined }
    }, [preferenceUserId])
    const { profile, profileLoaded, profileError, retryProfile, setProfile } =
        useProfileResource(preferenceUserId)
    useUnsentFormUpdate(editing && (displayName !== (profile?.display_name ?? '') || teamName !== (current?.team_name ?? '')), 'profile form')
    useEffect(() => {
        setEditing(false)
        setDisplayName('')
    }, [preferenceUserId])

    useEffect(() => {
        if (!editing) setDisplayName(profileLoaded ? profile?.display_name ?? '' : '')
    }, [editing, profile?.display_name, profileLoaded])

    useEffect(() => {
        setTeamDraft({ owner: teamOwner, value: current?.team_name ?? '' })
    }, [current?.team_name, teamOwner])

    async function handleSave() {
        if (!user || submittingOwnersRef.current.has(user.id)) return
        const ownerId = user.id
        const trimmedDisplay = displayName.trim()
        const trimmedTeam = teamName.trim()
        if (!trimmedDisplay) {
            showAlert('Invalid', 'Display name cannot be empty.')
            return
        }
        if (current && !trimmedTeam) {
            showAlert('Invalid', 'Team name cannot be empty.')
            return
        }
        const team = current && trimmedTeam !== current.team_name ? { memberId: current.id, name: trimmedTeam } : undefined
        const decision = decide('save your profile')
        submittingOwnersRef.current.add(ownerId)
        setSavingOwners((current) => new Set(current).add(ownerId))
        try {
            await saveProfileNames(ownerId, trimmedDisplay, team)
            if (activeUserIdRef.current !== ownerId) return
            // Closing the form first would show the old team name beside the confirmation.
            if (team) await refresh()
            if (activeUserIdRef.current !== ownerId) return
            setEditing(false)
            showSuccess('Saved', 'Your profile has been updated.')
        } catch (e) {
            const message = errorCode(e) === '55P03' ? 'Other updates are running. Try again.' : getErrorMessage(e)
            // A lost response can hide a stored name, so read both again. The form keeps what was typed.
            if (activeUserIdRef.current === ownerId) await Promise.allSettled([retryProfile(), refresh()])
            if (activeUserIdRef.current === ownerId) showAlert('Not saved', message)
            else decision.fail(new Error(message))
        } finally {
            submittingOwnersRef.current.delete(ownerId)
            setSavingOwners((current) => {
                const next = new Set(current)
                next.delete(ownerId)
                return next
            })
        }
    }

    function handleCancel() {
        setDisplayName(profile?.display_name ?? '')
        setTeamName(current?.team_name ?? '')
        setEditing(false)
    }

    async function handlePickAvatar() {
        if (!user || activeUserIdRef.current !== user.id || pickingAvatarOwnersRef.current.has(user.id)) return
        const ownerId = user.id
        const decision = decide('change your photo')
        pickingAvatarOwnersRef.current.add(ownerId)
        setAvatarOwners((current) => new Set(current).add(ownerId))
        try {
            const image = await pickImage()
            if (!image || !decision.stands()) return
            const url = await uploadAvatar(ownerId, image)
            if (activeUserIdRef.current !== ownerId) return
            setProfile((prev) => prev ? { ...prev, avatar_url: url } : prev)
        } catch (e) {
            decision.fail(e, activeUserIdRef.current === ownerId)
        } finally {
            pickingAvatarOwnersRef.current.delete(ownerId)
            setAvatarOwners((current) => {
                const next = new Set(current)
                next.delete(ownerId)
                return next
            })
        }
    }

    function changeTheme(next: ThemePreference) {
        setThemePreference(next)
        setTheme(next)
    }

    function handleSignOut() {
        const ownerId = user?.id
        const generation = sessionGeneration()
        const stillCurrent = () => ownerId && (!activeUserIdRef.current || activeUserIdRef.current === ownerId)
            && sessionOwner() === ownerId && sessionGeneration() === generation

        async function finishSignOut(discardConfirmed = false) {
            if (!stillCurrent()) return
            try {
                const result = await signOut({ discardConfirmed })
                if (result.needsDiscardConfirmation) {
                    if (stillCurrent()) confirmDiscard()
                    return
                }
                if (!result.serverSignOutConfirmed && sessionOwner() === null && sessionGeneration() === generation + 1) {
                    showAlert('Signed out on this device', 'Server sign-out could not be confirmed. Other sessions may still be signed in.')
                }
            } catch (e) {
                if (!stillCurrent()) return
                console.error(e)
                showAlert('Error', 'Sign out failed. Please try again.')
            }
        }

        function confirmDiscard() {
            confirmAction(
                'Sign out',
                `Signing out will discard your unsent actions.${isSendingMutation(ownerId) ? ' One is being sent now and may still go through.' : ''}`,
                () => finishSignOut(true),
                'Sign out',
            )
        }

        if (ownerId && hasBlockingMutations(ownerId)) return confirmDiscard()
        confirmAction(
            'Sign out',
            'Are you sure you want to sign out?',
            () => {
                if (!stillCurrent()) return
                // A second tab's write can precede its storage event in this tab.
                return hasBlockingMutations(ownerId) ? confirmDiscard() : finishSignOut()
            },
            'Sign out',
        )
    }

    const showTeamSection = Boolean(current) || leagueLoading
    const revealedOwnerRef = useRef<string | null>(null)
    const profileOwner = `${user?.id ?? ''}:${sessionGeneration()}`
    const contentReady = profileLoaded || Boolean(profileError)
    if (contentReady) revealedOwnerRef.current = profileOwner
    const contentVisible = revealedOwnerRef.current === profileOwner

    return (
        <Page title="Profile">
            <PageHeader
                showTitle
                title="Profile"
                onBack={goBack}
                actions={editing ? (
                    <>
                        <Button title="Cancel" variant="ghost" size="sm" disabled={saving} onClick={handleCancel} />
                        <Button title="Save" size="sm" onClick={handleSave} loading={saving} />
                    </>
                ) : (
                    <Button title="Edit" variant="outline" size="sm" icon="edit" disabled={!profileLoaded || !user || saving} onClick={() => {
                        setDisplayName(profile?.display_name ?? '')
                        setTeamName(current?.team_name ?? '')
                        setEditing(true)
                    }} />
                )}
            />
            {profileError ? (
                <ErrorBanner
                    message={`${profileError} Tap to retry.`}
                    onRetry={() => { void retryProfile() }}
                />
            ) : null}
            <div className={styles.scroll} aria-busy={!contentVisible}>
            <ScrollArea aria-hidden={!contentVisible} className={contentVisible ? undefined : styles.pendingContent} style={FILL} contentClassName={styles.scrollContent} contentStyle={{ paddingInline: padX }}>
                <div className={styles.identity}>
                    <button
                        type="button"
                        onClick={handlePickAvatar}
                        disabled={avatarUploading || !profileLoaded}
                        className={styles.avatarWrapper}
                        aria-label="Change profile photo"
                        aria-busy={avatarUploading}
                    >
                        <Avatar
                            name={profile?.display_name ?? profile?.username ?? '?'}
                            size={controlSize.avatar.profile}
                            uri={profile?.avatar_url}
                        />
                        <div className={styles.avatarBadge}>
                            {avatarUploading
                                ? <Spinner size={layout.profile.photoBadgeIcon} color={colors.textWhite} />
                                : <MaterialIcons name="photo-camera" size={layout.profile.photoBadgeIcon} color={colors.textWhite} />
                            }
                        </div>
                    </button>
                    <div className={styles.identityText}>
                        <span className={styles.name}>
                            {profile?.display_name ?? ''}
                        </span>
                        <span className={styles.username}>{profile?.username ? `@${profile.username}` : ''}</span>
                    </div>
                </div>

                <SettingsGroup title="Account">
                    {editing ? (
                        <SettingsRow
                            label="Name"
                            accessory={(
                                <TextField
                                    className={styles.input}
                                    value={displayName}
                                    readOnly={saving}
                                    onChange={setDisplayName}
                                    aria-label="Display name"
                                />
                            )}
                        />
                    ) : null}
                    <SettingsRow reserveValue label="Email" value={user?.email ?? ''} />
                </SettingsGroup>

                {showTeamSection ? (
                    <SettingsGroup title={currentLeague?.name ?? 'League'}>
                        <SettingsRow
                            reserveValue
                            label="Team name"
                            value={editing && current ? null : current?.team_name ?? ''}
                            accessory={editing && current ? (
                                <TextField
                                    className={styles.input}
                                    value={teamName}
                                    maxLength={40}
                                    readOnly={saving}
                                    onChange={setTeamName}
                                    onSubmit={handleSave}
                                    placeholder="Your team name"
                                    placeholderColor={colors.inputPlaceholder}
                                    aria-label="Team name"
                                />
                            ) : undefined}
                        />
                    </SettingsGroup>
                ) : null}

                <SettingsGroup title="Notifications">
                    <SettingsRow label="Notification settings" onClick={() => router.push('/(modals)/notification-settings')} />
                </SettingsGroup>

                <SettingsGroup title="Appearance">
                    <div className={styles.themeRow}>
                        <SegmentedControl<ThemePreference>
                            options={THEME_OPTIONS}
                            value={theme}
                            onChange={changeTheme}
                            aria-label="Theme"
                        />
                    </div>
                </SettingsGroup>

                <SettingsGroup title="Leagues">
                    <SettingsRow label="Create a league" onClick={() => router.push('/(modals)/create-league')} />
                    <SettingsRow label="Join a league" onClick={() => router.push('/(modals)/join-league')} />
                </SettingsGroup>

                <SettingsGroup>
                    <SettingsRow label="Change password" onClick={() => router.push('/(modals)/change-password')} />
                    <SettingsRow label="Sign out" tone="danger" chevron={false} onClick={handleSignOut} />
                </SettingsGroup>
            </ScrollArea>
            </div>
        </Page>
    )
}
