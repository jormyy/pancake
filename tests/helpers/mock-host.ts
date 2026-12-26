import React from 'react'

/** A mocked component's marker element, which keeps the props it was last rendered with. */
export type MockElement = HTMLElement & { props: Record<string, any> }

/**
 * A stand-in component for `vi.mock` factories. It renders a marker element tagged with the component's name and
 * attaches its latest props to that element, so a test can read what the screen passed and call its callbacks.
 */
const BUTTONS = new Set(['Button', 'PressButton'])

const hosts = new Map<string, ReturnType<typeof createMockHost>>()

/** The stand-in for `name`, created once so it can be used inside render without remounting. */
export function mockHost(name: string) {
    let host = hosts.get(name)
    if (!host) hosts.set(name, host = createMockHost(name))
    return host
}

function createMockHost(name: string) {
    function MockHost(props: Record<string, unknown> & { children?: React.ReactNode }) {
        const attach = (node: HTMLElement | null) => {
            if (node) Object.defineProperty(node, 'props', { configurable: true, get: () => props })
        }
        const children = typeof props.children === 'function' ? null : props.children
        // Accessibility and test attributes, and clicks, reach the marker as they would the real element.
        const attributes: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(props)) {
            if (/^(aria-|data-)/.test(key) || ['role', 'id', 'title'].includes(key)) {
                if (['string', 'number', 'boolean'].includes(typeof value)) attributes[key] = value
            }
        }
        // Button stand-ins render a real button, so disabled and clicks behave as they would.
        if (BUTTONS.has(name)) return React.createElement('button', { ...attributes, type: 'button', className: props.className, disabled: props.disabled, 'data-mock': name, ref: attach, onClick: props.onClick }, children)
        return React.createElement('mock-host', { ...attributes, className: props.className, 'data-mock': name, ref: attach, onClick: props.onClick }, children)
    }
    MockHost.displayName = name
    return MockHost
}

export const findAllMocks = (root: ParentNode, name: string) => [...root.querySelectorAll(`[data-mock="${name}"]`)] as MockElement[]
export function findMock(root: ParentNode, name: string) {
    const found = findAllMocks(root, name)
    if (found.length !== 1) throw new Error(`Expected one mocked ${name}, found ${found.length}`)
    return found[0]
}

/** Mocked components of any kind whose props include every key and value in `props`. */
export const findAllMocksByProps = (root: ParentNode, props: Record<string, unknown>) => ([...root.querySelectorAll('[data-mock]')] as MockElement[])
    .filter(node => Object.entries(props).every(([key, value]) => node.props[key] === value))
export function findMockByProps(root: ParentNode, props: Record<string, unknown>) {
    const found = findAllMocksByProps(root, props)
    if (found.length !== 1) throw new Error(`Expected one mocked component with ${JSON.stringify(props)}, found ${found.length}`)
    return found[0]
}

/** Every mocked component under `root`, in document order, for predicate queries over their props. */
export const allMocks = (root: ParentNode) => [...root.querySelectorAll('[data-mock]')] as MockElement[]
