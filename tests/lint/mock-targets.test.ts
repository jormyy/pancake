import { ESLint } from 'eslint'
import { expect, it } from 'vitest'

it('rejects mocks of removed app modules that still let unrelated tests pass', async () => {
    const eslint = new ESLint()
    const [result] = await eslint.lintText(`
        vi.mock('@/components/home/DailyWaivers', () => ({}))
        vi.doMock('../../lib/league/realtime', () => ({}))
        vi.mock('@/hooks/use-scope', () => ({}))
        vi.mock('../../components/ui/Button', () => ({}))
    `, { filePath: 'tests/app/home-slot-capacity.test.ts' })
    expect(result.messages.filter(message => message.ruleId === 'pancake/mock-targets').map(message => message.line))
        .toEqual([2, 3])
})
