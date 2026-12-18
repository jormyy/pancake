import assert from 'node:assert/strict'
import { analyzeTradeEstimate, type TradeEstimateInputs } from '../../supabase/functions/_shared/tradeEstimate.ts'

// A quote and a re-analysis price a pick in the trade service's scorer, from inputs the database builds. The slot
// fixture keeps those inputs at each named state; this scores them as the service does, so each price checked is the
// one a manager sees after the odds are replaced, once a slot is set, and when only the nearest year has bands.
Deno.test('quotes and re-analysis price a pick from its slot odds, its set slot\'s tier and the nearest year\'s bands', async () => {
    const db = Deno.env.get('SUPABASE_DB_URL')
    assert.ok(db && ['127.0.0.1', 'localhost'].includes(new URL(db).hostname), 'Use an isolated local database')
    const run = await new Deno.Command('psql', {
        args: [db, '-X', '-v', 'ON_ERROR_STOP=1', '-v', 'emit_scored_inputs=1', '-f', 'tests/db/pick-slot-projections.sql'],
        stdin: 'null', stdout: 'piped', stderr: 'piped',
    }).output()
    assert.equal(run.code, 0, new TextDecoder().decode(run.stderr))
    const prices: Record<string, Record<string, number | undefined>> = {}
    for (const line of new TextDecoder().decode(run.stdout).split('\n')) {
        if (!line.startsWith('scored-input\t')) continue
        const [, state, pick, kind, text] = line.split('\t')
        const input = JSON.parse(text) as TradeEstimateInputs & { observedAt: string }
        const analysis = analyzeTradeEstimate(input, kind === 'reanalysis' ? Date.parse(input.observedAt) : Date.now())
        prices[state] = { ...prices[state], [kind]: analysis.assets.find(asset => asset.assetId === pick)?.values.overall }
    }
    assert.deepEqual(prices, {
        'priced from slot odds': { estimate: 600, reanalysis: 600 },
        'new odds, pricing failed': { estimate: 500, reanalysis: 500 },
        'second slot of three': { estimate: 500, reanalysis: 500 },
        'third slot of three': { estimate: 300, reanalysis: 300 },
        'nearest year bands': { estimate: 310, reanalysis: 310 },
    })
})
