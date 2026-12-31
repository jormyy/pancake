import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const metricKind = name => name === 'fontSize' ? 'font' : name === 'lineHeight' ? 'lineHeight'
    : name === 'letterSpacing' ? 'tracking' : /^border.*Radius$/.test(name) ? 'radius'
        : /^(?:(?:padding|margin)(?:Top|Bottom|Left|Right|Start|End|Horizontal|Vertical)?|gap|rowGap|columnGap|top|bottom|left|right|inset)$/.test(name) ? 'spacing' : null
const cssMetric = /\b(padding(?:-[a-z]+)?|margin(?:-[a-z]+)?|gap|row-gap|column-gap|font(?:-size)?|line-height|letter-spacing|border(?:-[a-z]+)?-radius|top|bottom|left|right)\s*:\s*([^;{}'"\n]+)/g
const rawColor = /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|color)\s*\(/i
const colorProperty = /(?:color|fill|stroke|background)$/i
const semanticColor = /^(?:inherit|initial|unset|revert|none|currentColor|var\(|url\()/i
const rawScale = new Set(['fontSize', 'lineHeight'])
const bannedTokens = new Set(['palette', 'uiColors'])
const touchSize = new Set(['minHeight', 'minWidth', 'height', 'width'])
const TOUCH = 44
const gradientLiteral = /\b(?:linear|radial|conic)-gradient\s*\(/
const gradientImport = /(?:from|require\()\s*['"]expo-linear-gradient['"]/
const gradientComponent = /\bLinearGradient\b/

export function gradientViolations(source, file = 'app/fixture.tsx') {
    if (!/^(?:app|components)\//.test(file)) return []
    const violations = []
    source.split('\n').forEach((text, index) => {
        if (gradientLiteral.test(text) || gradientImport.test(text) || gradientComponent.test(text)) {
            violations.push({ file, line: index + 1, kind: 'gradient', property: 'backgroundImage', value: text.trim(), start: index, end: index })
        }
    })
    return violations
}

export function bootShellBackdropViolations(css) {
    const violations = []
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selectors = match[1].split(',').map(selector => selector.trim())
        const screen = selectors.some(selector => selector === '#pancake-boot-shell' || selector === '.pbs-content')
        if (!screen) continue
        const line = css.slice(0, match.index).split('\n').length
        if (gradientLiteral.test(match[2])) {
            violations.push({ file: 'constants/boot-shell.ts', line, kind: 'gradient', property: 'backgroundImage', value: match[0].trim(), start: match.index, end: match.index + match[0].length })
        } else if (selectors.includes('#pancake-boot-shell') && !/background(?:-color)?\s*:/.test(match[2])) {
            violations.push({ file: 'constants/boot-shell.ts', line, kind: 'backdrop', property: 'backgroundColor', value: 'missing flat background', start: match.index, end: match.index + match[0].length })
        }
    }
    return violations
}

export function scanDesignSystem(source, file = 'app/fixture.tsx') {
    if (!/^(?:app|components)\//.test(file)) return []
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const violations = new Map()
    const bindings = new Map()
    const register = (node, kind, property, value = node.getText(tree), start = node.getStart(tree), end = node.end) => {
        const { line } = tree.getLineAndCharacterOfPosition(start)
        violations.set(`${start}:${end}`, { file, line: line + 1, kind, property, value, start, end })
    }
    const collect = node => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) bindings.set(node.name.text, node.initializer)
        ts.forEachChild(node, collect)
    }
    collect(tree)
    const numbers = (node, kind, property, seen = new Set()) => {
        if (ts.isObjectLiteralExpression(node)) return
        if (ts.isConditionalExpression(node)) {
            numbers(node.whenTrue, kind, property, seen)
            numbers(node.whenFalse, kind, property, seen)
            return
        }
        if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return
        if (ts.isBinaryExpression(node) && ['<', '>', '<=', '>=', '===', '!==', '==', '!='].includes(node.operatorToken.getText(tree))) return
        if (ts.isNumericLiteral(node) || ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) {
            if (ts.isBinaryExpression(node.parent) && [ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken].includes(node.parent.operatorToken.kind)) {
                const other = node.parent.left === node ? node.parent.right : node.parent.left
                if (!ts.isNumericLiteral(other) && !(ts.isPrefixUnaryExpression(other) && ts.isNumericLiteral(other.operand))) return
            }
            register(node, kind, property)
            return
        }
        if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return
        if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /(?:\d(?:px|rem|em|%)|^-?\d+(?:\.\d+)?$)/.test(node.text)) { register(node, kind, property); return }
        if (ts.isIdentifier(node) && bindings.has(node.text) && !seen.has(node.text)) {
            numbers(bindings.get(node.text), kind, property, new Set([...seen, node.text]))
            return
        }
        ts.forEachChild(node, child => numbers(child, kind, property, seen))
    }
    const visit = node => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === '@/constants/tokens' && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
            for (const item of node.importClause.namedBindings.elements) {
                const imported = (item.propertyName ?? item.name).text
                if (rawScale.has(imported)) register(item, 'type', imported, imported)
                if (bannedTokens.has(imported)) register(item, 'color', imported, imported)
            }
        }
        if (ts.isPropertyAssignment(node) || ts.isJsxAttribute(node)) {
            const name = ts.isComputedPropertyName(node.name) ? node.name.expression : node.name
            const property = ts.isStringLiteralLike(name) ? name.text : name.getText(tree)
            const kind = metricKind(property)
            if (kind && node.initializer) numbers(node.initializer, kind, property)
            if (touchSize.has(property) && node.initializer) {
                const touch = child => {
                    if (ts.isConditionalExpression(child)) { touch(child.whenTrue); touch(child.whenFalse); return }
                    if (ts.isNumericLiteral(child) && Number(child.text) === TOUCH) register(child, 'touch', property)
                }
                touch(node.initializer)
            }
            if (colorProperty.test(property) && node.initializer) {
                const checkColor = (child, seen = new Set()) => {
                    if (ts.isPropertyAccessExpression(child) || ts.isElementAccessExpression(child)) {
                        const object = ts.isIdentifier(child.expression) ? bindings.get(child.expression.text) : null
                        if (object && ts.isObjectLiteralExpression(object)) {
                            for (const item of object.properties) if (ts.isPropertyAssignment(item)) checkColor(item.initializer, seen)
                        }
                        return
                    }
                    if (ts.isConditionalExpression(child)) { checkColor(child.whenTrue, seen); checkColor(child.whenFalse, seen); return }
                    if (ts.isStringLiteralLike(child) && !semanticColor.test(child.text)) register(child, 'color', property)
                    if (ts.isIdentifier(child) && bindings.has(child.text) && !seen.has(child.text)) {
                        checkColor(bindings.get(child.text), new Set([...seen, child.text]))
                        return
                    }
                    ts.forEachChild(child, nested => checkColor(nested, seen))
                }
                checkColor(node.initializer)
            }
        }
        if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && rawColor.test(node.text)) register(node, 'color', 'color')
        if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
            const css = node.getText(tree).replace(/\$\{[^}]*\}/g, value => ' '.repeat(value.length))
            for (const match of css.matchAll(cssMetric)) {
                const property = match[1]
                for (const literal of match[2].matchAll(/(?<![\w.-])-?\d+(?:\.\d+)?(?:px|rem|em)?\b/g)) {
                    const start = node.getStart(tree) + match.index + match[0].indexOf(match[2]) + literal.index
                    register(node, 'css', property, literal[0], start, start + literal[0].length)
                }
            }
        }
        ts.forEachChild(node, visit)
    }
    visit(tree)
    return [...violations.values()].sort((a, b) => a.start - b.start)
}

const cssTouch = /^(?:min-|max-)?(?:height|width|block-size|inline-size)$/
const cssPaint = /^(?:[a-z-]*color|fill|stroke|background)$/
const inheritedPaint = /^(?:inherit|initial|unset|revert|none|currentcolor|transparent)$/i

function controlViolations(css, file, lineOf) {
    const violations = []
    for (const block of css.matchAll(/\{([^{}]*)\}/g)) {
        const declarations = [...block[1].matchAll(/([\w-]+)\s*:\s*([^;{}]+)/g)]
        const values = new Map(declarations.map(([, property, value]) => [property, value.trim()]))
        const button = /\bbutton\b/.test(values.get('composes') ?? '')
        const fixedTarget = ['width', 'height', 'inline-size', 'block-size'].some(key => values.get(key) === 'var(--pancake-touch)')
        const paddedField = (fixedTarget || values.get('min-height') === 'var(--pancake-touch)')
            && !values.has('composes') && values.get('box-sizing') !== 'border-box'
            && [...values.keys()].some(name => /^padding(?:-(?:left|right|inline))?$/.test(name)) && values.has('border')
        for (const declaration of declarations) {
            const property = declaration[1]
            const value = declaration[2].trim()
            const report = kind => violations.push({ file, line: lineOf(block.index + 1 + declaration.index), kind, property, value })
            if (button && cssTouch.test(property) && /^\d+(?:\.\d+)?px$/.test(value) && Number.parseFloat(value) < TOUCH) report('target')
            // A 44px box still steals taps if negative margins reserve only the icon's width in the row.
            if (button && fixedTarget && /^margin(?:-|$)/.test(property) && /(?:^|[\s(])-\s*(?:\d|var\()/.test(value)) report('overlap')
            if (paddedField && property === 'width' && value === '100%') report('overlap')
        }
    }
    return violations
}

/** CSS Modules follow the same rules as style objects: scale values and colors come from --pancake-* tokens. */
export function scanCssModule(source, file = 'components/fixture.module.css') {
    if (!/^(?:app|components|lib)\//.test(file)) return []
    const lineOf = index => source.slice(0, index).split('\n').length
    const css = source.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '))
    const violations = controlViolations(css, file, lineOf)
    for (const declaration of css.matchAll(/([a-z-]+)\s*:\s*([^;{}]+)/g)) {
        const [, property, raw] = declaration
        const value = raw.replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/g, match => ' '.repeat(match.length))
        const at = declaration.index + declaration[0].indexOf(raw)
        const paint = raw.trim().replace(/\s*!important$/i, '')
        const namedColor = cssPaint.test(property) && /^[a-z]+$/i.test(paint) && !inheritedPaint.test(paint)
        if (namedColor || rawColor.test(raw)) violations.push({ file, line: lineOf(at), kind: 'color', property, value: raw.trim() })
        if (gradientLiteral.test(value)) violations.push({ file, line: lineOf(at), kind: 'gradient', property, value: raw.trim() })
        const metric = new RegExp(cssMetric.source).test(`${property}: x`) || property === 'font-size'
        for (const literal of value.matchAll(/(?<![\w.-])-?\d*\.?\d+(px|rem|em)\b/g)) {
            if (Number.parseFloat(literal[0]) === 0) continue
            if (metric) violations.push({ file, line: lineOf(at + literal.index), kind: 'css', property, value: literal[0] })
            else if (cssTouch.test(property) && Number.parseFloat(literal[0]) === TOUCH) violations.push({ file, line: lineOf(at + literal.index), kind: 'touch', property, value: literal[0] })
        }
    }
    return violations
}

const definesClass = (source, name) => new RegExp(`\\.${name}(?![\\w-])`).test(source.replace(/\/\*[\s\S]*?\*\//g, ''))

/**
 * A `composes:` target that does not exist builds to the class name "undefined" without an error, so every composed
 * class must be defined in its own file or in the file it names.
 */
export function composesViolations(source, file, readModule) {
    const violations = []
    const lineOf = index => source.slice(0, index).split('\n').length
    for (const match of source.matchAll(/composes:\s*([\w\s-]+?)(?:\s+from\s+['"]([^'"]+)['"])?\s*;/g)) {
        const [, names, from] = match
        const target = from ? readModule(path.posix.join(path.posix.dirname(file), from)) : source
        for (const name of names.trim().split(/\s+/)) {
            if (target == null || !definesClass(target, name)) {
                violations.push({ file, line: lineOf(match.index), kind: 'composes', property: 'composes', value: from ? `${name} from ${from}` : name })
            }
        }
    }
    return violations
}

const listSources = (root, folders) => folders.flatMap(folder => readdirSync(path.join(root, folder), { recursive: true })
    .map(file => `${folder}/${String(file).split(path.sep).join('/')}`)).filter(file => /\.tsx?$|\.module\.css$/.test(file)).sort()

const EXCEPTIONS = [
    { file: 'components/ui/Badge.tsx', property: 'fontSize', value: '9', reason: 'Compact eligibility tags (DTD, O, OUT, IR) sit one step below the 10px game line in Matchup and Roster rows; tests/components/player-eligibility-tags.test.ts pins it.' },
]

export function designSystemViolations(root = process.cwd(), exceptions = EXCEPTIONS) {
    const allowed = new Map(exceptions.map(item => [`${item.file}|${item.property}|${item.value}`, item]))
    const used = new Set()
    const violations = listSources(root, ['app', 'components', 'lib'])
        .filter(file => !file.startsWith('lib/') || file.endsWith('.module.css'))
        .flatMap(file => {
            const source = readFileSync(path.join(root, file), 'utf8')
            if (file.endsWith('.module.css')) {
                const readModule = target => { try { return readFileSync(path.join(root, target), 'utf8') } catch { return null } }
                return [...scanCssModule(source, file), ...composesViolations(source, file, readModule)]
            }
            return [...scanDesignSystem(source, file), ...gradientViolations(source, file)]
        })
        .filter(item => {
            const key = `${item.file}|${item.property}|${item.value}`
            if (!allowed.has(key)) return true
            used.add(key)
            return false
        })
    for (const [key, item] of allowed) if (!used.has(key)) violations.push({ file: item.file, line: 0, kind: 'exception', property: item.property, value: `${item.value} is a stale exception` })
    return violations
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const violations = designSystemViolations()
    for (const { file, line, kind, property, value } of violations) {
        const message = kind === 'composes' ? `composes ${value}, which is not defined`
            : kind === 'gradient' ? `${value} is a gradient; the screen backdrop must be flat`
            : kind === 'type' ? `${value} is a raw type scale; use typeScale or textStyles`
            : kind === 'target' ? `${property}: ${value} is smaller than --pancake-touch`
            : kind === 'overlap' ? `${property}: ${value} can overlap adjacent controls; ${property === 'width' ? 'use box-sizing: border-box' : 'reserve the full touch target'}`
            : `${property}: ${value} requires a shared token`
        console.error(`${file}:${line} ${message}`)
    }
    if (violations.length) process.exitCode = 1
    else console.log('Design system conformance passes for app/**, components/** and lib CSS Modules')
}
