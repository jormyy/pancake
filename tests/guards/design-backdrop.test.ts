import { expect, it, vi } from 'vitest'
import { BOOT_SHELL_CSS } from '@/constants/boot-shell'
import { bootShellBackdropViolations, designSystemViolations, gradientViolations } from '../../scripts/check-design-system.mjs'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

it('rejects gradient backdrops in app and component sources', () => {
    expect(gradientViolations(`const style = { backgroundImage: 'linear-gradient(#fff, #000)' }`, 'components/Fixture.tsx')).toEqual([
        expect.objectContaining({ file: 'components/Fixture.tsx', line: 1, kind: 'gradient' }),
    ])
    expect(gradientViolations(`import LinearGradient from 'expo-linear-gradient'`, 'app/Fixture.tsx')).toHaveLength(1)
    expect(gradientViolations(`const style = { backgroundColor: colors.bgScreen }`, 'components/Fixture.tsx')).toEqual([])
    expect(gradientViolations(`const style = { backgroundImage: webBackgrounds.sidebar }`, 'constants/tokens.ts')).toEqual([])
})

it('keeps the real app and component tree free of gradient backdrops', () => {
    expect(designSystemViolations()).toEqual([])
})

it('keeps the boot shell screen surfaces flat', () => {
    expect(bootShellBackdropViolations(BOOT_SHELL_CSS)).toEqual([])
    expect(bootShellBackdropViolations(`#pancake-boot-shell{background-color:var(--pancake-bg-screen);background-image:linear-gradient(#fff,#000);}`)).toEqual([
        expect.objectContaining({ file: 'constants/boot-shell.ts', kind: 'gradient' }),
    ])
    expect(bootShellBackdropViolations(`.pbs-content{background-image:linear-gradient(#fff,#000);}`)).toHaveLength(1)
    expect(bootShellBackdropViolations(`.pbs-side{background-image:linear-gradient(#fff,#000);}`)).toEqual([])
})
