import { createContext, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { useUnsentFormUpdate } from '@/hooks/use-unsent-form-update'
import type { TradeBlockItem } from '@/lib/trades'

export type NoteDraft = { note: string; saving: boolean }
type Edits = Map<string, NoteDraft>
const Notes = createContext<{ edits: Edits; setEdits: Dispatch<SetStateAction<Edits>> } | null>(null)

// Changing columns replaces the list. Keep the drafts and their hold above both renderers,
// but inside the account, league, member and season boundary.
export function TradeBlockNotes({ listings, children }: { listings: TradeBlockItem[]; children: ReactNode }) {
    const [edits, setEdits] = useState<Edits>(() => new Map())
    let dirty = false
    if (edits.size) {
        const retained: Edits = new Map()
        for (const item of listings) {
            const draft = edits.get(item.id)
            if (!draft) continue
            retained.set(item.id, draft)
            if (draft.saving || draft.note !== (item.note ?? '')) dirty = true
        }
        if (retained.size !== edits.size) setEdits(retained)
    }
    useUnsentFormUpdate(dirty, 'trade block note')
    return <Notes value={{ edits, setEdits }}>{children}</Notes>
}

export function useTradeBlockNote(item: TradeBlockItem) {
    const scope = useContext(Notes)
    const [open, setOpen] = useState(false)
    const draft = scope?.edits.get(item.id)
    const replace = (next?: NoteDraft) => {
        if (!scope) return setOpen(!!next)
        scope.setEdits(previous => {
            // A save can settle after the listing was removed.
            if (draft && !previous.has(item.id)) return previous
            const updated = new Map(previous)
            if (next) updated.set(item.id, next)
            else updated.delete(item.id)
            return updated
        })
    }
    return {
        editing: scope ? !!draft : open,
        start: () => { if (!draft) replace({ note: item.note ?? '', saving: false }) },
        close: () => replace(),
        edit: draft ? { draft, replace } : undefined,
    }
}
