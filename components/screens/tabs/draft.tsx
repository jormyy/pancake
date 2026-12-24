import { useCallback } from 'react'
import { useFocusEffect, useRouter } from '@/lib/navigation'
import { EmptyState } from '@/components/EmptyState'
import { ErrorBanner, LoadingState, Page, PageHeader } from '@/components/ui'
import { useGoBack } from '@/components/ui/useGoBack'
import { useLeagueContext } from '@/contexts/league-context'
import { useDraftRoomLauncher } from '@/hooks/use-draft-room-launcher'
import { useAuth } from '@/hooks/use-auth'
import { deferredDraftRoom } from '@/lib/deferred-screens'

const DeferredDraftRoom = deferredDraftRoom

export default function DraftRoomTab() {
    const router = useRouter()
    const goBack = useGoBack('/league')
    const { currentLeague, current } = useLeagueContext()
    const { user } = useAuth()
    const { openDraftRoom, draft, draftLoading, draftError, draftChecked } = useDraftRoomLauncher(currentLeague?.id, { renderAuctionInline: true, scopeKey: current?.id, accountId: user?.id ?? null })

    useFocusEffect(
        useCallback(() => {
            void openDraftRoom({ fallbackOnMissing: false })
        }, [openDraftRoom]),
    )

    const checking = (currentLeague?.id && !draftChecked) || (draftLoading && !draftChecked) || draft?.draftType === 'snake'

    if (draft && !checking) return <>
        {draftError ? <ErrorBanner message={draftError} onRetry={() => { void openDraftRoom({ fallbackOnMissing: false }) }} /> : null}
        <DeferredDraftRoom key={draft.id} resolvedDraftId={draft.id} />
    </>

    return (
        <Page title="Draft Room">
            <PageHeader title="Draft Room" onBack={goBack} />
            {checking ? (
                <LoadingState />
            ) : draftError ? (
                <EmptyState
                    icon="error-outline"
                    message="Could not check draft room"
                    description={draftError}
                    actionLabel="Try Again"
                    onAction={() => { void openDraftRoom({ fallbackOnMissing: false }) }}
                />
            ) : (
                <EmptyState
                    icon="flash-on"
                    message="No active draft"
                    description="Start or join a mock room in Draft."
                    actionLabel="Open Draft"
                    onAction={() => router.push('/league?tab=draft')}
                />
            )}
        </Page>
    )
}

export { ScreenErrorFallback as ErrorBoundary } from '@/components/ScreenErrorFallback'
