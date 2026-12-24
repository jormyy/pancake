import { afterEach, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, NativeModules: { BlobModule: null }, AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) } }))

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules() })

it('sends a failed read once instead of retrying it with the same headers', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => { throw new TypeError('Failed to fetch') })
    vi.stubGlobal('fetch', fetch)
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321')
    vi.stubEnv('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'synthetic-test-key')
    const { supabase } = await import('@/lib/supabase')
    const reads = () => fetch.mock.calls.filter(([input]) => String(input instanceof Request ? input.url : input).includes('/rest/v1/roster_players'))
    const result = supabase.from('roster_players').select('id').then(value => value, error => ({ thrown: error }))
    await vi.advanceTimersByTimeAsync(10_000)
    await result
    expect(reads()).toHaveLength(1)
})
