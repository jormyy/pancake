const path = require('node:path')
const { readdirSync } = require('node:fs')
const { getDefaultConfig } = require('expo/metro-config')
const { scopeWebModuleIds } = require('./scripts/scope-web-module-ids.js')

const config = getDefaultConfig(__dirname)
const appRoot = path.join(__dirname, 'app')
const routeInlineBlockList = Object.fromEntries(readdirSync(appRoot, { recursive: true })
  .filter(file => /\.[jt]sx?$/.test(file)).sort().map(file => [path.join(appRoot, file), true]))
const getTransformOptions = config.transformer.getTransformOptions
config.transformer.getTransformOptions = async (entryPoints, options, getDependencies) => {
  const original = await getTransformOptions(entryPoints, options, getDependencies)
  if (options.dev !== false || options.platform !== 'web') return original
  return { ...original, transform: { ...original.transform, inlineRequires: { blockList: routeInlineBlockList } } }
}
config.resolver.assetExts = [...config.resolver.assetExts, 'woff2']
config.transformer.babelTransformerPath = require.resolve('./scripts/stable-css-transformer.js')
if (process.env.NODE_ENV === 'production') {
  config.serializer.createModuleIdFactory = scopeWebModuleIds(config.serializer.createModuleIdFactory)
}
if (process.env.PANCAKE_BYTES_MODULES) {
  const { recordModuleIds, recordModules } = require('./scripts/bytes-module-ids.js')
  config.serializer.createModuleIdFactory = recordModuleIds(config.serializer.createModuleIdFactory)
  config.serializer.processModuleFilter = recordModules(config.serializer.processModuleFilter)
}

const iconPackage = path.dirname(require.resolve('@expo/vector-icons/package.json'))
const iconRoot = path.join(iconPackage, 'build/vendor/react-native-vector-icons')
const outfitRoot = path.dirname(require.resolve('@expo-google-fonts/outfit/package.json'))
const outfitFiles = new Map(['500Medium', '600SemiBold', '700Bold'].map(weight => [
  path.join(outfitRoot, weight, `Outfit_${weight}.ttf`),
  path.join(__dirname, `assets/fonts/Outfit_${weight}.woff2`),
]))
let iconSubsetValidated = false
function validateIconSubset() {
  if (iconSubsetValidated) return
  const { collectMaterialIconNames } = require('./assets/fonts/collect-icons.js')
  const shippedGlyphs = require('./assets/fonts/MaterialIcons.glyphs.json')
  for (const [name, point] of Object.entries(collectMaterialIconNames(__dirname))) {
    if (shippedGlyphs[name] !== point) {
      throw new Error(`MaterialIcons subset is missing ${name}. Regenerate assets/fonts using assets/fonts/README.md.`)
    }
  }
  iconSubsetValidated = true
}

const previousResolver = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && moduleName === 'react-native-url-polyfill/auto') return { type: 'empty' }
  if (platform === 'web' && moduleName === 'tslib') moduleName = 'tslib/tslib.es6.mjs'
  const resolved = (previousResolver ?? context.resolveRequest)(context, moduleName, platform)
  if (platform !== 'web' || resolved.type !== 'sourceFile' && resolved.type !== 'assetFiles') return resolved
  const source = resolved.filePath ?? resolved.filePaths?.[0]
  if (outfitFiles.has(source)) return { type: 'assetFiles', filePaths: [outfitFiles.get(source)] }
  if (source && source.startsWith(outfitRoot) && source.endsWith('.ttf')) return { type: 'empty' }
  if (source === path.join(iconRoot, 'Fonts/MaterialIcons.ttf')) {
    validateIconSubset()
    return { type: 'assetFiles', filePaths: [path.join(__dirname, 'assets/fonts/MaterialIcons.woff2')] }
  }
  if (source === path.join(iconRoot, 'glyphmaps/MaterialIcons.json')) {
    validateIconSubset()
    return { type: 'sourceFile', filePath: path.join(__dirname, 'assets/fonts/MaterialIcons.glyphs.json') }
  }
  return resolved
}

module.exports = config
