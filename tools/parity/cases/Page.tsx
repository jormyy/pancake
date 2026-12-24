import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/Page')

const noop = () => {}
const body = <div style={{ height: 40, background: 'var(--pancake-bg-card)' }} />
const action = <div style={{ width: 44, height: 44, background: 'var(--pancake-primary)' }} />
const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/ui/Page'),
    after: () => import('@/components/ui/Page'),
    cases: [
        { name: 'header-title-meta', width: 600, render: ({ PageHeader }) => <PageHeader title="League" meta="Pancake E2E · Week 10" /> },
        { name: 'header-reserve-meta', width: 600, render: ({ PageHeader }) => <PageHeader title="Roster" reserveMeta /> },
        { name: 'header-compact', width: 600, render: ({ PageHeader }) => <PageHeader title="Trades" compact actions={action} /> },
        { name: 'header-back-hidden-title', width: 600, render: ({ PageHeader }) => <PageHeader title="Player" onBack={noop} backLabel="Back" titleIsPageHeading /> },
        { name: 'header-back-shown-title', width: 600, render: ({ PageHeader }) => <PageHeader title="Change Password" onBack={noop} showTitle actions={action} /> },
        { name: 'header-tabs', width: 600, render: ({ PageHeader }) => <PageHeader tabs={<div style={{ height: 44, background: 'var(--pancake-bg-muted)' }} />} /> },
        { name: 'header-borderless', width: 600, render: ({ PageHeader }) => <PageHeader title="Matchup" divider={false} variant="standard" /> },
        { name: 'header-long-title', width: 300, render: ({ PageHeader }) => <PageHeader title="A very long league name that has to truncate with an ellipsis" meta="And a long meta line that also truncates" /> },
        { name: 'page-content-wide', portal: { width: 1440, height: 400 }, render: ({ Page }) => <div style={{ height: 200, display: 'flex' }}><Page title="Home">{body}</Page></div> },
        { name: 'page-form-wide', portal: { width: 1440, height: 400 }, render: ({ Page }) => <div style={{ height: 200, display: 'flex' }}><Page title="Profile" width="form" padded>{body}</Page></div> },
        { name: 'page-form-phone', portal: { width: 390, height: 400 }, render: ({ Page }) => <div style={{ height: 200, display: 'flex' }}><Page title="Profile" width="form" padded>{body}</Page></div> },
        { name: 'header-phone', portal: { width: 390, height: 200 }, render: ({ PageHeader }) => <PageHeader title="League settings" meta="Commissioner" onBack={noop} showTitle /> },
        { name: 'page-content', width: 600, render: ({ Page }) => <div style={{ height: 120, display: 'flex' }}><Page title="Home">{body}</Page></div> },
        { name: 'page-form-padded', width: 900, render: ({ Page }) => <div style={{ height: 120, display: 'flex' }}><Page title="Profile" width="form" padded>{body}</Page></div> },
        { name: 'page-full', width: 600, render: ({ Page }) => <div style={{ height: 120, display: 'flex' }}><Page title="Draft" width="full">{body}</Page></div> },
    ],
}

export default suite
