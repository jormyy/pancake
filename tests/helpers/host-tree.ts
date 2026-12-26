import type React from 'react'
import type { ReactTestInstance } from 'react-test-renderer'

// Queries for react-test-renderer trees that mix React Native hosts (mocked as 'View'/'Text') with converted DOM
// components ('div'/'span'), while phase 3 of the DOM migration is in progress.

const isHost = (node: ReactTestInstance) => typeof node.type === 'string'

export const testIdOf = (node: ReactTestInstance): unknown => node.props['data-testid'] ?? node.props['data-testid']
export const labelOf = (node: ReactTestInstance): unknown => node.props?.['aria-label'] ?? node.props?.['aria-label']

export const findAllByTestId = (root: ReactTestInstance, id: string) => root.findAll(node => isHost(node) && testIdOf(node) === id)
export function findByTestId(root: ReactTestInstance, id: string) {
    const found = findAllByTestId(root, id)
    if (found.length !== 1) throw new Error(`Expected one host with test id "${id}", found ${found.length}`)
    return found[0]
}

/** Text hosts: React Native Text and DOM spans. */
export const textHosts = (root: ReactTestInstance) => root.findAll(node => node.type === ('Text' as React.ElementType) || node.type === ('span' as React.ElementType))

/** A single-line label: React Native `numberOfLines={1}` or the shared `oneLine` class. */
export const isOneLine = (node: ReactTestInstance) =>
    node.props.numberOfLines === 1 || String(node.props.className ?? '').split(' ').includes('oneLine')

/** How many lines a text host may show: React Native `numberOfLines`, an inline `WebkitLineClamp`, or 1 for `oneLine`. */
export const linesOf = (node: ReactTestInstance): number | undefined =>
    node.props.numberOfLines ?? node.props.style?.WebkitLineClamp ?? (isOneLine(node) ? 1 : undefined)

/** A text field by test ID: the TextField component or a mocked React Native TextInput, whichever owns `onChangeText`. */
export function fieldOf(root: ReactTestInstance, id: string) {
    const found = root.findAll(node => node.props['data-testid'] === id && typeof node.props.onChangeText === 'function')
    if (found.length !== 1) throw new Error(`Expected one text field with test id "${id}", found ${found.length}`)
    return found[0]
}

/** Hosts labelled `label` through `accessibilityLabel` or `aria-label`. */
export const findAllByLabel = (root: ReactTestInstance, label: string) => root.findAll(node => isHost(node) && labelOf(node) === label)
export function findByLabel(root: ReactTestInstance, label: string) {
    const found = findAllByLabel(root, label)
    if (found.length !== 1) throw new Error(`Expected one host labelled "${label}", found ${found.length}`)
    return found[0]
}

/** Heading hosts: React Native `accessibilityRole="header"` or `role="heading"`. */
export const headingHosts = (root: ReactTestInstance) =>
    root.findAll(node => isHost(node) && (node.props.accessibilityRole === 'header' || node.props.role === 'heading'))

/** Press targets: mocked React Native `Pressable` hosts and DOM buttons. */
export const pressables = (root: ReactTestInstance) =>
    root.findAll(node => node.type === ('Pressable' as React.ElementType) || node.type === ('button' as React.ElementType))
/** Presses a target from `pressables`, whichever handler it has. */
export const press = (node: ReactTestInstance) => (node.props.onClick ?? node.props.onClick)()

/** React Native's accessibilityState, or the same keys read back from a DOM host's aria attributes. */
export function a11yState(node: ReactTestInstance): Record<string, unknown> {
    if (node.props.accessibilityState) return node.props.accessibilityState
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
/** React Native's accessibilityHint, or react-native-web's aria-description. */
export const hintOf = (node: ReactTestInstance): unknown => node.props['aria-description'] ?? node.props['aria-description']

/** The nearest host ancestor, skipping the components in between. */
export function hostParent(node: ReactTestInstance) {
    let parent = node.parent
    while (parent && !isHost(parent)) parent = parent.parent
    return parent
}
