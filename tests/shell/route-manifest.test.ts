import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { STATIC_DOCUMENTS } from '@/web/static-documents'

const routeFiles = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.posix.join(directory, entry.name)
    if (entry.isDirectory()) return routeFiles(file)
    return entry.name.endsWith('.tsx') && entry.name !== '_layout.tsx' ? [file] : []
})

const urlPath = (file: string) => {
    const route = file.replace(/^app\//, '').replace(/\.tsx$/, '').replace(/\([a-z]+\)\//g, '').replace(/(^|\/)index$/, '')
    return `/${route}`
}

it('registers every app route module eagerly in the route manifest', () => {
    const manifest = readFileSync('web/routes.tsx', 'utf8')
    const imported = [...manifest.matchAll(/^import \* as \w+ from '@\/app\/([^']+)'$/gm)].map(match => `app/${match[1]}.tsx`)
    const layouts = ['app/_layout.tsx', 'app/(tabs)/_layout.tsx', 'app/(modals)/_layout.tsx']
    expect(imported.sort()).toEqual([...routeFiles('app'), ...layouts].sort())
    expect(manifest).not.toMatch(/import\(/)
})

it('prerenders a document for every app route', () => {
    expect(STATIC_DOCUMENTS.map(document => document.pathname).sort()).toEqual(routeFiles('app').map(urlPath).sort())
    expect(STATIC_DOCUMENTS.find(document => document.pathname === '/player/[id]')?.file).toBe('player/[id].html')
    expect(STATIC_DOCUMENTS.find(document => document.pathname === '/')?.file).toBe('index.html')
})
