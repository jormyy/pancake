import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { designSystemViolations } from '../../scripts/check-design-system.mjs'

// The quality job scans the whole checkout. Scanner tests need only the files that demonstrate a violation.
export function checkDesignTree(files: Record<string, string>, exceptions: Parameters<typeof designSystemViolations>[1] = []) {
    const root = mkdtempSync(path.join(tmpdir(), 'pancake-design-'))
    try {
        for (const dir of ['app', 'components', 'lib']) mkdirSync(path.join(root, dir))
        for (const [file, source] of Object.entries(files)) writeFileSync(path.join(root, file), source)
        return designSystemViolations(root, exceptions)
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
}
