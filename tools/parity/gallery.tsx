import { type ReactNode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { themeVariablesCss } from '@/constants/tokens'
import '@/web/fonts.css'

/** `portal` cases render alone on their own page at `viewport`, and the runner compares the whole viewport. */
export type ParityCase<M> = { name: string; width?: number; portal?: { width: number; height: number }; render: (module: M) => ReactNode }
export type ParitySuite<M> = { before: () => Promise<M>; after: () => Promise<M>; cases: ParityCase<M>[] }

const baseModules = import.meta.glob('/tools/parity/base/**/*.{ts,tsx}')
const currentModules = import.meta.glob(['/app/**/*.{ts,tsx}', '/components/**/*.{ts,tsx}', '/hooks/**/*.ts', '/lib/**/*.{ts,tsx}'])
const suites = import.meta.glob<{ default: ParitySuite<unknown> }>('/tools/parity/cases/*.tsx')

/** Loads the base version of a source module (path without extension), or the current one when it is unchanged. */
export function loadBefore<M>(source: string): Promise<M> {
    for (const extension of ['tsx', 'ts']) {
        const load = baseModules[`/tools/parity/base/${source}.${extension}`] ?? currentModules[`/${source}.${extension}`]
        if (load) return load() as Promise<M>
    }
    return Promise.reject(new Error(`No module for ${source}`))
}

const theme = document.createElement('style')
theme.textContent = themeVariablesCss()
document.head.appendChild(theme)

function Gallery() {
    const [loaded, setLoaded] = useState<{ suite: ParitySuite<unknown>; modules: [unknown, unknown] } | null>(null)
    useEffect(() => {
        const name = new URLSearchParams(location.search).get('suite')
        const load = suites[`/tools/parity/cases/${name}.tsx`]
        if (!load) throw new Error(`Unknown parity suite ${name}`)
        void load().then(async ({ default: suite }) => setLoaded({ suite, modules: await Promise.all([suite.before(), suite.after()]) }))
    }, [])
    if (!loaded) return null
    const { suite, modules } = loaded
    const params = new URLSearchParams(location.search)
    const only = suite.cases.find(item => item.name === params.get('case'))
    if (only) {
        const side = params.get('side') === 'after' ? 1 : 0
        return <div data-parity-ready="true">{only.render(modules[side] as never)}</div>
    }
    return (
        <div data-parity-ready="true">
            {suite.cases.map(item => (
                <div key={item.name} style={{ display: 'flex', gap: 24, marginBottom: 24, alignItems: 'flex-start' }}>
                    {item.portal ? <div data-case={item.name} data-side="before" data-portal={JSON.stringify(item.portal)} /> : (['before', 'after'] as const).map((side, index) => (
                        <div key={side} data-case={item.name} data-side={side} style={{ width: item.width ?? 358, display: 'flex', flexDirection: 'column' }}>
                            {item.render(modules[index] as never)}
                        </div>
                    ))}
                </div>
            ))}
        </div>
    )
}

// Load every face before the first render, so no case ever paints its text in a fallback font first.
void Promise.all([...document.fonts].map(face => face.load().catch(() => undefined)))
    .then(() => createRoot(document.getElementById('root')!).render(<Gallery />))
