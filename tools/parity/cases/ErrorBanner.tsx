import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/ErrorBanner')

const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/ui/ErrorBanner'),
    after: () => import('@/components/ui/ErrorBanner'),
    cases: [
        { name: 'default', render: ({ ErrorBanner }) => <ErrorBanner onRetry={() => {}} /> },
        { name: 'long-message', render: ({ ErrorBanner }) => <ErrorBanner message="Couldn't load your roster because the league server took too long to answer. Tap to retry." onRetry={() => {}} /> },
        { name: 'narrow', width: 260, render: ({ ErrorBanner }) => <ErrorBanner message="Failed to load standings." onRetry={() => {}} /> },
    ],
}

export default suite
