import { TradeRemoveButton } from '@/components/trades/TradeRemoveButton'
import { useState } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { Sheet } from '@/components/ui/Sheet'
import { colors, controlSize } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import type { TradeComposerMember } from '@/lib/trade-ui-model'
import styles from './TradePartnersCard.module.css'

export function TradePartnersCard({
    partnerIds,
    members,
    editable,
    canAdd,
    loading,
    teamName,
    onAdd,
    onRemove,
}: {
    partnerIds: string[]
    members: TradeComposerMember[]
    editable: boolean
    canAdd: boolean
    loading: boolean
    teamName: (memberId: string) => string
    onAdd: (memberId: string) => void
    onRemove: (memberId: string) => void
}) {
    const [choosing, setChoosing] = useState(false)
    const candidates = members.filter((member) => !partnerIds.includes(member.id))
    return (
        <Card padding="none" elevated="none" style={{ overflow: 'hidden' }}>
            <SectionBand label="Trade with" />
            {partnerIds.length === 0 && !loading ? (
                <span className={styles.empty}>Add a team to start a trade.</span>
            ) : null}
            {partnerIds.map((memberId) => (
                <div key={memberId} className={styles.row} aria-selected
                    data-testid={`trade-participant-${memberId}`} id={`trade-participant-${memberId}`}>
                    <MaterialIcons name="groups" size={controlSize.icon.md} color={colors.textMuted} />
                    <span className={styles.teamName}>{teamName(memberId)}</span>
                    {editable ? (
                        <TradeRemoveButton label={teamName(memberId)} data-testid={`trade-remove-participant-${memberId}`} onClick={() => onRemove(memberId)} />
                    ) : null}
                </div>
            ))}
            {editable ? (
                <button
                    type="button"
                    className={cx(styles.addRow, (!canAdd || candidates.length === 0) && styles.disabled)}
                    onClick={() => setChoosing(true)}
                    disabled={!canAdd || candidates.length === 0}
                    aria-label={partnerIds.length === 0 ? 'Choose a team to trade with' : 'Add another team to this trade'}
                    aria-busy={loading}
                    data-testid="trade-add-team"
                    id="trade-add-team"
                >
                    <MaterialIcons name="add" size={controlSize.icon.md} color={colors.primaryDark} />
                    <span className={styles.addText}>{partnerIds.length === 0 ? 'Choose team' : 'Add team'}</span>
                </button>
            ) : null}
            {editable ? (
                <Sheet visible={choosing} title="Trade with" onClose={() => setChoosing(false)}>
                    {candidates.map((member) => {
                        const disabled = !canAdd
                        return (
                            <button
                                type="button"
                                key={member.id}
                                className={cx(styles.option, disabled && styles.disabled)}
                                onClick={() => { onAdd(member.id); setChoosing(false) }}
                                disabled={disabled}
                                aria-label={`Trade with ${member.team_name ?? 'Unnamed team'}`}
                                aria-selected={false}
                                data-testid={`trade-participant-${member.id}`}
                                id={`trade-participant-${member.id}`}
                            >
                                <span className={styles.teamName}>{member.team_name ?? 'Unnamed'}</span>
                                <MaterialIcons name="add" size={controlSize.icon.md} color={colors.primaryDark} />
                            </button>
                        )
                    })}
                </Sheet>
            ) : null}
        </Card>
    )
}
