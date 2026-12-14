import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { changedFunctions, configuredFunctions } from './changed-functions.mjs'
import { checkSource } from './preflight.mjs'
import { checkedFetch, databaseTarget, digest, fullSha, marker, nonempty, readJson, requireValue, saveJson, sha256, sql, unstampedEdgeIdentity, verifyFiles } from './runtime.mjs'

const migrationQuery = 'select version from supabase_migrations.schema_migrations order by version'
const invocationQuery = `select count(*)::int as errors from public.edge_invocations
where queued_at >= now() - interval '15 minutes'
and (status_code not between 200 and 299 or error_message is not null or worker_status = 'failed'
or (status_code is null and reconciled_at is not null))`

const frontendMarker = ctx => new URL('/release-provenance.json', ctx.config.frontendUrl)
const edgeMarker = ctx => new URL(`${ctx.config.edgeUrl.replace(/\/$/, '')}/health`)
const edgeDeployEndpoint = (ctx, suffix) => new URL(`${ctx.config.edgeDeployUrl.replace(/\/$/, '')}${suffix}`)
const localTarget = ctx => Boolean(ctx.dryRun && ctx.config.edgeDeployUrl)
const localFile = (ctx, name) => path.join(ctx.directory, name)
const resultOf = (ctx, name) => ctx.state.completed[name]

async function git(ctx, args) { return (await ctx.run('git', args, ctx.root)).stdout.trim() }

async function edgePlan(ctx) {
  const changed = (await git(ctx, ['diff', '--name-only', 'origin/main...HEAD', '--', 'supabase/functions'])).split('\n').filter(Boolean)
  const files = (await git(ctx, ['ls-files', 'supabase/functions', 'core/src'])).split('\n').filter(file => /\.(?:[cm]?[jt]s|tsx)$/.test(file) && !/\.test\./.test(file))
  const sources = Object.fromEntries(await Promise.all(files.map(async file => [file, await readFile(path.join(ctx.root, file), 'utf8')])))
  const config = await readFile(path.join(ctx.root, 'supabase/config.toml'), 'utf8')
  const functions = changedFunctions(changed, sources, configuredFunctions(config))
  return [...new Set([...functions, 'api'])].sort()
}

async function archive(ctx, sha, target) {
  await rm(target, { recursive: true, force: true })
  await mkdir(target, { recursive: true, mode: 0o700 })
  const tar = `${target}.tar`
  await ctx.run('git', ['archive', '--format=tar', `--output=${tar}`, sha], ctx.root)
  await ctx.run('tar', ['-xf', tar, '-C', target], ctx.root)
  await rm(tar)
}

async function stamp(ctx, root, sha) {
  const { stampEdgeReleaseProvenance } = await import(pathToFileURL(path.join(ctx.root, 'scripts/stamp-edge-release-provenance.mjs')).href)
  return stampEdgeReleaseProvenance({
    commitSha: sha, artifactRoot: root, functionsRoot: path.join(root, 'supabase/functions'),
    metadataPath: path.join(root, 'supabase/functions/_shared/releaseMetadata.ts'),
    deploymentInputPaths: [path.join(root, 'supabase/config.toml'), path.join(root, 'deno.lock')],
  })
}

async function hashTree(root, prefix = '') {
  const files = {}
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    const relative = path.posix.join(prefix, entry.name)
    if (entry.isDirectory()) Object.assign(files, await hashTree(root, relative))
    else {
      requireValue(entry.isFile(), `Artifact contains a non-file: ${relative}`)
      files[relative] = sha256(await readFile(path.join(root, relative)))
    }
  }
  return files
}

const gitBlob = bytes => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')

const canonical = value => value === null || typeof value !== 'object'
  ? JSON.stringify(value)
  : Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`

async function walkTree(root, prefix) {
  const files = []
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    const relative = `${prefix}/${entry.name}`
    if (entry.isDirectory()) files.push(...await walkTree(root, relative))
    else {
      requireValue(entry.isFile(), `Edge download contains a non-file: ${relative}`)
      files.push(relative)
    }
  }
  return files
}

async function functionList(ctx) {
  if (localTarget(ctx)) {
    const response = await checkedFetch(ctx, edgeDeployEndpoint(ctx, '/functions'))
    requireValue(response.ok, `Local function list returned HTTP ${response.status}`)
    const value = await response.json()
    requireValue(Array.isArray(value), 'Unexpected function list output')
    return value
  }
  const { stdout } = await ctx.run('supabase', ['functions', 'list', '--project-ref', ctx.config.projectRef, '-o', 'json'], ctx.root)
  const value = JSON.parse(stdout)
  requireValue(Array.isArray(value), 'Unexpected function list output')
  return value
}

async function downloadUnstampedFunction(ctx, slug, target) {
  if (localTarget(ctx)) {
    const response = await checkedFetch(ctx, edgeDeployEndpoint(ctx, `/functions/${encodeURIComponent(slug)}/download`))
    requireValue(response.ok, `Local function download returned HTTP ${response.status}`)
    const value = await response.json()
    const files = value?.files
    requireValue(files && typeof files === 'object' && !Array.isArray(files), 'Local function download is invalid')
    for (const [relative, base64] of Object.entries(files)) {
      requireValue(!path.isAbsolute(relative) && relative.startsWith('supabase/functions/') && !relative.split('/').includes('..'), 'Local function download path is invalid')
      requireValue(typeof base64 === 'string', 'Local function download content is invalid')
      const file = path.join(target, relative)
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(file, Buffer.from(base64, 'base64'))
    }
    return
  }
  await ctx.run('supabase', ['functions', 'download', slug, '--project-ref', ctx.config.projectRef, '--workdir', target], target)
}

async function downloadedFiles(downloadRoot, slug) {
  let files
  try { files = await walkTree(downloadRoot, 'supabase/functions') }
  catch (error) { if (error.code === 'ENOENT') throw new Error(`Previous Edge download is missing supabase/functions: ${slug}`); throw error }
  requireValue(files.length > 0, `Previous Edge download contains no files: ${slug}`)
  requireValue(files.includes(`supabase/functions/${slug}/index.ts`), `Previous Edge download omits ${slug}/index.ts`)
  return Promise.all(files.map(async file => {
    const bytes = await readFile(path.join(downloadRoot, file))
    return { file, hash: sha256(bytes), blob: gitBlob(bytes) }
  }))
}

async function matchCommit(ctx, commits, downloaded) {
  for (const commit of commits) {
    const listing = await git(ctx, ['ls-tree', '-r', commit, '--', 'supabase/functions'])
    const entries = new Map()
    for (const line of listing.split('\n').filter(Boolean)) {
      const [meta, file] = line.split('\t')
      if (file) entries.set(file, meta.split(/\s+/)[2])
    }
    if (downloaded.every(item => entries.get(item.file) === item.blob)) return commit
  }
  return null
}

function deployedRecord(row, slug) {
  requireValue(row && row.slug === slug && row.status === 'ACTIVE', `Deployed function is not active: ${slug}`)
  requireValue(Number.isInteger(row.version) && row.version > 0, `Deployed function version is invalid: ${slug}`)
  requireValue(digest(row.ezbr_sha256), `Deployed function digest is invalid: ${slug}`)
  requireValue(row.verify_jwt === undefined || typeof row.verify_jwt === 'boolean', `Deployed function verify_jwt is invalid: ${slug}`)
  return row
}

function uniqueRow(list, slug) {
  const matches = list.filter(item => item?.slug === slug)
  requireValue(matches.length === 1, `Deployed function list is invalid: ${slug}`)
  return matches[0]
}

async function captureUnstamped(ctx, functions, observed) {
  const staging = localFile(ctx, 'previous-edge-downloads')
  const downloads = {}
  const listed = !ctx.dryRun || localTarget(ctx)
  let metadata
  if (!listed) {
    requireValue(typeof ctx.config.previousEdgeMetadata === 'string' && ctx.config.previousEdgeDownloads && typeof ctx.config.previousEdgeDownloads === 'object',
      'Unstamped Edge backup requires previousEdgeMetadata and previousEdgeDownloads in dry-run mode')
    metadata = await readJson(ctx.config.previousEdgeMetadata)
    for (const [slug, directory] of Object.entries(ctx.config.previousEdgeDownloads)) downloads[slug] = directory
  } else {
    metadata = await functionList(ctx)
    await rm(staging, { recursive: true, force: true })
    for (const name of functions) {
      if (!metadata.some(row => row?.slug === name)) continue
      uniqueRow(metadata, name)
      const target = path.join(staging, name)
      await rm(target, { recursive: true, force: true })
      await mkdir(target, { recursive: true, mode: 0o700 })
      await downloadUnstampedFunction(ctx, name, target)
      downloads[name] = target
    }
  }
  requireValue(Array.isArray(metadata), 'Function list metadata must be an array')
  const planned = functions.filter(name => metadata.some(row => row?.slug === name))
  requireValue(planned.includes('api'), 'Deployed function list is missing api')
  if (listed) {
    const after = await functionList(ctx)
    for (const slug of planned) {
      const before = deployedRecord(uniqueRow(metadata, slug), slug)
      const row = deployedRecord(uniqueRow(after, slug), slug)
      requireValue(row.version === before.version && row.ezbr_sha256 === before.ezbr_sha256 && (row.verify_jwt ?? null) === (before.verify_jwt ?? null), `Deployed function changed during capture: ${slug}`)
    }
  }
  await rm(localFile(ctx, 'previous-edge/functions'), { recursive: true, force: true })
  const revisions = (await git(ctx, ['rev-list', ctx.config.expectedMain, '--', 'supabase/functions'])).split('\n').filter(Boolean)
  const commits = [ctx.config.expectedMain, ...revisions.filter(sha => sha !== ctx.config.expectedMain)]
  const edge = { stamped: false, marker: observed, functions: {} }
  const files = {}
  for (const slug of planned) {
    const row = deployedRecord(uniqueRow(metadata, slug), slug)
    requireValue(typeof downloads[slug] === 'string' && downloads[slug].length > 0, `Missing previous Edge download: ${slug}`)
    const downloaded = await downloadedFiles(downloads[slug], slug)
    const matchedCommit = await matchCommit(ctx, commits, downloaded)
    requireValue(matchedCommit, `No commit matches the deployed Edge function: ${slug}`)
    const root = path.posix.join('previous-edge/functions', slug)
    const functionRoot = localFile(ctx, root)
    await archive(ctx, matchedCommit, functionRoot)
    for (const file of downloaded) {
      let bytes
      try { bytes = await readFile(path.join(functionRoot, file.file)) }
      catch (error) { if (error.code === 'ENOENT') throw new Error(`Previous Edge file is absent: ${file.file}`); throw error }
      requireValue(sha256(bytes) === file.hash, `Previous Edge file changed: ${file.file}`)
    }
    const previousConfig = await readFile(path.join(functionRoot, 'supabase/config.toml'), 'utf8')
    requireValue(configuredFunctions(previousConfig).includes(slug), `Previous Edge config omits ${slug}`)
    const tree = await hashTree(functionRoot)
    for (const [file, hash] of Object.entries(tree)) files[`${root}/${file}`] = hash
    const manifest = {}
    for (const item of [...downloaded].sort((a, b) => a.file.localeCompare(b.file))) manifest[item.file] = item.hash
    edge.functions[slug] = {
      slug, version: row.version, status: row.status, updatedAt: row.updated_at ?? null,
      ezbrSha256: row.ezbr_sha256, verifyJwt: row.verify_jwt ?? null, matchedCommit, root,
      fileCount: Object.keys(tree).length, downloadedFileCount: downloaded.length, downloadedFiles: manifest, fileHashes: tree,
    }
  }
  await saveJson(localFile(ctx, 'functions-list-metadata.json'), metadata)
  return { edge, previousFunctions: planned, files }
}

export async function backup(ctx) {
  const frontend = await marker(ctx, frontendMarker(ctx), 'Frontend')
  const observed = await marker(ctx, edgeMarker(ctx), 'Edge', undefined, undefined, { allowUnstamped: true })
  const functions = await edgePlan(ctx)
  const migrations = await sql(ctx, migrationQuery)
  await saveJson(localFile(ctx, 'migration-list.json'), migrations)
  for (const [name, extra] of [['schema.sql', []], ['data.sql', ['--data-only', '--use-copy', '--schema', 'public,private,analytics']]]) {
    const file = localFile(ctx, name)
    await ctx.run('supabase', ['db', 'dump', ...databaseTarget(ctx), ...extra, '--file', file], ctx.databaseRoot)
    await nonempty(file)
  }
  await saveJson(localFile(ctx, 'frontend-before.json'), frontend)
  const files = {}
  let edge
  let previousFunctions
  if (unstampedEdgeIdentity(observed)) {
    const captured = await captureUnstamped(ctx, functions, observed)
    edge = captured.edge
    previousFunctions = captured.previousFunctions
    Object.assign(files, captured.files)
  } else {
    edge = observed
    const previousRoot = localFile(ctx, 'previous-edge')
    await archive(ctx, edge.commitSha, previousRoot)
    const previous = await stamp(ctx, previousRoot, edge.commitSha)
    requireValue(previous.edgeArtifactDigest === edge.edgeArtifactDigest, 'Previous Edge source does not reproduce the deployed artifact')
    const previousConfig = await readFile(path.join(previousRoot, 'supabase/config.toml'), 'utf8')
    previousFunctions = functions.filter(name => configuredFunctions(previousConfig).includes(name))
    for (const [name, hash] of Object.entries(await hashTree(previousRoot))) files[`previous-edge/${name}`] = hash
  }
  await saveJson(localFile(ctx, 'edge-before.json'), edge)
  await writeFile(localFile(ctx, 'recovery.sql'), await readFile(ctx.config.recoverySql), { mode: 0o600 })
  const named = ['schema.sql', 'data.sql', 'migration-list.json', 'frontend-before.json', 'edge-before.json', 'recovery.sql']
  if (edge.stamped === false) named.push('functions-list-metadata.json')
  for (const name of named) {
    files[name] = sha256(await readFile(localFile(ctx, name)))
  }
  return { frontend, edge, functions, previousFunctions, files, migrations: migrations.map(row => row.version) }
}

async function verifyUnstampedBackup(ctx, backup) {
  const edge = await readJson(localFile(ctx, 'edge-before.json'))
  const metadata = await readJson(localFile(ctx, 'functions-list-metadata.json'))
  requireValue(canonical(backup.edge) === canonical(edge), 'Edge backup record changed')
  requireValue(edge && edge.stamped === false && unstampedEdgeIdentity(edge.marker), 'Edge backup record is not unstamped')
  requireValue(edge.functions && typeof edge.functions === 'object' && !Array.isArray(edge.functions), 'Edge backup functions are invalid')
  requireValue(Array.isArray(backup.previousFunctions)
    && backup.previousFunctions.length === Object.keys(edge.functions).length
    && new Set(backup.previousFunctions).size === backup.previousFunctions.length
    && backup.previousFunctions.every(slug => Object.hasOwn(edge.functions, slug)), 'Edge backup previousFunctions are invalid')
  requireValue(Array.isArray(metadata), 'Function list metadata is invalid')
  for (const [slug, record] of Object.entries(edge.functions)) {
    requireValue(record.slug === slug, `Edge backup function is invalid: ${slug}`)
    requireValue(fullSha(record.matchedCommit), `Edge backup commit is invalid: ${slug}`)
    requireValue(record.root === path.posix.join('previous-edge/functions', slug), `Edge backup root is invalid: ${slug}`)
    requireValue(Number.isInteger(record.fileCount) && record.fileCount === Object.keys(record.fileHashes ?? {}).length, `Edge backup file count is invalid: ${slug}`)
    requireValue(Number.isInteger(record.downloadedFileCount) && record.downloadedFileCount > 0, `Edge backup download count is invalid: ${slug}`)
    const downloadedFiles = record.downloadedFiles
    requireValue(downloadedFiles && typeof downloadedFiles === 'object' && !Array.isArray(downloadedFiles) && Object.keys(downloadedFiles).length > 0,
      `Edge backup downloaded files are invalid: ${slug}`)
    requireValue(Object.keys(downloadedFiles).length === record.downloadedFileCount, `Edge backup download count is invalid: ${slug}`)
    for (const [file, hash] of Object.entries(downloadedFiles)) {
      requireValue(record.fileHashes?.[file] === hash && backup.files[`${record.root}/${file}`] === hash, `Edge backup downloaded file differs: ${slug}/${file}`)
    }
    requireValue(record.verifyJwt === null || typeof record.verifyJwt === 'boolean', `Edge backup verify_jwt is invalid: ${slug}`)
    const row = uniqueRow(metadata, slug)
    requireValue(row && row.version === record.version && row.ezbr_sha256 === record.ezbrSha256, `Edge backup metadata differs: ${slug}`)
    requireValue((row.verify_jwt ?? null) === record.verifyJwt, `Edge backup verify_jwt differs: ${slug}`)
    for (const [file, hash] of Object.entries(record.fileHashes ?? {})) {
      requireValue(backup.files[`${record.root}/${file}`] === hash, `Edge backup file record differs: ${slug}/${file}`)
    }
  }
}

export async function verifyBackup(ctx) {
  const backup = resultOf(ctx, 'backup')
  requireValue(backup, 'Edge backup is missing')
  await verifyFiles(ctx.directory, backup.files)
  requireValue(Object.hasOwn(backup.files ?? {}, 'edge-before.json'), 'Edge backup record is missing')
  const edge = await readJson(localFile(ctx, 'edge-before.json'))
  requireValue(canonical(backup.edge) === canonical(edge), 'Edge backup record changed')
  const hasUnstampedLayout = Object.hasOwn(backup.files, 'functions-list-metadata.json')
    || Object.keys(backup.files).some(file => file.startsWith('previous-edge/functions/'))
  const hasUnstampedEdge = edge?.stamped === false || edge?.functions !== undefined || edge?.marker !== undefined
  if (hasUnstampedEdge || hasUnstampedLayout) {
    await verifyUnstampedBackup(ctx, backup)
    return
  }
  requireValue(edge && typeof edge === 'object' && !Array.isArray(edge), 'Edge backup mode is invalid')
  requireValue(edge.stamped === undefined || edge.stamped === true, 'Edge backup mode is invalid')
  requireValue(fullSha(edge.commitSha) && digest(edge.edgeArtifactDigest), 'Edge backup identity is invalid')
  requireValue(Array.isArray(backup.previousFunctions)
    && new Set(backup.previousFunctions).size === backup.previousFunctions.length, 'Edge backup previousFunctions are invalid')
  requireValue(Object.hasOwn(backup.files, 'previous-edge/supabase/config.toml'), 'Edge backup layout is invalid')
  for (const slug of backup.previousFunctions) {
    requireValue(typeof slug === 'string' && Object.hasOwn(backup.files, `previous-edge/supabase/functions/${slug}/index.ts`),
      `Edge backup layout is invalid: ${slug}`)
  }
}

// Supabase CLI 3 refuses to deploy beside a config that says [inbucket], as every release before the
// rename does. The section only names the local mail server, so a restored function is unaffected.
const deployableConfig = config => config.replace(/^\[inbucket\]/m, '[local_smtp]')

async function prepareStampedDeployRoot(ctx) {
  const backupRoot = localFile(ctx, 'previous-edge')
  const config = await readFile(path.join(backupRoot, 'supabase/config.toml'), 'utf8')
  const deployable = deployableConfig(config)
  if (deployable === config) return backupRoot
  // A repeated rollback verifies the backup again, so the rename goes into a copy.
  const deployRoot = localFile(ctx, 'previous-edge-deploy')
  await rm(deployRoot, { recursive: true, force: true })
  await cp(backupRoot, deployRoot, { recursive: true })
  await writeFile(path.join(deployRoot, 'supabase/config.toml'), deployable)
  return deployRoot
}

function reconcileVerifyJwt(config, slug, verifyJwt) {
  const lines = config.split('\n')
  const header = `[functions.${slug}]`
  const value = String(verifyJwt)
  const start = lines.findIndex(line => line.trim() === header)
  if (start === -1) return `${config.replace(/\n$/, '')}\n\n${header}\nverify_jwt = ${value}\n`
  let end = lines.findIndex((line, index) => index > start && /^\s*\[/.test(line))
  if (end === -1) end = lines.length
  const setting = lines.findIndex((line, index) => index > start && index < end && /^\s*verify_jwt\s*=/.test(line))
  if (setting !== -1 && lines[setting].match(/^\s*verify_jwt\s*=\s*(true|false)\s*$/)?.[1] === value) return config
  if (setting === -1) lines.splice(start + 1, 0, `verify_jwt = ${value}`)
  else lines[setting] = `verify_jwt = ${value}`
  return lines.join('\n')
}

async function prepareUnstampedDeployRoot(ctx, record) {
  const deployRoot = localFile(ctx, path.posix.join('previous-edge/deploy', record.slug))
  const sourceRoot = localFile(ctx, record.root)
  await rm(deployRoot, { recursive: true, force: true })
  await mkdir(path.join(deployRoot, 'supabase'), { recursive: true, mode: 0o700 })
  const config = await readFile(path.join(sourceRoot, 'supabase/config.toml'))
  requireValue(sha256(config) === record.fileHashes['supabase/config.toml'], `Edge source config changed: ${record.slug}`)
  const deployable = deployableConfig(config.toString('utf8'))
  await writeFile(path.join(deployRoot, 'supabase/config.toml'), typeof record.verifyJwt === 'boolean' ? reconcileVerifyJwt(deployable, record.slug, record.verifyJwt) : deployable)
  for (const [file, expectedHash] of Object.entries(record.downloadedFiles).sort(([a], [b]) => a.localeCompare(b))) {
    requireValue(!path.isAbsolute(file) && file.startsWith('supabase/functions/') && !file.split('/').includes('..'), `Edge deploy path is invalid: ${file}`)
    const bytes = await readFile(path.join(sourceRoot, file))
    requireValue(sha256(bytes) === expectedHash, `Edge deploy file changed: ${file}`)
    const target = path.join(deployRoot, file)
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    await writeFile(target, bytes)
  }
  if (Object.hasOwn(record.fileHashes, 'deno.lock')) await writeFrozenDeployLock(record.slug, deployRoot, sourceRoot, record.fileHashes)
  return deployRoot
}

async function npmImports(directory) {
  const imports = new Map()
  for (const file of (await readdir(directory, { recursive: true })).filter(name => name.endsWith('.ts'))) {
    const text = await readFile(path.join(directory, file), 'utf8')
    for (const match of text.matchAll(/['"]npm:([^'"]+)['"]/g)) {
      const pin = match[1].match(/^((?:@[^/]+\/)?[^@/]+)@(\d+\.\d+\.\d+)(?:\/.*)?$/)
      imports.set(`npm:${match[1]}`, pin ? { name: pin[1], version: pin[2] } : { name: null, version: null })
    }
  }
  return [...imports].map(([specifier, pin]) => ({ specifier, ...pin }))
}

async function writeFrozenDeployLock(slug, deployRoot, sourceRoot, fileHashes) {
  const lockBytes = await readFile(path.join(sourceRoot, 'deno.lock'))
  requireValue(sha256(lockBytes) === fileHashes['deno.lock'], `Edge source lock changed: ${slug}`)
  const lock = JSON.parse(lockBytes.toString('utf8'))
  const missing = (await npmImports(path.join(deployRoot, 'supabase/functions')))
    .filter(({ specifier, name, version }) => !lock.specifiers?.[specifier] && !(name && version && lock.specifiers?.[`npm:${name}@${version}`]))
  if (missing.length === 0 || !Object.hasOwn(fileHashes, 'package-lock.json')) {
    await writeFile(path.join(deployRoot, 'deno.lock'), lockBytes)
    return
  }
  const packageBytes = await readFile(path.join(sourceRoot, 'package-lock.json'))
  requireValue(sha256(packageBytes) === fileHashes['package-lock.json'], `Edge source package lock changed: ${slug}`)
  const packageLock = JSON.parse(packageBytes.toString('utf8'))
  const nodes = new Map()
  const queue = []
  const enqueue = (name, entry) => {
    const key = `${name}@${entry.version}`
    if (!nodes.has(key)) {
      nodes.set(key, { entry, dependencies: [] })
      queue.push([name, entry])
    }
  }
  const specifiers = { ...(lock.specifiers ?? {}) }
  for (const { specifier, name, version } of missing) {
    if (!name || !version) continue
    const entry = packageLock.packages?.[`node_modules/${name}`]
    if (!entry || entry.version !== version || typeof entry.integrity !== 'string' || !entry.integrity) continue
    specifiers[specifier] = version
    enqueue(name, entry)
  }
  while (queue.length) {
    const [name, entry] = queue.shift()
    const key = `${name}@${entry.version}`
    const node = nodes.get(key)
    for (const dependency of Object.keys(node.entry.dependencies ?? {})) {
      const child = [`node_modules/${name}/node_modules/${dependency}`, `node_modules/${dependency}`]
        .map(candidate => packageLock.packages?.[candidate])
        .find(candidate => candidate && typeof candidate.version === 'string' && candidate.version && typeof candidate.integrity === 'string' && candidate.integrity)
      if (!child) continue
      node.dependencies.push(`${dependency}@${child.version}`)
      enqueue(dependency, child)
    }
  }
  const npm = { ...(lock.npm ?? {}) }
  for (const [key, node] of nodes) npm[key] = { integrity: node.entry.integrity, dependencies: node.dependencies }
  await writeFile(path.join(deployRoot, 'deno.lock'), JSON.stringify({ ...lock, specifiers, npm }))
}

async function installFunctions(ctx, targets) {
  for (const { slug, root, bundle = false, hasLock = false } of targets) {
    if (bundle) {
      await nonempty(path.join(root, `supabase/functions/${slug}/index.ts`))
      const bundleOutput = localFile(ctx, path.posix.join('previous-edge/bundles', `${slug}.bundle.js`))
      await rm(bundleOutput, { force: true })
      await mkdir(path.dirname(bundleOutput), { recursive: true, mode: 0o700 })
      await ctx.run('deno', ['bundle', '--no-config', ...(hasLock ? ['--frozen', `--lock=${path.join(root, 'deno.lock')}`] : ['--no-lock']), '--node-modules-dir=none', '--output', bundleOutput, path.join(root, `supabase/functions/${slug}/index.ts`)], root)
    } else if (ctx.dryRun) {
      await nonempty(path.join(root, `supabase/functions/${slug}/index.ts`))
      await ctx.run('deno', ['check', '--no-lock', '--node-modules-dir=none', path.join(root, `supabase/functions/${slug}/index.ts`)], root)
    }
  }
  if (localTarget(ctx)) {
    for (const { slug, root } of targets) {
      const response = await checkedFetch(ctx, edgeDeployEndpoint(ctx, `/functions/${encodeURIComponent(slug)}/deploy`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug, root }),
      })
      requireValue(response.ok, `Local function deploy returned HTTP ${response.status}`)
    }
  } else if (!ctx.dryRun) {
    for (const { slug, root } of targets) await ctx.run('supabase', ['functions', 'deploy', slug, '--project-ref', ctx.config.projectRef, '--use-api', '--yes', '--workdir', root], root)
  }
}

export async function edgeDeploy(ctx) {
  await verifyBackup(ctx)
  await checkSource(ctx)
  const root = localFile(ctx, 'candidate-edge')
  await archive(ctx, ctx.candidate, root)
  const identity = await stamp(ctx, root, ctx.candidate)
  await installFunctions(ctx, resultOf(ctx, 'backup').functions.map(slug => ({ slug, root })))
  await marker(ctx, edgeMarker(ctx), 'Edge', ctx.candidate, identity.edgeArtifactDigest)
  return identity
}

async function migrations(ctx) {
  return (await readdir(path.join(ctx.root, 'supabase/migrations'))).filter(file => /^\d+_.+\.sql$/.test(file)).sort()
}

export async function databasePlan(ctx) {
  await checkSource(ctx)
  const rows = await sql(ctx, migrationQuery)
  const files = await migrations(ctx)
  const versions = files.map(file => file.split('_')[0])
  requireValue(rows.every(row => versions.includes(row.version)), 'Database history includes migrations absent from the candidate')
  const pending = files.filter(file => !rows.some(row => row.version === file.split('_')[0]))
  const { stdout, stderr } = await ctx.run('supabase', ['db', 'push', ...databaseTarget(ctx), '--dry-run'], ctx.databaseRoot)
  const output = `${stdout}\n${stderr}`
  await writeFile(localFile(ctx, 'db-push-dry-run.txt'), output, { mode: 0o600 })
  const listed = [...new Set(output.match(/\b\d{14}_[\w-]+\.sql\b/g) ?? [])].sort()
  requireValue(JSON.stringify(listed) === JSON.stringify(pending), 'Database dry-run migration list differs from the expected plan')
  return { pending, versions }
}

export async function databasePush(ctx) {
  await verifyBackup(ctx)
  const plan = await databasePlan(ctx)
  const approved = resultOf(ctx, 'db-dry-run')
  requireValue(plan.pending.every(file => approved.pending.includes(file)), 'Migration plan changed after approval')
  if (!ctx.dryRun) await ctx.run('supabase', ['db', 'push', ...databaseTarget(ctx), '--yes'], ctx.databaseRoot)
  const versions = (await sql(ctx, migrationQuery)).map(row => row.version)
  const expected = ctx.dryRun ? approved.versions.filter(version => !approved.pending.some(file => file.startsWith(`${version}_`))) : approved.versions
  requireValue(JSON.stringify(versions) === JSON.stringify(expected), 'Database history differs after push')
  return { applied: !ctx.dryRun, pending: plan.pending, versions }
}

async function pullRequest(ctx) {
  if (ctx.dryRun) return readJson(ctx.config.pullRequestReceipt)
  return JSON.parse((await ctx.run('gh', ['pr', 'view', String(ctx.config.pr), '--json', 'state,baseRefName,baseRefOid,headRefOid,mergeCommit'], ctx.root)).stdout)
}

export function validatePullRequest(pr, candidate, expectedMain) {
  requireValue(pr.headRefOid === candidate && pr.baseRefName === 'main', 'Pull request does not match candidate/main')
  requireValue(pr.state === 'OPEN' || (pr.state === 'MERGED' && fullSha(pr.mergeCommit?.oid)), 'Pull request is not open or merged')
  if (pr.state === 'OPEN') requireValue(pr.baseRefOid === expectedMain, 'Pull request base changed')
}

async function verifyMerge(ctx, sha) {
  const commit = JSON.parse((await ctx.run('gh', ['api', `repos/{owner}/{repo}/git/commits/${sha}`], ctx.root)).stdout)
  const tree = await git(ctx, ['rev-parse', `${ctx.candidate}^{tree}`])
  requireValue(commit.sha === sha && commit.parents?.length === 1 && commit.parents[0].sha === ctx.config.expectedMain && commit.tree?.sha === tree, 'Squash commit does not match the approved base and candidate tree')
}

export async function merge(ctx) {
  const before = await pullRequest(ctx)
  validatePullRequest(before, ctx.candidate, ctx.config.expectedMain)
  if (ctx.dryRun) {
    requireValue(before.state === 'OPEN', 'Dry-run pull request fixture must be open')
    await checkSource(ctx)
    return { squashSha: ctx.candidate, simulated: true, releaseNotesSha256: sha256(await readFile(ctx.config.releaseNotes)) }
  }
  if (before.state === 'OPEN') {
    await checkSource(ctx)
    await ctx.run('gh', ['pr', 'merge', String(ctx.config.pr), '--squash', '--match-head-commit', ctx.candidate, '--body-file', ctx.config.releaseNotes], ctx.root)
  }
  const after = await pullRequest(ctx)
  validatePullRequest(after, ctx.candidate, ctx.config.expectedMain)
  requireValue(after.state === 'MERGED', 'Pull request has not merged')
  await verifyMerge(ctx, after.mergeCommit.oid)
  return { squashSha: after.mergeCommit.oid, simulated: false, releaseNotesSha256: sha256(await readFile(ctx.config.releaseNotes)) }
}

export async function waitFrontend(ctx) {
  const expected = resultOf(ctx, 'merge').squashSha
  const end = Date.now() + (ctx.config.waitSeconds ?? 600) * 1000
  let lastError
  do {
    try {
      const value = await marker(ctx, frontendMarker(ctx), 'Frontend', expected, ctx.config.expectedBundleDigest)
      return { commitSha: value.commitSha, bundleDigest: value.bundleDigest }
    } catch (error) { lastError = error }
    if (ctx.dryRun) break
    console.log('Waiting for the frontend release identity')
    await ctx.sleep(5000)
  } while (Date.now() < end)
  throw lastError
}

export async function verifyFrontend(ctx) {
  const expected = resultOf(ctx, 'wait-vercel')
  const value = await marker(ctx, frontendMarker(ctx), 'Frontend', expected.commitSha, expected.bundleDigest)
  requireValue(digest(value.bundleDigest), 'Frontend digest is invalid')
  return { commitSha: value.commitSha, bundleDigest: value.bundleDigest }
}

export async function restamp(ctx) {
  await verifyBackup(ctx)
  const root = localFile(ctx, 'candidate-edge')
  await archive(ctx, ctx.candidate, root)
  const identity = await stamp(ctx, root, resultOf(ctx, 'merge').squashSha)
  requireValue(identity.edgeArtifactDigest === resultOf(ctx, 'edge-deploy').edgeArtifactDigest, 'Restamping changes the Edge artifact digest')
  await installFunctions(ctx, resultOf(ctx, 'backup').functions.map(slug => ({ slug, root })))
  await marker(ctx, edgeMarker(ctx), 'Edge', identity.commitSha, identity.edgeArtifactDigest)
  return { ...identity, simulated: ctx.dryRun }
}

export async function smoke(ctx) {
  await verifyFrontend(ctx)
  const identity = resultOf(ctx, 'edge-restamp')
  await marker(ctx, edgeMarker(ctx), 'Edge', identity.commitSha, identity.edgeArtifactDigest)
  const response = await checkedFetch(ctx, new URL(`/_expo/static/js/web/release-missing-${ctx.candidate}.js`, ctx.config.frontendUrl))
  requireValue(response.status === 404 && /(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('cache-control') ?? ''), 'Missing chunk must return 404 no-store')
  const rows = await sql(ctx, invocationQuery)
  requireValue(rows.length === 1 && Number(rows[0].errors) === 0, 'Edge invocation errors exist in the last 15 minutes')
  return { health: true, missingChunk: '404 no-store', invocationErrors: 0, checkedAt: new Date().toISOString() }
}

export async function rollback(ctx) {
  requireValue(resultOf(ctx, 'backup'), 'Rollback requires a completed backup')
  await verifyBackup(ctx)
  const backup = resultOf(ctx, 'backup')
  const restoredFunctions = []
  if (backup.edge?.stamped === false) {
    await rm(localFile(ctx, 'previous-edge/deploy'), { recursive: true, force: true })
    await rm(localFile(ctx, 'previous-edge/bundles'), { recursive: true, force: true })
    const targets = []
    for (const slug of backup.previousFunctions) {
      const record = backup.edge.functions[slug]
      const deployRoot = await prepareUnstampedDeployRoot(ctx, record)
      restoredFunctions.push({
        slug, version: record.version, ezbrSha256: record.ezbrSha256, matchedCommit: record.matchedCommit,
        root: record.root, deployRoot: path.posix.join('previous-edge/deploy', slug), verifyJwt: record.verifyJwt,
        fileCount: record.fileCount, downloadedFileCount: record.downloadedFileCount,
      })
      targets.push({ slug, root: deployRoot, bundle: true, hasLock: Object.hasOwn(record.fileHashes, 'deno.lock') })
    }
    await installFunctions(ctx, targets)
  } else {
    const deployRoot = await prepareStampedDeployRoot(ctx)
    for (const slug of backup.previousFunctions) restoredFunctions.push({ slug, commitSha: backup.edge.commitSha, root: 'previous-edge', deployRoot: path.basename(deployRoot) })
    await installFunctions(ctx, backup.previousFunctions.map(slug => ({ slug, root: deployRoot })))
  }
  if (!ctx.dryRun || localTarget(ctx)) {
    if (backup.edge?.stamped === false) {
      const identity = await marker(ctx, edgeMarker(ctx), 'Edge', undefined, undefined, { allowUnstamped: true })
      requireValue(unstampedEdgeIdentity(identity), 'Edge identity is not unstamped after rollback')
      const metadata = await functionList(ctx)
      for (const restored of restoredFunctions) {
        const row = uniqueRow(metadata, restored.slug)
        requireValue(row.status === 'ACTIVE', `Restored function is not active: ${restored.slug}`)
        if (typeof restored.verifyJwt === 'boolean') requireValue(row.verify_jwt === restored.verifyJwt, `Restored function verify_jwt differs: ${restored.slug}`)
      }
    } else {
      await marker(ctx, edgeMarker(ctx), 'Edge', backup.edge.commitSha, backup.edge.edgeArtifactDigest)
    }
  }
  return {
    previousEdge: backup.edge, previousFunctions: backup.previousFunctions, restoredFunctions,
    retainedNewFunctions: backup.functions.filter(name => !backup.previousFunctions.includes(name)),
    recoverySql: localFile(ctx, 'recovery.sql'), simulated: ctx.dryRun && !ctx.config.edgeDeployUrl,
  }
}

export async function verifyProgress(ctx, name, result) {
  if (name === 'edge-deploy') {
    const identity = resultOf(ctx, 'edge-restamp') ?? result
    await marker(ctx, edgeMarker(ctx), 'Edge', identity.commitSha, identity.edgeArtifactDigest)
  }
  if (name === 'db-push') {
    const versions = (await sql(ctx, migrationQuery)).map(row => row.version)
    requireValue(JSON.stringify(versions) === JSON.stringify(result.versions), 'Database history changed since the completed push')
  }
  if (name === 'merge' && !ctx.dryRun) {
    const pr = await pullRequest(ctx)
    validatePullRequest(pr, ctx.candidate, ctx.config.expectedMain)
    requireValue(pr.state === 'MERGED' && pr.mergeCommit.oid === result.squashSha, 'Saved squash merge differs from the pull request')
    await verifyMerge(ctx, result.squashSha)
  }
  if (name === 'wait-vercel' || name === 'verify-provenance') {
    await marker(ctx, frontendMarker(ctx), 'Frontend', result.commitSha, result.bundleDigest)
  }
}
