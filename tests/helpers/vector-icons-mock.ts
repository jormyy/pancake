import { vi } from 'vitest'

vi.mock('@/components/ui/MaterialIcons', async () => {
    const { mockHost } = await import('./mock-host')
    return { default: mockHost('MaterialIcons') }
})
