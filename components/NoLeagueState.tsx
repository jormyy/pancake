import MaterialIcons from '@/components/ui/MaterialIcons'
import { useRouter } from '@/lib/navigation'
import { colors, layout } from '@/constants/tokens'
import styles from './NoLeagueState.module.css'
import { Button, LoadingState } from '@/components/ui'
import { PromptFrame } from '@/components/ui/PromptFrame'
import { useLeagueContext } from '@/contexts/league-context'

const FEATURES: { icon: 'sports-basketball' | 'groups' | 'swap-horiz'; text: string }[] = [
    { icon: 'sports-basketball', text: 'Live weekly matchups & auto-set lineups' },
    { icon: 'groups', text: 'Auction + rookie drafts, IR and taxi squads' },
    { icon: 'swap-horiz', text: 'Future-pick trades and waiver integrity' },
]

export function NoLeagueState() {
    const { push } = useRouter()
    const { membershipStatus, online, loading, refresh } = useLeagueContext()
    if (membershipStatus === 'signed-out') return null
    if (membershipStatus !== 'empty' && membershipStatus !== 'unavailable') return <LoadingState />
    if (membershipStatus !== 'empty') {
        return (
            <PromptFrame cardMaxWidth={520}>
                <span className={styles.noticeTitle} aria-live="polite">League access is unavailable</span>
                <span className={styles.sub}>
                    {online ? "We couldn't check your leagues. Try again." : "You're offline. Reconnect to check your leagues."}
                </span>
                <Button title="Retry league access" variant="outline" disabled={!online || loading} onPress={() => { void refresh() }} />
            </PromptFrame>
        )
    }
    return (
        <PromptFrame cardMaxWidth={520} roomy>
            <div className={styles.brandMark}>
                <span className={styles.brandMarkText}>P</span>
            </div>
            <span className={styles.title}>Welcome to Pancake</span>
            <span className={styles.sub}>Create a league, or join one with an invite code.</span>

            <div className={styles.features}>
                {FEATURES.map((f) => (
                    <div key={f.text} className={styles.featureRow}>
                        <div className={styles.featureIcon}>
                            <MaterialIcons name={f.icon} size={layout.welcome.featureIconGlyph} color={colors.primary} />
                        </div>
                        <span className={styles.featureText}>{f.text}</span>
                    </div>
                ))}
            </div>

            <div className={styles.actions}>
                <Button title="Create a League" size="lg" fullWidth icon="add" onPress={() => push('/(modals)/create-league')} />
                <Button title="Join with Invite Code" size="lg" variant="outline" fullWidth icon="vpn-key" onPress={() => push('/(modals)/join-league')} />
            </div>
        </PromptFrame>
    )
}
