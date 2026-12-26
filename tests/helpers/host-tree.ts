import type React from 'react'
import type { ReactTestInstance } from 'react-test-renderer'

// Queries for react-test-renderer trees of DOM hosts.

const isHost = (node: ReactTestInstance) => typeof node.type === 'string'

export const testIdOf = (node: ReactTestInstance): unknown => node.props['data-testid']
export const labelOf = (node: ReactTestInstance): unknown => node.props?.['aria-label']

export const findAllByTestId = (root: ReactTestInstance, id: string) => root.findAll(node => isHost(node) && testIdOf(node) === id)
export function findByTestId(root: ReactTestInstance, id: string) {
    const found = findAllByTestId(root, id)
    if (found.length !== 1) throw new Error(`Expected one host with test id "${id}", found ${found.length}`)
    return found[0]
}

/** Text hosts: spans. */
export const textHosts = (root: ReactTestInstance) => root.findAll(node => node.type === ('span' as React.ElementType))

/** A single-line label: the shared `oneLine` class. */
export const isOneLine = (node: ReactTestInstance) => String(node.props.className ?? '').split(' ').includes('oneLine')

/** How many lines a text host may show: an inline `WebkitLineClamp`, or 1 for `oneLine`. */
export const linesOf = (node: ReactTestInstance): number | undefined =>
    node.props.style?.WebkitLineClamp ?? (isOneLine(node) ? 1 : undefined)

/** A text field by test ID: the TextField or Input component that owns `onChange`. */
export function fieldOf(root: ReactTestInstance, id: string) {
    const found = root.findAll(node => !isHost(node) && node.props['data-testid'] === id && typeof node.props.onChange === 'function')
    if (found.length !== 1) throw new Error(`Expected one text field with test id "${id}", found ${found.length}`)
    return found[0]
}

/** Hosts labelled `label` through `aria-label`. */
export const findAllByLabel = (root: ReactTestInstance, label: string) => root.findAll(node => isHost(node) && labelOf(node) === label)
export function findByLabel(root: ReactTestInstance, label: string) {
    const found = findAllByLabel(root, label)
    if (found.length !== 1) throw new Error(`Expected one host labelled "${label}", found ${found.length}`)
    return found[0]
}

/** Heading hosts: `role="heading"`. */
export const headingHosts = (root: ReactTestInstance) => root.findAll(node => isHost(node) && node.props.role === 'heading')

/** Press targets: buttons. */
export const pressables = (root: ReactTestInstance) => root.findAll(node => node.type === ('button' as React.ElementType))
export const press = (node: ReactTestInstance) => node.props.onClick()

/** A host's selected, disabled, expanded, checked and busy state, read from its DOM attributes. */
export function a11yState(node: ReactTestInstance): Record<string, unknown> {
    const state: Record<string, unknown> = {
        selected: node.props['aria-selected'] ?? node.props['aria-pressed'],
        disabled: node.props.disabled ?? node.props['aria-disabled'],
        expanded: node.props['aria-expanded'],
        checked: node.props['aria-checked'],
        busy: node.props['aria-busy'],
    }
    for (const key of Object.keys(state)) if (state[key] === undefined) delete state[key]
    return state
}
export const hintOf = (node: ReactTestInstance): unknown => node.props['aria-description']

/** The nearest host ancestor, skipping the components in between. */
export function hostParent(node: ReactTestInstance) {
    let parent = node.parent
    while (parent && !isHost(parent)) parent = parent.parent
    return parent
}
