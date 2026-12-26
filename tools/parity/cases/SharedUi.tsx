import { useEffect } from 'react'
import { MemoryRouter } from 'react-router'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/PromptFrame') & typeof import('@/components/EmptyState') & typeof import('@/components/ui/feedback')
    & typeof import('@/components/ui/ModalForm') & typeof import('@/components/MatchupForecastSummary') & typeof import('@/components/TaxiAcquisitionChoice')
    & typeof import('@/components/ui/DeferredContent') & typeof import('@/components/ui/ModalScreen')

const files = ['components/ui/PromptFrame', 'components/EmptyState', 'components/ui/feedback', 'components/ui/ModalForm', 'components/MatchupForecastSummary',
    'components/TaxiAcquisitionChoice', 'components/ui/DeferredContent', 'components/ui/ModalScreen'] as const
const noop = () => {}
const phone = { width: 390, height: 844 }
const forecast = (win: number) => ({ teams: [{ memberId: 'a', projectedFinal: 1042.6, currentPoints: 512, winProbability: win }, { memberId: 'b', projectedFinal: 988.1, currentPoints: 480, winProbability: 1 - win }],
    tieProbability: 0, missingInputs: [], games: [] }) as never

function Trigger({ bridge, run }: { bridge: { api: { toast: (input: object) => void; confirm: (input: object) => Promise<boolean> } | null }; run: 'toast' | 'confirm' }) {
    // The provider publishes its bridge in its own effect, which runs after this child's, so wait a tick.
    useEffect(() => { const timer = setTimeout(() => {
        if (run === 'toast') {
            bridge.api?.toast({ title: 'Lineup saved', message: 'Your changes apply to today’s games.', variant: 'success', duration: 600_000 })
            bridge.api?.toast({ message: 'Could not refresh. Showing saved data.', variant: 'error', duration: 600_000 })
        } else void bridge.api?.confirm({ title: 'Drop E2E Player001?', message: 'They clear waivers tomorrow.', confirmText: 'Drop', destructive: true })
    }, 0); return () => clearTimeout(timer) }, [bridge, run])
    return null
}

const suite: ParitySuite<Module> = {
    before: async () => Object.assign({}, ...await Promise.all(files.map(file => loadBefore(file)))) as Module,
    after: async () => Object.assign({}, ...await Promise.all([
        import('@/components/ui/PromptFrame'), import('@/components/EmptyState'), import('@/components/ui/feedback'), import('@/components/ui/ModalForm'),
        import('@/components/MatchupForecastSummary'), import('@/components/TaxiAcquisitionChoice'), import('@/components/ui/DeferredContent'), import('@/components/ui/ModalScreen'),
    ])) as Module,
    cases: [
        { name: 'prompt-full', portal: phone, render: ({ EmptyState }) => <EmptyState icon="groups" message="Your roster is empty" description="Players you draft show up here." actionLabel="Browse Players" onAction={noop} /> },
        { name: 'prompt-framed', width: 390, render: ({ EmptyState }) => <EmptyState fullScreen={false} framed icon="cloud-off" message="Couldn't load" description="Try again." actionLabel="Retry" onAction={noop} /> },
        { name: 'prompt-inner', width: 390, render: ({ PromptFrame }) => <div style={{ height: 300, display: 'flex' }}><PromptFrame fullScreen={false}><span>Plain prompt</span></PromptFrame></div> },
        { name: 'toasts', portal: phone, render: ({ FeedbackProvider, feedbackBridge }) => <FeedbackProvider><Trigger bridge={feedbackBridge as never} run="toast" /></FeedbackProvider> },
        { name: 'confirm-phone', portal: phone, render: ({ FeedbackProvider, feedbackBridge }) => <FeedbackProvider><Trigger bridge={feedbackBridge as never} run="confirm" /></FeedbackProvider> },
        { name: 'confirm-desktop', portal: { width: 1024, height: 768 }, render: ({ FeedbackProvider, feedbackBridge }) => <FeedbackProvider><Trigger bridge={feedbackBridge as never} run="confirm" /></FeedbackProvider> },
        { name: 'modal-form', portal: phone, render: ({ ModalForm, ModalScreen }) => <MemoryRouter><ModalScreen title="Join League" onBack={noop}>
            <ModalForm compact={false} rowFields={[<span key="a">Field A</span>, <span key="b">Field B</span>]} error="Invite code and team name are required."><span>Extra</span></ModalForm>
        </ModalScreen></MemoryRouter> },
        { name: 'modal-form-compact', portal: { width: 844, height: 390 }, render: ({ ModalForm }) => <ModalForm compact rowFields={[<span key="a">Field A</span>, <span key="b">Field B</span>]} /> },
        { name: 'forecast', width: 390, render: ({ MatchupForecastSummary }) => <div>
            <MatchupForecastSummary forecast={forecast(0.68)} pending={false} stale={false} error={false} myMemberId="a" opponentMemberId="b" />
            <MatchupForecastSummary forecast={forecast(0.2)} pending={false} stale={false} error={false} myMemberId="a" opponentMemberId="b" />
            <MatchupForecastSummary forecast={null} pending stale={false} error={false} myMemberId="a" opponentMemberId="b" />
        </div> },
        { name: 'taxi-choice', width: 390, render: ({ TaxiAcquisitionChoice }) => <div><TaxiAcquisitionChoice value onChange={noop} /><TaxiAcquisitionChoice value={false} disabled onChange={noop} /></div> },
        { name: 'deferred', width: 390, render: ({ DeferredContent }) => <div><DeferredContent ready><span>Ready content</span></DeferredContent><DeferredContent ready={false} fallback={<span>Loading</span>} /></div> },
    ],
}

export default suite
