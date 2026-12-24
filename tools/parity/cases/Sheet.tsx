import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/Sheet')

const rows = (count: number) => Array.from({ length: count }, (_, index) => (
    <div key={index} style={{ padding: '10px 0', borderBottom: '1px solid var(--pancake-border-light)', fontFamily: 'var(--pancake-font-system)' }}>Option {index + 1}</div>
))
const phone = { width: 390, height: 844 }
const desktop = { width: 1440, height: 900 }

const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/ui/Sheet'),
    after: () => import('@/components/ui/Sheet'),
    cases: [
        { name: 'phone-titled', portal: phone, render: ({ Sheet }) => <Sheet visible title="Switch league" onClose={() => {}}>{rows(4)}</Sheet> },
        { name: 'phone-untitled', portal: phone, render: ({ Sheet }) => <Sheet visible accessibilityLabel="Menu" onClose={() => {}}>{rows(3)}</Sheet> },
        { name: 'phone-overflow', portal: phone, render: ({ Sheet }) => <Sheet visible title="Long list" onClose={() => {}}>{rows(40)}</Sheet> },
        { name: 'desktop-titled', portal: desktop, render: ({ Sheet }) => <Sheet visible title="League settings" onClose={() => {}}>{rows(5)}</Sheet> },
        { name: 'desktop-untitled', portal: desktop, render: ({ Sheet }) => <Sheet visible accessibilityLabel="Menu" onClose={() => {}}>{rows(30)}</Sheet> },
    ],
}

export default suite
