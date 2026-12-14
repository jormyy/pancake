import { readdirSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import ts from 'typescript'
import { maskSqlNonCode } from '../../scripts/check-db-function-sources.mjs'

const clientDirectories = ['app', 'components', 'constants', 'contexts', 'hooks', 'lib']

function sourceFiles(root: string): string[] {
    return execFileSync('git', ['ls-files', '-z', '--', ...clientDirectories], { cwd: root, encoding: 'utf8' })
        .split('\0').filter(file => /\.tsx?$/.test(file)).map(file => path.join(root, file))
}

type Binding = { expression: ts.Expression; bindings: Map<ts.Symbol, Binding> }

export function clientRealtimeTables(root = process.cwd(), files = sourceFiles(root)) {
    const program = ts.createProgram(files, {
        target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
        jsx: ts.JsxEmit.ReactJSX, baseUrl: root, paths: { '@/*': ['./*'] }, skipLibCheck: true, types: [],
    })
    const checker = program.getTypeChecker()
    const tables = new Set<string>()
    const stack = new Set<ts.Node>()
    const resolve = (node: ts.Identifier) => {
        const symbol = checker.getSymbolAtLocation(node)
        return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
    }
    function fail(node: ts.Node): never {
        throw new Error(`Cannot resolve realtime watch in ${path.relative(root, node.getSourceFile().fileName)}: ${node.getText()}`)
    }
    const returns = (body: ts.ConciseBody) => {
        const expressions: ts.Expression[] = []
        const visit = (node: ts.Node) => {
            if (ts.isReturnStatement(node) && node.expression) expressions.push(node.expression)
            else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit)
        }
        if (ts.isBlock(body)) visit(body)
        else expressions.push(body)
        return expressions
    }
    const collect = (expression: ts.Expression, bindings: Map<ts.Symbol, Binding>, tableName = false): void => {
        if (stack.has(expression)) fail(expression)
        stack.add(expression)
        try {
            if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) {
                collect(expression.expression, bindings, tableName)
            } else if (tableName && ts.isStringLiteralLike(expression)) {
                tables.add(expression.text)
            } else if (ts.isIdentifier(expression)) {
                const symbol = resolve(expression)
                const binding = symbol && bindings.get(symbol)
                const declaration = symbol?.valueDeclaration
                if (binding) collect(binding.expression, binding.bindings, tableName)
                else if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) collect(declaration.initializer, bindings, tableName)
                else fail(expression)
            } else if (!tableName && ts.isArrayLiteralExpression(expression)) {
                for (const entry of expression.elements) collect(ts.isSpreadElement(entry) ? entry.expression : entry, bindings)
            } else if (!tableName && ts.isObjectLiteralExpression(expression)) {
                const table = expression.properties.find(property => !ts.isSpreadAssignment(property) && property.name?.getText().replaceAll(/["']/g, '') === 'table')
                if (table && ts.isPropertyAssignment(table)) collect(table.initializer, bindings, true)
                else if (table && ts.isShorthandPropertyAssignment(table)) collect(table.name, bindings, true)
                else for (const property of expression.properties) if (ts.isSpreadAssignment(property)) collect(property.expression, bindings)
            } else if (!tableName && ts.isCallExpression(expression)) {
                if (ts.isPropertyAccessExpression(expression.expression) && ['map', 'flatMap'].includes(expression.expression.name.text)) {
                    const callback = expression.arguments[0]
                    if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) fail(expression)
                    const next = new Map(bindings)
                    const parameter = callback.parameters[0]
                    const symbol = parameter && checker.getSymbolAtLocation(parameter.name)
                    if (symbol) next.set(symbol, { expression: expression.expression.expression, bindings })
                    for (const returned of returns(callback.body)) collect(returned, next)
                    return
                }
                const declaration = checker.getResolvedSignature(expression)?.declaration
                if (!declaration || !(ts.isFunctionDeclaration(declaration) || ts.isFunctionExpression(declaration) || ts.isArrowFunction(declaration)) || !declaration.body) fail(expression)
                const next = new Map(bindings)
                for (const [index, parameter] of declaration.parameters.entries()) {
                    const symbol = checker.getSymbolAtLocation(parameter.name)
                    const argument = expression.arguments[index] ?? parameter.initializer
                    if (symbol && argument) next.set(symbol, { expression: argument, bindings })
                }
                for (const returned of returns(declaration.body as ts.ConciseBody)) collect(returned, next)
            } else fail(expression)
        } finally {
            stack.delete(expression)
        }
    }
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
            if (node.getSourceFile().fileName !== path.join(root, 'lib/realtime.ts')
                && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'on'
                && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[0].text === 'postgres_changes') {
                if (!node.arguments[1]) fail(node)
                collect(node.arguments[1], new Map())
            }
        }
        ts.forEachChild(node, visit)
    }
    const isSubscribe = (declaration?: ts.Node) => !!declaration && ts.isFunctionDeclaration(declaration)
        && declaration.name?.text === 'subscribeToTableChanges' && declaration.getSourceFile().fileName === path.join(root, 'lib/realtime.ts')
    const givesName = (node: ts.Node) => ts.isFunctionDeclaration(node) || ts.isImportSpecifier(node) || ts.isExportSpecifier(node) || ts.isBindingElement(node)
        || ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node) ? node.name : undefined
    // Resolving a call type-checks everything it touches, which takes seconds over every call in the client. Only calls
    // under a name given to subscribeToTableChanges are resolved, so any other use of it has to fail or it could hide a watch.
    const names = new Set(['subscribeToTableChanges'])
    const follow = (use: ts.Identifier | ts.StringLiteralLike) => {
        const value = ts.isPropertyAccessExpression(use.parent) && use.parent.name === use
            || ts.isElementAccessExpression(use.parent) && use.parent.argumentExpression === use ? use.parent : use
        const owner = value.parent
        const given = givesName(owner)
        if (ts.isCallExpression(owner) && owner.expression === value) {
            if (!isSubscribe(checker.getResolvedSignature(owner)?.declaration)) return
            const options = owner.arguments[1]
            if (!options || !ts.isObjectLiteralExpression(options)) fail(owner)
            const watches = options.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText() === 'watches')
            if (!watches || !ts.isPropertyAssignment(watches)) fail(options)
            collect(watches.initializer, new Map())
        } else if (ts.isStringLiteralLike(use)) {
            if (use.text === 'subscribeToTableChanges') fail(owner)
        } else if (given && ts.isIdentifier(given) && given.text !== 'default') {
            names.add(given.text)
        } else if (checker.getNonNullableType(checker.getTypeAtLocation(value)).getCallSignatures().some(signature => isSubscribe(signature.declaration))) {
            fail(owner)
        }
    }
    const sources = files.flatMap(file => program.getSourceFile(file) ?? [])
    for (const source of sources) visit(source)
    for (const name of names) {
        const find = (node: ts.Node) => {
            if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === name) follow(node)
            ts.forEachChild(node, find)
        }
        for (const source of sources) if (source.text.includes(name)) find(source)
    }
    if (!tables.size) throw new Error('No client realtime subscriptions found')
    return [...tables].sort()
}

export function publicationTables(migrations: string[]) {
    let tables: Set<string> | undefined
    for (const migration of migrations) {
        const source = maskSqlNonCode(migration)
        const statements = [...source.matchAll(/ALTER\s+PUBLICATION\s+supabase_realtime\s+(SET|ADD|DROP)\s+TABLE\s+([^;]+);/gi)]
        if (tables && [...migration.matchAll(/(?:ALTER|CREATE|DROP)\s+PUBLICATION\s+supabase_realtime\b/gi)].length > statements.length) {
            throw new Error('Cannot resolve a later realtime publication change')
        }
        for (const [, operation, list] of statements) {
            if (operation.toUpperCase() === 'SET') tables = new Set()
            if (!tables) continue
            for (const entry of list.split(',')) {
                const match = /^\s*(?:public\.)?([a-z_]+)\s*$/i.exec(entry)
                if (!match) throw new Error(`Unsupported realtime publication table: ${entry}`)
                if (operation.toUpperCase() === 'DROP') tables.delete(match[1])
                else tables.add(match[1])
            }
        }
    }
    if (!tables) throw new Error('No explicit realtime publication set found')
    return [...tables].sort()
}

export function repositoryPublicationTables() {
    return publicationTables(readdirSync('supabase/migrations').filter(file => /^\d+_.+\.sql$/.test(file)).sort()
        .map(file => readFileSync(path.join('supabase/migrations', file), 'utf8')))
}

export function publicationDifference(watched: string[], published: string[]) {
    return { missing: watched.filter(table => !published.includes(table)), unwatched: published.filter(table => !watched.includes(table)) }
}
