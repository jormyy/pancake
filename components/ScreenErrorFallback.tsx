import type { ErrorBoundaryProps } from '@/lib/navigation'
import { EmptyState } from '@/components/EmptyState'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'

export function ScreenErrorFallback({ error, retry }: ErrorBoundaryProps) {
    useStartsOverOnReturn()
    const detail = __DEV__ && error?.message ? ` ${error.message}` : ''
    return <EmptyState
        icon="error-outline"
        message="Something went wrong"
        description={`This screen hit an unexpected error. Your data is safe. Try again, or switch to another screen.${detail}`}
        actionLabel="Try again"
        onAction={() => { void retry() }}
    />
}
