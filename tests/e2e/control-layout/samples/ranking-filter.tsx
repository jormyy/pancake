import { useState } from 'react'
import styles from '@/components/dynasty/DynastyHub.module.css'
import { FilterSelect } from '@/components/ui/FilterSelect'
import { Input } from '@/components/ui/Input'
import { usePageMetrics } from '@/components/ui/Page'
import { layout } from '@/constants/tokens'
import fonts from '@/web/fonts.css?inline'

const teams = [
    { key: 'all', label: 'All teams' },
    { key: 'mine', label: 'Harbor City Invitational Basketball Club (you)' },
    { key: 'rival', label: 'Harbor City Hoops' },
]

export default function RankingFilter() {
    const { padX } = usePageMetrics()
    const [team, select] = useState('all')
    return (
        <div className={styles.contentWrap} style={{ paddingInline: padX }}>
            <style>{fonts}</style>
            <section className={styles.searchRow} aria-label="Rankings">
                <Input
                    placeholder="Search rankings"
                    leftIcon="search"
                    aria-label="Search dynasty rankings"
                    containerStyle={{ flex: 1, maxWidth: layout.dynasty.searchMaxWidth }}
                />
                <div className={styles.teamFilter}>
                    <FilterSelect
                        label="League team"
                        variant="chip"
                        value={team}
                        options={teams}
                        onChange={select}
                    />
                </div>
            </section>
        </div>
    )
}
