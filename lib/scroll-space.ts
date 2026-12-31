// Safari reports scrollTop beyond the end during a bounce. Only a real gap can
// retire existing space; a swipe can never create more of it.
export function usedScrollSpace(node: HTMLElement, reserved: number) {
    if (node.scrollTop <= 0) return 0
    const unused = Math.max(0, Math.floor(node.scrollHeight - node.clientHeight - node.scrollTop))
    return Math.max(0, reserved - unused)
}
