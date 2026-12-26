import { fireEvent } from '@testing-library/react'
import { vi } from 'vitest'

// Queries over rendered DOM, for tests that render with Testing Library.

export const testIdOf = (node: Element): string | null => node.getAttribute('data-testid')
export const labelOf = (node: Element): string | null => node.getAttribute('aria-label')
export const hintOf = (node: Element): string | null => node.getAttribute('aria-description')

const all = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)]

export const findAllByTestId = (root: ParentNode, id: string) => all(root, `[data-testid="${CSS.escape(id)}"]`)
export function findByTestId(root: ParentNode, id: string) {
    const found = findAllByTestId(root, id)
    if (found.length !== 1) throw new Error(`Expected one element with test id "${id}", found ${found.length}`)
    return found[0]
}

export const findAllByLabel = (root: ParentNode, label: string) => all(root, `[aria-label="${CSS.escape(label)}"]`)
export function findByLabel(root: ParentNode, label: string) {
    const found = findAllByLabel(root, label)
    if (found.length !== 1) throw new Error(`Expected one element labelled "${label}", found ${found.length}`)
    return found[0]
}

/** Text elements: spans. */
export const textHosts = (root: ParentNode) => all(root, 'span')
/** The text of every span, in document order. */
export const texts = (root: ParentNode) => textHosts(root).map(node => node.textContent ?? '')

/** A single-line label: the shared `oneLine` class. */
export const isOneLine = (node: Element) => node.classList.contains('oneLine')
/** How many lines a text element may show: an inline `-webkit-line-clamp`, or 1 for `oneLine`. */
export function linesOf(node: HTMLElement): number | undefined {
    // happy-dom drops -webkit-line-clamp, so read the style React was given.
    const key = Object.keys(node).find(name => name.startsWith('__reactProps$'))
    const clamp = Number((key ? (node as unknown as Record<string, { style?: { WebkitLineClamp?: number } }>)[key].style?.WebkitLineClamp : undefined) ?? NaN)
    return Number.isFinite(clamp) ? clamp : isOneLine(node) ? 1 : undefined
}

export const headingHosts = (root: ParentNode) => all(root, '[role="heading"], h1, h2, h3, h4, h5, h6')
export const pressables = (root: ParentNode) => all(root, 'button')
/** Clicks the way a person does, then lets the click handler's awaited work finish before returning. */
export async function press(node: Element) {
    fireEvent.click(node)
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0)
    else await new Promise(resolve => setTimeout(resolve, 0))
}
/** A text field by test ID: its input or textarea. */
export function fieldOf(root: ParentNode, id: string) {
    const found = findAllByTestId(root, id).filter(node => node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)
    if (found.length !== 1) throw new Error(`Expected one text field with test id "${id}", found ${found.length}`)
    return found[0] as HTMLInputElement | HTMLTextAreaElement
}
/** Types into a text field the way a person does: the value changes and React's onChange runs. */
export const typeInto = (node: Element, value: string) => { fireEvent.change(node, { target: { value } }) }

/** An element's selected, disabled, expanded, checked and busy state, from its attributes. */
export function a11yState(node: Element): Record<string, unknown> {
    const flag = (name: string) => node.hasAttribute(name) ? node.getAttribute(name) !== 'false' : undefined
    const state: Record<string, unknown> = {
        selected: flag('aria-selected') ?? flag('aria-pressed'),
        disabled: node.getAttribute('aria-disabled') === 'true' || ('disabled' in node && node.disabled === true) ? true : flag('aria-disabled'),
        expanded: flag('aria-expanded'),
        checked: node.getAttribute('aria-checked') === 'mixed' ? 'mixed' : flag('aria-checked'),
        busy: flag('aria-busy'),
    }
    for (const key of Object.keys(state)) if (state[key] === undefined) delete state[key]
    return state
}

/** Every element under `root`, in document order, for predicate queries. */
export const elements = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('*')]

/** The element's parent. */
export const hostParent = (node: Element) => node.parentElement

/** Elements whose own text is exactly `text`, the way a host whose only child is that string matched before. */
export const findAllByText = (root: ParentNode, text: string) => elements(root).filter(node => node.children.length === 0 && node.textContent === text)
export function findByText(root: ParentNode, text: string) {
    const found = findAllByText(root, text)
    if (found.length !== 1) throw new Error(`Expected one element with the text "${text}", found ${found.length}`)
    return found[0]
}

/** Buttons whose visible text or label is `name`, as a person would find them. */
export const buttonsNamed = (root: ParentNode, name: string) =>
    pressables(root).filter(node => node.textContent?.trim() === name || labelOf(node) === name || node.getAttribute('title') === name)

/** Whether a `role="switch"` control is on. */
export const isSwitchOn = (node: Element) => node.getAttribute('aria-checked') === 'true'
/** Turns a switch on or off the way a person does, by clicking it when it is not already in that state. */
export function setSwitch(node: Element, on: boolean) {
    if (isSwitchOn(node) !== on) fireEvent.click(node)
}

/**
 * The props React last rendered onto a DOM element. It reads React's own per-element key, so use it only to keep a
 * handler from an earlier render, where no DOM event can stand in for a superseded callback.
 */
export function reactPropsOf(node: Element): Record<string, any> {
    const key = Object.keys(node).find(name => name.startsWith('__reactProps$'))
    if (!key) throw new Error('This element has no React props')
    return (node as unknown as Record<string, Record<string, any>>)[key]
}

/** An element's inline style as `{ camelCaseName: value }`, with pixel lengths as numbers, as React was given it. */
export function inlineStyle(node: HTMLElement): Record<string, string | number> {
    const style: Record<string, string | number> = {}
    for (let index = 0; index < node.style.length; index++) {
        const name = node.style.item(index)
        const value = node.style.getPropertyValue(name)
        const key = name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
        style[key] = /^-?\d+(\.\d+)?px$/.test(value) ? Number.parseFloat(value) : /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value
    }
    return style
}
