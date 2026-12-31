import { useState } from 'react'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { Button } from '@/components/ui/Button'
import { TextField } from '@/components/ui/TextField'
import { colors, controlSize } from '@/constants/tokens'
import type { TradeBlockItem } from '@/lib/trades'
import type { NoteDraft } from './TradeBlockNotes'
import styles from './TradeBlockNoteEditor.module.css'

export function TradeBlockNoteButton({ label, disabled, onClick }: {
    label: string
    disabled: boolean
    onClick: () => void
}) {
    return <button type="button" className={styles.noteButton} disabled={disabled}
        aria-label={`Edit trade block note for ${label}`} onClick={onClick}>
        <MaterialIcons name="edit" size={controlSize.icon.sm} color={colors.primaryDark} />
        <span className={styles.noteButtonText}>Note</span>
    </button>
}

export function TradeBlockNoteEditor({ item, label, disabled, edit, onSave, onClose }: {
    item: TradeBlockItem
    edit?: { draft: NoteDraft; replace: (draft: NoteDraft) => void }
    label: string
    disabled: boolean
    onSave: (item: TradeBlockItem, note: string) => Promise<boolean | undefined>
    onClose: () => void
}) {
    const [local, setLocal] = useState({ note: item.note ?? '', saving: false })
    const { note, saving } = edit?.draft ?? local
    const replace = edit?.replace ?? setLocal
    useUnsentFormUpdate(!edit && note !== (item.note ?? ''), 'trade block note')
    return <div className={styles.editor}>
        <TextField className={styles.input} value={note} onChange={value => replace({ note: value, saving: false })} maxLength={280} multiline
            readOnly={disabled || saving} aria-label={`Trade block note for ${label}`}
            placeholder="What do you want in return?" placeholderColor={colors.inputPlaceholder} />
        <div className={styles.actions}>
            <Button title="Cancel" variant="secondary" size="sm" disabled={saving} onClick={onClose} />
            <Button title="Save note" size="sm" disabled={disabled || saving} onClick={async () => {
                replace({ note, saving: true })
                let saved = false
                try { saved = !!(await onSave(item, note)) } finally {
                    if (saved) onClose()
                    else replace({ note, saving: false })
                }
            }} />
        </div>
    </div>
}
