import assert from 'node:assert/strict'

const round = x => Number(x.toFixed(6))

export class Measurements {
    #rows = new Map()
    #times = new Map()

    time(name, run) {
        const start = performance.now()
        const value = run()
        const elapsed = performance.now() - start
        if (!this.#times.has(name)) this.#times.set(name, [])
        this.#times.get(name).push(elapsed)
        return value
    }

    #row(name) {
        if (!this.#rows.has(name)) this.#rows.set(name, {
            n: 0, sum: 0, abs: 0, squares: 0, log: 0,
            bins: Array.from({ length: 10 }, () => ({ count: 0, predicted: 0, observed: 0 })),
        })
        const row = this.#rows.get(name)
        row.n++
        return row
    }

    points(name, forecast, actual) {
        assert.ok(Number.isFinite(forecast) && Number.isFinite(actual), name)
        const row = this.#row(name)
        row.sum += forecast - actual
        row.abs += Math.abs(forecast - actual)
        row.squares += (forecast - actual) ** 2
    }

    // Binary forecasts score just one side. For mutually exclusive slots use the sum
    // of squared errors per pick, not the mean over slots (which rewards wider drafts).
    probability(name, probabilities, outcomes) {
        assert.equal(probabilities.length, outcomes.length)
        for (const values of [probabilities, outcomes]) {
            assert.ok(values.every(p => Number.isFinite(p) && p >= 0 && p <= 1), name)
            assert.ok(Math.abs(values.reduce((a, b) => a + b, 0) - 1) < 1e-8, name)
        }
        const row = this.#row(name)
        row.classes = probabilities.length
        for (let i = 0; i < probabilities.length; i++) {
            const p = probabilities[i], y = outcomes[i]
            row.log -= y * Math.log(Math.max(p, 1e-12))
            if (row.classes === 2 && i === 1) continue
            row.squares += (p - y) ** 2
            const bin = row.bins[Math.min(9, Math.floor(p * 10))]
            bin.count++
            bin.predicted += p
            bin.observed += y
        }
    }

    report() {
        const scores = {}, timings = {}
        for (const [name, row] of this.#rows) {
            const { n, classes, bins } = row
            if (!classes) {
                scores[name] = { n, mae: round(row.abs / n), rmse: round(Math.sqrt(row.squares / n)), bias: round(row.sum / n) }
                continue
            }
            const gap = bins.reduce((sum, b) => sum + Math.abs(b.predicted - b.observed), 0)
            scores[name] = { n, brier: round(row.squares / n), logLoss: round(row.log / n),
                ece: round(gap / (classes === 2 ? n : n * classes)) }
            if (['reference', 'matchup', 'candidate', 'variance ×1'].includes(name)) scores[name].bins = bins.map(b => b.count ? [b.count, round(b.predicted / b.count), round(b.observed / b.count)] : null)
        }
        for (const [name, times] of this.#times) {
            times.sort((a, b) => a - b)
            const us = q => round(times[Math.floor(q * times.length)] * 1000)
            timings[name] = { calls: times.length, medianUs: us(0.5), p95Us: us(0.95) }
        }
        return { scores, timings }
    }
}
