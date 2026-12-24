import { View } from 'react-native'
import { PlayerEligibilityContext } from '@/contexts/player-eligibility-context'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/PlayerRow')

const today = new Date()
const birthdayToday = `2001-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
const lock = { assetKind: 'player' as const, assetId: 'p', sourceKind: 'trade' as const, sourceId: 't', reason: 'In a pending trade' }
const base = { name: 'E2E Player001', team: 'ATL', positions: ['PG', 'SG'], jerseyNumber: '15' }
const tableStats = <View style={{ flexDirection: 'row', gap: 12 }}>{['42.2', '30.0', '24.0'].map((value) => <View key={value} style={{ width: 36, height: 16, backgroundColor: '#e8dccb' }} />)}</View>

const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/ui/PlayerRow'),
    after: () => import('@/components/ui/PlayerRow'),
    cases: [
        { name: 'standard', render: ({ PlayerRow }) => <View style={{ flexDirection: 'row' }}><PlayerRow {...base} /></View> },
        { name: 'standard-stats', render: ({ PlayerRow }) => <View style={{ flexDirection: 'row' }}><PlayerRow {...base} stats="42.2 FP · 30.0 mins" injuryStatus="Out" /></View> },
        { name: 'live-stats', render: ({ PlayerRow }) => <View style={{ flexDirection: 'row' }}><PlayerRow {...base} stats="18.5 FP · 22 mins · Q3" live /></View> },
        { name: 'compact', render: ({ PlayerRow }) => <View style={{ flexDirection: 'row' }}><PlayerRow {...base} compact stats="12.0 FP" injuryStatus="DTD" /></View> },
        { name: 'long-name', width: 240, render: ({ PlayerRow }) => <View style={{ flexDirection: 'row' }}><PlayerRow {...base} name="A Very Long Player Name That Must Remain Visible" stats="A long stats line that should be cut to one line on a standard row" /></View> },
        { name: 'tags-rookie', render: ({ PlayerRow }) => <PlayerEligibilityContext.Provider value={2}><View style={{ flexDirection: 'row' }}>
            <PlayerRow {...base} showTags yearsExp={0} careerGames={12} age={20} stats="5.0 FP · 12.0 mins" />
        </View></PlayerEligibilityContext.Provider> },
        { name: 'tags-year-taxi', render: ({ PlayerRow }) => <PlayerEligibilityContext.Provider value={2}><View style={{ flexDirection: 'row' }}>
            <PlayerRow {...base} showTags yearsExp={2} careerGames={70} onTaxi birthdate="2003-02-11" stats="9.1 FP" />
        </View></PlayerEligibilityContext.Provider> },
        { name: 'tags-no-stats', render: ({ PlayerRow }) => <PlayerEligibilityContext.Provider value={2}><View style={{ flexDirection: 'row' }}>
            <PlayerRow {...base} showTags yearsExp={1} careerGames={null} age={22} />
        </View></PlayerEligibilityContext.Provider> },
        { name: 'table', width: 600, render: ({ PlayerRow }) => <PlayerEligibilityContext.Provider value={2}><View style={{ flexDirection: 'row' }}>
            <PlayerRow {...base} variant="table" showTags yearsExp={0} careerGames={3} age={19} stats={tableStats} />
        </View></PlayerEligibilityContext.Provider> },
        { name: 'pins-locks-metadata', render: ({ PlayerRow }) => <View style={{ flexDirection: 'row' }}>
            <PlayerRow {...base} lineupPin="start" locks={[lock]} metadata={<View style={{ width: 24, height: 12, backgroundColor: '#e8dccb' }} />} />
        </View> },
        { name: 'birthday', render: ({ PlayerRow }) => <View style={{ flexDirection: 'row', padding: 6 }}><PlayerRow {...base} showTags yearsExp={3} birthdate={birthdayToday} /></View> },
        { name: 'no-team', render: ({ PlayerRow }) => <View style={{ flexDirection: 'row' }}><PlayerRow name="No Team" positions={['C']} jerseyNumber={null} /></View> },
    ],
}

export default suite
