import { useEffect, useEffectEvent, useState } from 'react'
import { useScope } from '@/hooks/use-scope'

type Window = { identity: string; base?: unknown; hasMore: boolean }

// A fresh first page is not a replacement for a screen scrolled into page two. Follow its new
// cursors privately, then publish one coherent window. Never splice an old tail onto fresh rows.
export function usePageWindow<Page extends Window>(first: Page, initial: Page | undefined, enabled: boolean,
    depth: (page: Page) => number, next: (page: Page) => Promise<Page>) {
    const [page, setPage] = useState(initial)
    const [failure, setFailure] = useState<{ first: Page; message: string }>()
    const scope = useScope(first.identity)
    const previous = page?.identity === first.identity ? page : undefined
    const target = previous ? depth(previous) : 0
    const extending = previous && previous.base !== first.base && first.hasMore && depth(first) < target
    const selected = previous && (previous.base === first.base || !first.base || extending) ? previous : first
    if (page && selected === first) setPage(undefined)
    const readNext = useEffectEvent(next)
    const size = useEffectEvent(depth)
    useEffect(() => {
        if (!extending || !enabled) return
        const ticket = scope.latest()
        const rebuild = async () => {
            let current = first
            while (current.hasMore && size(current) < target) {
                const more = await readNext(current)
                if (!ticket.live()) return
                if (more.hasMore && size(more) <= size(current)) throw new Error('The list changed. Please retry.')
                current = more
            }
            ticket.commit(() => setPage(current))
        }
        void rebuild().catch(cause => ticket.commit(() => setFailure({ first, message: cause instanceof Error ? cause.message : 'Could not refresh the list.' })))
        return scope.supersede
    }, [scope, first, target, extending, enabled])
    const error = extending && failure?.first === first ? failure.message : null
    return { selected, setPage, error, rebuilding: Boolean(extending), retained: selected.base !== first.base }
}
