import React, { useLayoutEffect, useRef } from 'react'

/** A mounted component instance, with the props it last rendered with. */
export type Instance<P = Record<string, any>> = { props: P }

const live = new Map<string, Set<Instance>>()

/**
 * Wraps a real component so a test can read the props each mounted instance received while the component itself still
 * renders. Use it in a `vi.mock` factory that spreads the original module.
 */
export function spyComponent<P extends object>(name: string, Component: React.ComponentType<P>) {
    function Spy(props: P) {
        const instance = useRef<Instance>({ props })
        instance.current.props = props
        useLayoutEffect(() => {
            const mounted = instance.current
            const instances = live.get(name) ?? new Set<Instance>()
            live.set(name, instances)
            instances.add(mounted)
            return () => { instances.delete(mounted) }
        }, [])
        return React.createElement(Component, props)
    }
    Spy.displayName = name
    return Spy
}

/** Mounted instances of a spied component, in mount order. */
export const instancesOf = (name: string) => [...(live.get(name) ?? [])]
export function instanceOf(name: string) {
    const found = instancesOf(name)
    if (found.length !== 1) throw new Error(`Expected one mounted ${name}, found ${found.length}`)
    return found[0]
}
