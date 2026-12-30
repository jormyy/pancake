#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function parseSemver(raw) {
    const match = String(raw ?? '').trim().match(/^(\d+)\.(\d+)\.(\d+)/)
    if (!match) return null
    return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) }
}

export function supportsBun15(version) {
    const parsed = typeof version === 'string' ? parseSemver(version) : version
    if (!parsed) return false
    return parsed.major > 1 || (parsed.major === 1 && parsed.minor >= 5)
}

export function detectBunVersion(env = process.env) {
    const result = spawnSync('bun', ['--version'], { encoding: 'utf8', env })
    if (result.status !== 0) return null
    return parseSemver(result.stdout)
}

/**
 * @param {string} mode
 * @param {string[]} args
 * @param {{ bunVersion?: { major: number; minor: number; patch: number } | null; env?: NodeJS.ProcessEnv; root?: string }} [options]
 */
export function resolveFastCommand(mode, args, { bunVersion = null, env = process.env, root = ROOT } = {}) {
    const forceLegacy = env.PANCAKE_FORCE_LEGACY_TOOLS === '1'
    const requireBun = env.PANCAKE_REQUIRE_BUN === '1'
    const hasBun15 = !forceLegacy && supportsBun15(bunVersion)

    if (requireBun && !hasBun15) {
        return {
            error: 'PANCAKE_REQUIRE_BUN=1 requires Bun 1.5.0 or newer on PATH.',
        }
    }

    if (mode === 'check') {
        const project = args[0]
        if (!project) return { error: 'Usage: node scripts/fast-tool.mjs check <tsconfig-path>' }
        if (hasBun15) {
            return {
                tool: 'bun',
                bin: 'bun',
                args: ['check', '--no-script', '-p', project],
            }
        }
        return {
            tool: 'tsc',
            bin: path.join(root, 'node_modules/.bin/tsc'),
            args: ['-p', project, '--noEmit'],
        }
    }

    if (mode === 'lint') {
        if (args.length === 0) return { error: 'Usage: node scripts/fast-tool.mjs lint <paths/flags...>' }
        if (hasBun15) {
            return {
                tool: 'bun',
                bin: 'bun',
                args: ['lint', '--no-script', ...args],
            }
        }
        return {
            tool: 'eslint',
            bin: path.join(root, 'node_modules/.bin/eslint'),
            args,
        }
    }

    return { error: `Unknown fast-tool mode: ${mode}` }
}

function main() {
    const [mode, ...args] = process.argv.slice(2)
    const bunVersion = process.env.PANCAKE_FORCE_LEGACY_TOOLS === '1' ? null : detectBunVersion(process.env)
    const resolved = resolveFastCommand(mode, args, { bunVersion, env: process.env, root: ROOT })
    if (resolved.error) {
        console.error(resolved.error)
        process.exit(2)
    }
    const result = spawnSync(resolved.bin, resolved.args, { cwd: ROOT, env: process.env, stdio: 'inherit' })
    if (result.error) {
        console.error(result.error.message)
        process.exit(1)
    }
    process.exit(result.status ?? 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main()
}
