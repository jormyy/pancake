import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/EmptyState')

const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/EmptyState'),
    after: () => import('@/components/EmptyState'),
    cases: [
        { name: 'full-icon-action', render: ({ EmptyState }) => <EmptyState icon="explore-off" message="This page doesn't exist" description="The link may be outdated, or the page may have moved." actionLabel="Back to Home" onAction={() => {}} /> },
        { name: 'full-plain', render: ({ EmptyState }) => <EmptyState message="No trades yet" /> },
        { name: 'framed', render: ({ EmptyState }) => <EmptyState framed fullScreen={false} message="Nothing to show" description="Framed but not full screen." /> },
        { name: 'inline-action', render: ({ EmptyState }) => <EmptyState fullScreen={false} message="No saved players" description="Save players from their profile to see them here." actionLabel="Browse players" onAction={() => {}} /> },
        { name: 'reserved-copy', render: ({ EmptyState }) => <EmptyState icon="hourglass-empty" message="Loading" description="Short" reserveCopy={{ message: 'A much longer reserved title that wraps', description: 'A longer reserved description that takes more than one line to show.' }} /> },
        { name: 'status-loaded', render: ({ StatusEmptyState }) => <StatusEmptyState message="No activity" description="League activity shows here." accessibilityLabel="Activity status" /> },
        { name: 'status-loading', render: ({ StatusEmptyState }) => <StatusEmptyState loading message="No activity" description="League activity shows here." accessibilityLabel="Activity status" /> },
    ],
}

export default suite
