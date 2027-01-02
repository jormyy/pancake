import { useEffect, useState, type ComponentType, type ReactElement } from 'react'
import { Button } from '@/components/ui/Button'
import { controlSize } from '@/constants/tokens'
import styles from './deferred-screen.module.css'

type ScreenModule<P extends object> = { default: ComponentType<P> }

export type DeferredScreenComponent<P extends object> = ((props: P) => ReactElement | null) & {
    preload: () => Promise<ComponentType<P>>
}

export function createDeferredScreen<P extends object>(
    load: () => Promise<ScreenModule<P>>,
): DeferredScreenComponent<P> {
    let loaded: ComponentType<P> | null = null
    let pending: Promise<ComponentType<P>> | null = null

    function preload(): Promise<ComponentType<P>> {
        if (loaded) return Promise.resolve(loaded)
        if (!pending) {
            pending = load()
                .then((module) => {
                    loaded = module.default
                    return module.default
                })
                .catch((error) => {
                    pending = null
                    throw error
                })
        }
        return pending
    }

    function DeferredScreen(props: P) {
        const [Component, setComponent] = useState<ComponentType<P> | null>(() => loaded)
        const [failed, setFailed] = useState(false)
        const [attempt, setAttempt] = useState(0)

        useEffect(() => {
            // The import can settle after the first render but before this effect; adopt it instead of rendering nothing.
            if (loaded) {
                const ready = loaded
                setComponent(() => ready)
                return
            }
            let active = true
            setFailed(false)
            preload()
                .then((component) => {
                    if (active) setComponent(() => component)
                })
                .catch(() => {
                    if (active) setFailed(true)
                })
            return () => {
                active = false
            }
        }, [attempt])

        if (Component) return <Component {...props} />
        if (failed)
            return (
                <div className={styles.container}>
                    <span role="alert" className={styles.message}>
                        This screen could not load.
                    </span>
                    <Button
                        title="Retry"
                        size="sm"
                        variant="outline"
                        style={{ minWidth: controlSize.minTouch }}
                        onClick={() => setAttempt((value) => value + 1)}
                    />
                </div>
            )
        return null
    }

    DeferredScreen.preload = preload
    return DeferredScreen as DeferredScreenComponent<P>
}
