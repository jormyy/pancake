import { expect, it } from 'vitest'
import { BOOT_SHELL_CSS } from '@/constants/boot-shell'
import { checkDesignTree } from '../helpers/design-tree'
import { bootShellBackdropViolations, gradientViolations } from '../../scripts/check-design-system.mjs'


it('rejects gradient backdrops in app and component sources', () => {
    expect(gradientViolations(`const style = { backgroundImage: 'linear-gradient(#fff, #000)' }`, 'components/Fixture.tsx')).toEqual([
        expect.objectContaining({ file: 'components/Fixture.tsx', line: 1, kind: 'gradient' }),
    ])
    expect(gradientViolations(`import LinearGradient from 'expo-linear-gradient'`, 'app/Fixture.tsx')).toHaveLength(1)
    expect(gradientViolations(`const style = { backgroundColor: colors.bgScreen }`, 'components/Fixture.tsx')).toEqual([])
    expect(gradientViolations(`const style = { backgroundImage: webBackgrounds.sidebar }`, 'constants/tokens.ts')).toEqual([])
})

it('finds gradient backdrops in screens, components and deferred recovery styles', () => {
    const backdrop = 'linear-gradient(var(--pancake-bg-screen), var(--pancake-bg-card))'
    const violations = checkDesignTree({
        'app/home.tsx': `const style = { backgroundImage: '${backdrop}' }`,
        'components/Card.module.css': `.card { background-image: ${backdrop}; }`,
        'lib/deferred-screen.module.css': `.notice { background: ${backdrop}; }`,
    })
    expect(violations).toMatchObject([
        { file: 'app/home.tsx', kind: 'gradient' },
        { file: 'components/Card.module.css', kind: 'gradient' },
        { file: 'lib/deferred-screen.module.css', kind: 'gradient' },
    ])
})

it('keeps the boot shell screen surfaces flat', () => {
    expect(bootShellBackdropViolations(BOOT_SHELL_CSS)).toEqual([])
    expect(bootShellBackdropViolations(`#pancake-boot-shell{background-color:var(--pancake-bg-screen);background-image:linear-gradient(#fff,#000);}`)).toEqual([
        expect.objectContaining({ file: 'constants/boot-shell.ts', kind: 'gradient' }),
    ])
    expect(bootShellBackdropViolations(`.pbs-content{background-image:linear-gradient(#fff,#000);}`)).toHaveLength(1)
    expect(bootShellBackdropViolations(`.pbs-side{background-image:linear-gradient(#fff,#000);}`)).toEqual([])
})
