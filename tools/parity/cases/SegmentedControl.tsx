import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/SegmentedControl')

const two = [{ label: 'Players', value: 'players' }, { label: 'Waivers', value: 'waivers' }]
const league = ['Standings', 'Matchups', 'Activity', 'Draft', 'History', 'Settings'].map((label) => ({ label, value: label.toLowerCase() }))
const counted = [{ label: 'Standings', value: 'standings' }, { label: 'Activity', value: 'activity', badge: 12 }, { label: 'Trades', value: 'trades', badge: 0, reserveBadge: true }, { label: 'Pending', value: 'pending', reserveBadge: true }]
const filters = ['All', 'Trades', 'Claims', 'Drops', 'Lineup', 'Draft', 'Commissioner', 'Keepers', 'Waivers'].map((label) => ({ label, value: label.toLowerCase() }))
const noop = () => {}

const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/ui/SegmentedControl'),
    after: () => import('@/components/ui/SegmentedControl'),
    cases: [
        { name: 'pills', render: ({ SegmentedControl }) => <SegmentedControl options={two} value="players" onChange={noop} /> },
        { name: 'pills-second', render: ({ SegmentedControl }) => <SegmentedControl options={two} value="waivers" onChange={noop} /> },
        { name: 'pills-equal', render: ({ SegmentedControl }) => <SegmentedControl options={two} value="players" onChange={noop} equalWidth /> },
        { name: 'pills-wrap', render: ({ SegmentedControl }) => <SegmentedControl options={league} value="draft" onChange={noop} /> },
        { name: 'pills-badges', render: ({ SegmentedControl }) => <SegmentedControl options={counted} value="activity" onChange={noop} /> },
        { name: 'tabs', render: ({ SegmentedControl }) => <SegmentedControl variant="tabs" options={two} value="players" onChange={noop} /> },
        { name: 'tabs-equal', render: ({ SegmentedControl }) => <SegmentedControl variant="tabs" equalWidth options={league.slice(0, 3)} value="matchups" onChange={noop} /> },
        { name: 'tabs-badges', render: ({ SegmentedControl }) => <SegmentedControl variant="tabs" options={counted} value="standings" onChange={noop} /> },
        { name: 'tabs-wrap', render: ({ SegmentedControl }) => <SegmentedControl variant="tabs" options={league} value="settings" onChange={noop} /> },
        { name: 'scroll-start', render: ({ SegmentedControl }) => <SegmentedControl scrollable options={filters} value="all" onChange={noop} /> },
        { name: 'scroll-end', render: ({ SegmentedControl }) => <SegmentedControl scrollable options={filters} value="waivers" onChange={noop} /> },
        { name: 'scroll-middle', render: ({ SegmentedControl }) => <SegmentedControl scrollable options={filters} value="draft" onChange={noop} /> },
        { name: 'scroll-tabs', render: ({ SegmentedControl }) => <SegmentedControl scrollable variant="tabs" options={league} value="history" onChange={noop} /> },
        { name: 'scroll-fits', portal: { width: 1000, height: 120 }, render: ({ SegmentedControl }) => <SegmentedControl scrollable options={filters} value="claims" onChange={noop} /> },
    ],
}

export default suite
