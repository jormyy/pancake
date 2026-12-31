const ts = require('typescript')
const path = require('node:path')

module.exports = {
    meta: {
        type: 'problem', schema: [],
        messages: { missing: 'The mock target {{name}} no longer resolves. Remove the stale mock or exercise the current dependency.' },
    },
    create(context) {
        return {
            'CallExpression[callee.object.name="vi"][callee.property.name=/^(mock|doMock)$/]'(node) {
                // Vitest can register a factory without importing the target. Ordinary import lint never sees it.
                const name = node.arguments[0]?.value
                if (typeof name !== 'string' || !/^(?:@|\.{1,2})\//.test(name)) return
                const target = name.startsWith('@/') ? path.resolve(context.cwd, name.slice(2)) : name
                const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true, resolveJsonModule: true, jsx: ts.JsxEmit.ReactJSX }
                if (!ts.resolveModuleName(target, context.filename, options, ts.sys).resolvedModule) {
                    context.report({ node, messageId: 'missing', data: { name } })
                }
            },
        }
    },
}
