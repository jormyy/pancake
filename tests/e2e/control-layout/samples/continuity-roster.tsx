import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { WebAppShell } from '@/components/navigation/WebTabShell'
import { ReadOnlyRosterPlayerItem } from '@/components/roster/RosterItems'
import { Page, PageHeader } from '@/components/ui/Page'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { BOOT_SHELL_CSS, BOOT_SHELL_HTML } from '@/constants/boot-shell'
import { rosterPlayer } from '@/tests/helpers/fixtures'
import fonts from '@/web/fonts.css?inline'

const roster = Array.from({ length: 24 }, (_, i) => rosterPlayer({
    id: `slot-${i}`,
    players: { ...rosterPlayer().players, id: `p-${i}`, display_name: `Player ${i}`, years_exp: i % 4 },
}))

export default function Roster() {
    const [boot, showBoot] = useState(true)
    return <MemoryRouter initialEntries={['/team-roster']}>
        <style>{fonts + '#root,body,html{height:100%}body{overflow:hidden}#root{display:flex}'}</style>
        {boot ? <>
            <style>{BOOT_SHELL_CSS}</style>
            <div dangerouslySetInnerHTML={{ __html: BOOT_SHELL_HTML }} onClick={event => {
                event.preventDefault()
                showBoot(false)
            }} />
        </> : <WebAppShell>
            <Page title="Team roster">
                <PageHeader title="Team roster" onBack={() => showBoot(true)} backLabel="Close team roster" />
                <ScrollArea data-testid="team" style={{ flex: 1 }}>
                    {roster.map(item => <ReadOnlyRosterPlayerItem item={item} key={item.id} onClick={() => {}} />)}
                </ScrollArea>
            </Page>
        </WebAppShell>}
    </MemoryRouter>
}
