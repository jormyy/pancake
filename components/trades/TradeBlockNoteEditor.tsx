import { useState } from 'react'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { Button } from '@/components/ui/Button'
import { TextField } from '@/components/ui/TextField'
import { colors, controlSize } from '@/constants/tokens'
import type { TradeBlockItem } from '@/lib/trades'
import styles from './TradeBlockNoteEditor.module.css'

export function TradeBlockNoteButton({ label, disabled, onPress }: {
    label: string
    disabled: boolean
    onPress: () => void
}) {
    return <button type="button" className={styles.noteButton} disabled={disabled}
        aria-label={`Edit trade block note for ${label}`} onClick={onPress}>
        <MaterialIcons name="edit" size={controlSize.icon.sm} color={colors.primaryDark} />
        <span className={styles.noteButtonText}>Note</span>
    </button>
}

export function TradeBlockNoteEditor({ item, label, disabled, onSave, onClose }: {
    item: TradeBlockItem
    label: string
    disabled: boolean
    onSave: (item: TradeBlockItem, note: string) => Promise<boolean | undefined>
    onClose: () => void
}) {
    const [note, setNote] = useState(item.note ?? '')
    const [saving, setSaving] = useState(false)
    useUnsentFormUpdate(note !== (item.note ?? ''), 'trade block note')
    return <div className={styles.editor}>
        <TextField className={styles.input} value={note} onChangeText={setNote} maxLength={280} multiline
            editable={!disabled && !saving} accessibilityLabel={`Trade block note for ${label}`}
            placeholder="What do you want in return?" placeholderTextColor={colors.inputPlaceholder} />
        <div className={styles.actions}>
            <Button title="Cancel" variant="secondary" size="sm" disabled={saving} onPress={onClose} />
            <Button title="Save note" size="sm" disabled={disabled || saving} onPress={async () => {
                setSaving(true)
                try { if (await onSave(item, note)) onClose() } finally { setSaving(false) }
            }} />
        </div>
    </div>
}
