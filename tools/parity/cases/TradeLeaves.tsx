import { View } from '../layout'
import { trade } from '@/tests/helpers/fixtures'
import { storedDraftYear } from '@/lib/picks'
import type { Trade } from '@/lib/trades'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/trades/TradePickLabel') & typeof import('@/components/trades/SavedTradeEstimate')
    & typeof import('@/components/trades/TradeRemoveButton') & typeof import('@/components/trades/TradeBlockNoteEditor')

const files = ['TradePickLabel', 'SavedTradeEstimate', 'TradeRemoveButton', 'TradeBlockNoteEditor'] as const
const noop = () => {}
const save = async () => true
const pick = (round: number, original: string, slot?: number) => ({
    kind: 'pick' as const, pickId: `p${round}`, seasonYear: storedDraftYear(2028), round, originalTeamName: original,
    fromMemberId: 'mike', toMemberId: 'matthew', fromTeamName: "Mike's Minions", toTeamName: 'Matthew', ...slot ? { pickNumber: slot, slotFinal: true } : {},
})
const context = { viewerMemberId: 'matthew', memberNames: { mike: "Mike's Minions", matthew: 'Matthew' } }
const estimate = { quoteId: 'quote', modelVersion: 'onenumber-trade-curve-v6', inputVersion: '1', createdAt: '2026-10-27T12:00:00Z',
    teams: [{ memberId: 'member-a', valuesSent: 100, valuesReceived: 120, impact: 20, shortTermPoints: 0, longTermValue: 0, packageEffect: 0, replacementEffect: 0, rosterSlotEffect: 0 },
        { memberId: 'member-b', valuesSent: 120, valuesReceived: 100, impact: -20, shortTermPoints: 0, longTermValue: 0, packageEffect: 0, replacementEffect: 0, rosterSlotEffect: 0 }] } as unknown as Trade['estimate']
const blockItem = { id: 'b1', memberId: 'me', teamName: 'Team', updatedAt: '', note: 'Looking for a first-round pick and a starter who can defend',
    asset: { kind: 'player', playerId: 'p', playerName: 'Player', position: 'PF', nbaTeam: 'MIL' } } as never
const row = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8 }

const suite: ParitySuite<Module> = {
    before: async () => Object.assign({}, ...await Promise.all(files.map(file => loadBefore(`components/trades/${file}`)))) as Module,
    after: async () => Object.assign({}, ...await Promise.all([
        import('@/components/trades/TradePickLabel'), import('@/components/trades/SavedTradeEstimate'),
        import('@/components/trades/TradeRemoveButton'), import('@/components/trades/TradeBlockNoteEditor'),
    ])) as Module,
    cases: [
        { name: 'pick-labels', render: ({ TradePickLabel }) => <View style={{ gap: 8 }}>
            <TradePickLabel pick={pick(1, "Mike's Minions")} context={context} />
            <TradePickLabel pick={pick(2, 'Matthew', 14)} context={context} showDirection={false} />
            <View style={{ width: 160 }}><TradePickLabel pick={pick(1, 'A very long original team name for a pick')} context={context} /></View>
            <View style={{ width: 160 }}><TradePickLabel pick={pick(1, 'A very long original team name for a pick')} context={context} lines={1} /></View>
        </View> },
        { name: 'saved-estimate', render: ({ SavedTradeEstimate }) => <SavedTradeEstimate trade={trade({ estimate })} myMemberId="member-b" /> },
        { name: 'remove-and-note', render: ({ TradeRemoveButton, TradeBlockNoteButton }) => <View style={row}>
            <View style={{ flex: 1 }} />
            <TradeBlockNoteButton label="Player" disabled={false} onClick={noop} />
            <TradeBlockNoteButton label="Player" disabled onClick={noop} />
            <TradeRemoveButton label="Team B" data-testid="remove" onClick={noop} />
        </View> },
        { name: 'note-editor', render: ({ TradeBlockNoteEditor }) => <TradeBlockNoteEditor item={blockItem} label="Player" disabled={false} onSave={save} onClose={noop} /> },
        { name: 'note-editor-empty', render: ({ TradeBlockNoteEditor }) => <TradeBlockNoteEditor item={{ ...blockItem as object, note: null } as never} label="Player" disabled onSave={save} onClose={noop} /> },
    ],
}

export default suite
