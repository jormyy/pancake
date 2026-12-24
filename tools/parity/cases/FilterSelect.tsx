import { useEffect, useRef, type ReactNode } from 'react'
import { loadBefore, type ParitySuite } from '../gallery'

type Module = typeof import('@/components/ui/FilterSelect')

const health = [{ key: 'all', label: 'All' }, { key: 'out', label: 'Out' }, { key: 'questionable', label: 'Questionable' }] as const
const teams = ['ATL', 'BOS', 'BKN', 'CHA', 'CHI', 'CLE', 'DAL', 'DEN', 'DET', 'GSW'].map((key) => ({ key, label: key }))
const longLabel = [{ key: 'all', label: 'All positions' }, { key: 'long', label: 'Point guard, shooting guard and small forward eligible' }] as const
const noop = () => {}
const phone = { width: 390, height: 844 }

/** Opens the trigger's sheet once mounted, the way a tap would. */
function Opened({ children }: { children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null)
    useEffect(() => { ref.current?.querySelector<HTMLElement>('button, [role="button"]')?.click() }, [])
    return <div ref={ref}>{children}</div>
}

const row = (children: ReactNode) => <div style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{children}</div>

const suite: ParitySuite<Module> = {
    before: () => loadBefore<Module>('components/ui/FilterSelect'),
    after: () => import('@/components/ui/FilterSelect'),
    cases: [
        { name: 'field-default', render: ({ FilterSelect }) => <FilterSelect label="Health" value="all" options={health} onChange={noop} /> },
        { name: 'field-selected', render: ({ FilterSelect }) => <FilterSelect label="Health" value="questionable" options={health} onChange={noop} /> },
        { name: 'field-pair', render: ({ FilterSelect, MultiSelect }) => row(<>
            <FilterSelect label="Health" value="out" options={health} onChange={noop} />
            <MultiSelect label="Team" options={teams} selected={['ATL', 'BOS']} onChange={noop} pluralLabel="teams" />
        </>) },
        { name: 'field-ellipsis', width: 200, render: ({ FilterSelect }) => <FilterSelect label="Position" value="long" options={longLabel} onChange={noop} /> },
        { name: 'chip-idle', render: ({ FilterSelect, MultiSelect }) => row(<>
            <FilterSelect variant="chip" label="Health" value="all" options={health} onChange={noop} />
            <MultiSelect variant="chip" label="Team" options={teams} selected={[]} onChange={noop} />
        </>) },
        { name: 'chip-active', render: ({ FilterSelect, MultiSelect }) => row(<>
            <FilterSelect variant="chip" label="Health" value="questionable" options={health} onChange={noop} />
            <MultiSelect variant="chip" label="Team" options={teams} selected={['DAL']} onChange={noop} />
        </>) },
        { name: 'chip-ellipsis', width: 160, render: ({ FilterSelect }) => <FilterSelect variant="chip" label="Position" value="long" options={longLabel} onChange={noop} /> },
        { name: 'single-sheet', portal: phone, render: ({ FilterSelect }) => <Opened><FilterSelect label="Health" value="out" options={health} onChange={noop} /></Opened> },
        { name: 'multi-sheet-empty', portal: phone, render: ({ MultiSelect }) => <Opened><MultiSelect label="Team" options={teams} selected={[]} onChange={noop} /></Opened> },
        { name: 'multi-sheet-selected', portal: phone, render: ({ MultiSelect }) => <Opened><MultiSelect label="Team" options={teams} selected={['BOS', 'DEN']} onChange={noop}
            renderLeading={(key) => <span style={{ width: 16, height: 16, borderRadius: 8, background: 'var(--pancake-primary)' }} aria-hidden data-team={key} />} /></Opened> },
        { name: 'multi-sheet-desktop', portal: { width: 1440, height: 900 }, render: ({ MultiSelect }) => <Opened><MultiSelect label="Team" options={teams} selected={['CHI']} onChange={noop} /></Opened> },
    ],
}

export default suite
