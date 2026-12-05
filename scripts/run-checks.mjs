import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const USAGE = 'Usage: node scripts/run-checks.mjs <step> [<step> ...] [-- <args>]'
const readScripts = () => JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts ?? {}

export const runChecks = (argv, run = (command, args) => spawnSync(command, args, { stdio: 'inherit' }).status, log = console.log, scripts = readScripts()) => {
    const separator = argv.indexOf('--')
    const steps = separator < 0 ? argv : argv.slice(0, separator)
    const forwarded = separator < 0 ? [] : argv.slice(separator + 1)
    if (steps.length === 0) {
        log(USAGE)
        return 2
    }
    let failed = false
    steps.forEach((step, index) => {
        const command = scripts[step]
        if (typeof command !== 'string') {
            failed = true
            log(`FAIL ${step} (missing script)`)
            return
        }
        if (command.trim() === '') {
            failed = true
            log(`FAIL ${step} (empty script)`)
            return
        }
        const args = ['run', step]
        if (index === steps.length - 1 && forwarded.length > 0) args.push('--', ...forwarded)
        log(`RUN npm ${args.join(' ')}`)
        const status = run('npm', args)
        const passed = status === 0
        if (!passed) failed = true
        log(passed ? `PASS ${step}` : `FAIL ${step} (exit ${status ?? 1})`)
    })
    return failed ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = runChecks(process.argv.slice(2))
}
