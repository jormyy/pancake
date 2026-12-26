import { ScreenStatusScrollView as ScrollView } from '@/components/ui/ScreenStatusOverlay'
import { useEffect, useRef, useState } from 'react'
import type { WaiverPriorityRow } from '@/lib/waivers'
import { cx } from '@/lib/cx'
import { countLabel } from '@/lib/format'
import { PANEL_SCROLL } from '@/components/league/draftPanelScroll'
import tableStyles from '@/components/league/leagueTable.module.css'
import styles from './SettingsPanel.module.css'
import { SettingsRow } from '@/components/settings/SettingsGroup'
import { Button, usePageMetrics } from '@/components/ui'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'

/** The Card's React Native style; Card still takes one. */
const CARD = { overflow: 'hidden' } as const

function settingsWaiverPriorityRowLabel(row: WaiverPriorityRow, index: number, isMe: boolean) {
    return `Waiver priority ${index + 1}, ${row.teamName}${isMe ? ', your team' : ''}, manager ${row.displayName}`
}

function WaiverPriorityGroup({ waiverOrder, myMemberId }: { waiverOrder: WaiverPriorityRow[]; myMemberId?: string }) {
    const listLabel = `Waiver priority, ${countLabel(waiverOrder.length, 'team')}`
    return (
        <Card padding="none" elevated="none" style={CARD}>
            <SectionBand label="Waiver priority" detail={<span className={styles.bandDetail}>{countLabel(waiverOrder.length, 'team')}</span>} />
            {waiverOrder.length ? (
                <div className={styles.list} role="list" aria-label={listLabel}>
                    {waiverOrder.map((row, index) => {
                        const isMe = row.memberId === myMemberId
                        const label = settingsWaiverPriorityRowLabel(row, index, isMe)
                        return (
                            <div
                                key={row.memberId}
                                className={cx(styles.waiverRow, index > 0 && styles.rowDivider, isMe && tableStyles.rowMe)}
                                role="listitem"
                                aria-label={label}
                            >
                                <span className={isMe ? styles.waiverRankMe : styles.waiverRank}>{index + 1}</span>
                                <span className={isMe ? styles.waiverTeamMe : styles.waiverTeam}>{row.teamName}</span>
                            </div>
                        )
                    })}
                </div>
            ) : (
                <SettingsRow label="No waiver priorities yet" detail="Priority order is listed here once the season starts." />
            )}
        </Card>
    )
}

export function SettingsPanel({
    inviteCode,
    isCommissioner,
    waiverOrder,
    myMemberId,
    onShareInviteCode,
    onOpenBracket,
    onOpenCommissionerSettings,
}: {
    inviteCode?: string | null
    isCommissioner: boolean
    waiverOrder: WaiverPriorityRow[]
    myMemberId?: string
    onShareInviteCode: () => void
    onOpenBracket: () => void
    onOpenCommissionerSettings: () => void
}) {
    const { padX } = usePageMetrics()
    const shareInviteAccessibilityLabel = inviteCode ? `Share invite code ${inviteCode}` : 'Share invite code'
    const [copied, setCopied] = useState(false)
    const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const canCopy = typeof navigator !== 'undefined'
        && !!navigator.clipboard
        && !!inviteCode

    useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current) }, [])

    async function handleCopyInviteCode() {
        if (!inviteCode) return
        try {
            await navigator.clipboard.writeText(inviteCode)
            setCopied(true)
            if (copiedTimer.current) clearTimeout(copiedTimer.current)
            copiedTimer.current = setTimeout(() => setCopied(false), 2000)
        } catch {
            return
        }
    }

    return (
        <ScrollView contentContainerStyle={[PANEL_SCROLL, { paddingHorizontal: padX }]}>
            <Card padding="none" elevated="none" style={CARD}>
                <SectionBand label="League" />
                <SettingsRow
                    label="Invite code"
                    detail={inviteCode ?? 'Not set'}
                    accessory={(
                        <div className={styles.inviteActions}>
                            {canCopy ? (
                                <Button
                                    title={copied ? 'Copied' : 'Copy'}
                                    size="sm"
                                    variant="outline"
                                    onPress={() => { void handleCopyInviteCode() }}
                                    accessibilityLabel="Copy invite code"
                                />
                            ) : null}
                            <Button
                                title="Share"
                                size="sm"
                                variant="outline"
                                onPress={onShareInviteCode}
                                accessibilityLabel={shareInviteAccessibilityLabel}
                            />
                        </div>
                    )}
                />
                <div className={styles.divider} />
                <SettingsRow label="Playoff bracket" onPress={onOpenBracket} accessibilityLabel="Open playoff bracket" />
                {isCommissioner ? (
                    <>
                        <div className={styles.divider} />
                        <SettingsRow label="Commissioner settings" onPress={onOpenCommissionerSettings} accessibilityLabel="Open commissioner settings" />
                    </>
                ) : null}
            </Card>
            <WaiverPriorityGroup waiverOrder={waiverOrder} myMemberId={myMemberId} />
        </ScrollView>
    )
}
