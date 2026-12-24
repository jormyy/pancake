// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Input } from '@/components/ui/Input'

vi.mock('react-native', () => ({ Text: 'span', Platform: { OS: 'web' } }))
afterEach(cleanup)

it('maps React Native text props to the same input attributes react-native-web wrote', () => {
    render(<>
        <Input label="Email" value="" onChangeText={() => {}} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" returnKeyType="next" />
        <Input label="Password" value="" onChangeText={() => {}} secureTextEntry />
        <Input label="Bid" value="" onChangeText={() => {}} keyboardType="number-pad" editable={false} maxLength={4} />
    </>)
    const email = screen.getByLabelText('Email')
    expect([email.getAttribute('type'), email.getAttribute('autocapitalize'), email.getAttribute('autocorrect'), email.getAttribute('spellcheck'), email.getAttribute('autocomplete'), email.getAttribute('enterkeyhint')])
        .toEqual(['email', 'none', 'off', 'false', 'email', 'next'])
    const password = screen.getByLabelText('Password')
    expect([password.getAttribute('type'), password.getAttribute('autocapitalize'), password.getAttribute('autocorrect')]).toEqual(['password', 'sentences', 'on'])
    const bid = screen.getByLabelText('Bid') as HTMLInputElement
    expect([bid.getAttribute('type'), bid.getAttribute('inputmode'), bid.readOnly, bid.maxLength]).toEqual(['text', 'numeric', true, 4])
})

it('reports text changes and submits on Enter without the form submitting', () => {
    const onChangeText = vi.fn()
    const onSubmitEditing = vi.fn()
    render(<Input label="Invite code" value="" onChangeText={onChangeText} onSubmitEditing={onSubmitEditing} />)
    const input = screen.getByLabelText('Invite code')
    fireEvent.change(input, { target: { value: 'ABCD' } })
    expect(onChangeText).toHaveBeenCalledWith('ABCD')
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    input.dispatchEvent(enter)
    expect(onSubmitEditing).toHaveBeenCalledOnce()
    expect(enter.defaultPrevented).toBe(true)
})

it('marks the field focused and announces errors, with the label wired to the native id', () => {
    render(<Input label="New password" nativeID="new-password" value="" onChangeText={() => {}} error="Use at least 8 characters." />)
    const input = screen.getByLabelText('New password')
    expect(input.id).toBe('new-password')
    expect(screen.getByText('New password').id).toBe('new-password-label')
    expect(screen.getByText('Use at least 8 characters.').getAttribute('aria-live')).toBe('polite')
    const field = input.parentElement!
    expect(field.className.split(' ')).toContain('error')
    fireEvent.focus(input)
    expect(field.className.split(' ')).toContain('focused')
    fireEvent.blur(input)
    expect(field.className.split(' ')).not.toContain('focused')
})
