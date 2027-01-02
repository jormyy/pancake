import { confirmAction } from '@/lib/alert'

declare const decision: unique symbol
export type Confirmed<Action extends string, Target = string> = Target & { readonly [decision]: Action }

type Action = 'stop' | 'reset' | 'reject' | 'withdraw' | 'veto'

// Capture the ID before opening the prompt. A later selection must never inherit the answer.
export function confirmTarget<A extends Action>(action: A, id: string, title: string, message: string,
    proceed: (id: Confirmed<NoInfer<A>>) => void, confirmText: string) {
    confirmAction(title, message, () => proceed(id as Confirmed<typeof action>), confirmText)
}
