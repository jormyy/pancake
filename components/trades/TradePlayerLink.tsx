import { useContext, type ReactNode } from 'react'
import { BeforeTradePlayer } from '@/hooks/use-trade-player-return'
import { useRouter } from '@/lib/navigation'
import { preparePlayer } from '@/lib/prepare-player'
import { onPressIntent } from '@/lib/press-intent'
import { PlayerRowContent, type PlayerRowContentProps } from '@/components/player/PlayerRowContent'
import { tradePlayerDetailRoute, type TradePlayerIdentity } from '@/components/player/navigation'
import styles from './TradePlayerLink.module.css'

export function useTradePlayerNavigation() {
    const router = useRouter()
    const remember = useContext(BeforeTradePlayer)
    return (player: TradePlayerIdentity) => {
        remember()
        router.push(tradePlayerDetailRoute(player))
    }
}

export type TradePlayerLinkProps = Omit<PlayerRowContentProps, 'playerId' | 'locks'> & TradePlayerIdentity & { children?: ReactNode }

export function TradePlayerLink(props: TradePlayerLinkProps) {
    const openPlayer = useTradePlayerNavigation()
    return (
        <button type="button" className={styles.link} {...onPressIntent(() => preparePlayer(props.playerId))}
            onClick={() => openPlayer(props)} aria-label={`View ${props.name} stats`}>
            {props.children ?? <PlayerRowContent {...props} />}
        </button>
    )
}
