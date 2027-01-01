import { afterEach } from 'vitest'

// DOM tests share one window per file; start each test with empty web storage and nothing being sent, as a fresh page would.
if (typeof window !== 'undefined') {
    afterEach(async () => {
        for (const storage of [window.localStorage, window.sessionStorage]) if (typeof storage?.clear === 'function') storage.clear()
        const { forgetSending } = await import('@/lib/sending')
        forgetSending()
    })
}
