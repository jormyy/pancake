import { ComponentProps, forwardRef, useState } from 'react'
import { Platform, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native'
import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import { colors, controlSize, fontFamily, fontWeight, radii, spacing, tracking, typeScale } from '@/constants/tokens'

type IconName = ComponentProps<typeof MaterialIcons>['name']

type Props = ComponentProps<typeof TextInput> & {
    label?: string
    error?: string | null
    hint?: string
    leftIcon?: IconName
    containerStyle?: StyleProp<ViewStyle>
}

export const Input = forwardRef<TextInput, Props>(function Input(
    { label, error, hint, leftIcon, containerStyle, style, onFocus, onBlur, ...rest },
    ref,
) {
    const [focused, setFocused] = useState(false)
    return (
        <View style={[styles.container, containerStyle]}>
            {label ? (
                <Text style={styles.label} nativeID={rest.nativeID ? `${rest.nativeID}-label` : undefined}>
                    {label}
                </Text>
            ) : null}
            <View style={[styles.field, focused ? styles.fieldFocused : null, error ? styles.fieldError : null]}>
                {leftIcon ? (
                    <MaterialIcons name={leftIcon} size={18} color={focused ? colors.primary : colors.textMuted} style={styles.leftIcon} />
                ) : null}
                <TextInput
                    ref={ref}
                    placeholderTextColor={colors.inputPlaceholder}
                    accessibilityLabel={rest.accessibilityLabel ?? label}
                    style={[styles.input, leftIcon ? styles.inputWithIcon : null, style]}
                    onFocus={(event) => {
                        setFocused(true)
                        onFocus?.(event)
                    }}
                    onBlur={(event) => {
                        setFocused(false)
                        onBlur?.(event)
                    }}
                    {...rest}
                />
            </View>
            {error ? (
                <Text style={styles.error} accessibilityLiveRegion="polite">
                    {error}
                </Text>
            ) : hint ? (
                <Text style={styles.hint}>{hint}</Text>
            ) : null}
        </View>
    )
})

const styles = StyleSheet.create({
    container: { gap: spacing.sm },
    label: {
        ...typeScale.caption,
        fontWeight: fontWeight.bold,
        letterSpacing: tracking.table,
        textTransform: 'uppercase',
        color: colors.textMuted,
    },
    field: {
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: controlSize.field.md,
        borderWidth: 1,
        borderColor: colors.borderLight,
        borderRadius: radii.lg,
        borderCurve: 'continuous',
        backgroundColor: colors.bgCard,
        paddingHorizontal: spacing.lg,
    },
    fieldFocused: {
        borderColor: colors.primary,
        ...(Platform.OS === 'web' ? { boxShadow: `0 0 0 2px ${colors.primaryLight}` } as ViewStyle : {}),
    },
    fieldError: { borderColor: colors.danger },
    leftIcon: { marginRight: spacing.md },
    input: {
        flex: 1,
        minHeight: controlSize.field.md,
        fontSize: controlSize.field.fontSize,
        fontFamily: fontFamily.control,
        color: colors.textPrimary,
        paddingVertical: spacing.lg,
        ...(Platform.OS === 'web' ? { outlineWidth: 0 } : {}),
    },
    inputWithIcon: { paddingLeft: spacing.none },
    error: {
        ...typeScale.small,
        color: colors.danger,
        fontWeight: fontWeight.medium,
    },
    hint: {
        ...typeScale.small,
        color: colors.textMuted,
    },
})
