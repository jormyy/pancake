import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { format } from 'prettier'
import ts from 'typescript'

const target = 'types/database.ts'
const aliases = `
export type LeagueStatus = Database["public"]["Enums"]["league_status"]
export type LeagueMemberRole = Database["public"]["Enums"]["league_member_role"]
export type DraftType = Database["public"]["Enums"]["draft_type"]
export type DraftStatus = Database["public"]["Enums"]["draft_status"]
export type NominationStatus = Database["public"]["Enums"]["nomination_status"]
export type RosterSlotType = Database["public"]["Enums"]["roster_slot_type"]
export type NBAPosition = Database["public"]["Enums"]["nba_position"]
export type WaiverClaimStatus = Database["public"]["Enums"]["waiver_claim_status"]
export type TradeStatus = Database["public"]["Enums"]["trade_status"]
export type TradeSide = Database["public"]["Enums"]["trade_side"]
export type VetoType = Database["public"]["Enums"]["veto_type"]
export type MatchupType = Database["public"]["Enums"]["matchup_type"]

export type Profile = Database["public"]["Tables"]["profiles"]["Row"]
export type League = Database["public"]["Tables"]["leagues"]["Row"]
export type LeagueMember = Database["public"]["Tables"]["league_members"]["Row"]
export type LeagueSeason = Database["public"]["Tables"]["league_seasons"]["Row"]
export type Player = Database["public"]["Tables"]["players"]["Row"]
export type RosterPlayer = Database["public"]["Tables"]["roster_players"]["Row"]
export type WeeklyLineup = Database["public"]["Tables"]["weekly_lineups"]["Row"]
export type PlayerGameStats = Database["public"]["Tables"]["player_game_stats"]["Row"]
export type Matchup = Database["public"]["Tables"]["matchups"]["Row"]
export type Draft = Database["public"]["Tables"]["drafts"]["Row"]
export type DraftPick = Database["public"]["Tables"]["draft_picks"]["Row"]
`

/** @type {Map<string, Set<string>>} */
const nullableRpcArguments = new Map([
  ['set_lineup_player_pin.Args', new Set(['p_pin'])],
  ['activate_roster_player_with_lineup_atomic.Args', new Set([
    'p_free_action',
    'p_free_roster_player_id',
    'p_slot_type',
  ])],
  ['get_live_checkpoint_work.Returns', new Set(['checkpoint_at', 'checked_at', 'game_time'])],
])

/** @typedef {{ start: number, end: number, text: string }} TextReplacement */

/** @param {string} generated */
const applyRpcArgumentOverrides = (generated) => {
  const sourceFile = ts.createSourceFile(target, generated, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  /** @type {TextReplacement[]} */
  const replacements = []
  const matched = new Set()
  /** @param {import('typescript').Node} node @param {string[]} propertyPath */
  const visit = (node, propertyPath = []) => {
    const name = ts.isPropertySignature(node) && node.name ? node.name.getText(sourceFile).replaceAll(/["']/g, '') : null
    const nextPath = name ? [...propertyPath, name] : propertyPath
    if (ts.isPropertySignature(node) && node.type && ['Args', 'Returns'].includes(propertyPath.at(-1))) {
      const rpcName = propertyPath.at(-2)
      const section = propertyPath.at(-1)
      const expectedArguments = rpcName ? nullableRpcArguments.get(`${rpcName}.${section}`) : undefined
      if (name && expectedArguments?.has(name)) {
        const matchKey = `${rpcName}.${section}.${name}`
        const typeText = node.type.getText(sourceFile)
        replacements.push({
          start: node.type.getStart(sourceFile),
          end: node.type.getEnd(),
          text: typeText.includes('null') ? typeText : `${typeText} | null`,
        })
        matched.add(matchKey)
      }
    }
    ts.forEachChild(node, (child) => visit(child, nextPath))
  }
  visit(sourceFile)

  const expected = [...nullableRpcArguments].flatMap(([rpcName, argumentsSet]) =>
    [...argumentsSet].map((argument) => `${rpcName}.${argument}`))
  const missing = expected.filter((key) => !matched.has(key))
  if (missing.length > 0 || matched.size !== expected.length) {
    throw new Error(`Database type overrides did not match exactly once: ${missing.join(', ') || 'duplicate match'}`)
  }
  return replacements
    .sort((left, right) => right.start - left.start)
    .reduce((text, replacement) =>
      text.slice(0, replacement.start) + replacement.text + text.slice(replacement.end), generated)
}

/**
 * @param {{ cwd?: string; check?: boolean; version?: string; generated?: string }} [options]
 */
export async function runDatabaseTypeGenerator(options = {}) {
  const cwd = options.cwd ?? process.cwd()
  const targetPath = path.resolve(cwd, target)
  const version = (options.version ?? execFileSync('supabase', ['--version'], { encoding: 'utf8', cwd })).trim()
  const [major, minor] = version.split('.').map(Number)
  // Releases before 2.118 leave computed fields out of Row, and those before 2.122 print other types differently.
  if (!(major > 2 || (major === 2 && minor >= 122))) {
    const message = `Supabase CLI ${version} is too old for ${target}; use 2.122 or newer`
    return { status: 1, error: message }
  }

  const generated = options.generated ?? execFileSync('supabase', ['gen', 'types', 'typescript',
    ...(process.env.SUPABASE_DB_URL ? ['--db-url', process.env.SUPABASE_DB_URL] : ['--local']),
  ], { encoding: 'utf8', cwd })
  // The CLI prints its types unformatted, so a schema change would otherwise rewrite whole lines of columns.
  const formatted = await format(applyRpcArgumentOverrides(generated), { parser: 'typescript', semi: false })
  const contents = `${formatted}\n${aliases.trim()}\n`

  if (options.check) {
    if (canonicalizeMonthlyPartitions(readFileSync(targetPath, 'utf8')) !== canonicalizeMonthlyPartitions(contents)) {
      return { status: 1, error: `${target} is stale; run npm run generate:database-types` }
    }
    return { status: 0, error: null }
  }
  writeFileSync(targetPath, contents)
  return { status: 0, error: null }
}

const monthlyPartition = /^(.+)_y(\d{4})m(0[1-9]|1[0-2])$/
const rollingPartitionParents = new Set(['edge_invocations', 'league_events', 'perf_beacons'])

const publicTablesLiteral = (sourceFile) => {
  for (const statement of sourceFile.statements) {
    if (!ts.isTypeAliasDeclaration(statement) || statement.name.text !== 'Database' || !ts.isTypeLiteralNode(statement.type)) continue
    for (const member of statement.type.members) {
      if (!ts.isPropertySignature(member) || !member.type || !ts.isTypeLiteralNode(member.type)) continue
      if (member.name?.getText(sourceFile).replaceAll(/["']/g, '') !== 'public') continue
      for (const table of member.type.members) {
        if (!ts.isPropertySignature(table) || !table.type || !ts.isTypeLiteralNode(table.type)) continue
        if (table.name?.getText(sourceFile).replaceAll(/["']/g, '') === 'Tables') return table.type
      }
    }
  }
  return undefined
}

const canonicalizeMonthlyPartitions = (source) => {
  const sourceFile = ts.createSourceFile(target, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const tables = publicTablesLiteral(sourceFile)
  if (!tables) return source
  const entries = tables.members
    .filter(ts.isPropertySignature)
    .map((member) => ({
      name: member.name?.getText(sourceFile).replaceAll(/["']/g, '') ?? '',
      member,
    }))
  const names = new Set(entries.map(({ name }) => name))
  const partitions = entries.flatMap(({ name, member }) => {
    const match = monthlyPartition.exec(name)
    if (!match || !rollingPartitionParents.has(match[1]) || !names.has(match[1])) return []
    return [{ parent: match[1], member, month: Number(match[2]) * 12 + Number(match[3]) }]
  })
  if (partitions.length === 0) return source
  const origin = Math.min(...partitions.map(({ month }) => month))
  return partitions
    .map(({ parent, member, month }) => ({
      start: member.name.getStart(sourceFile),
      end: member.name.getEnd(),
      text: `${parent}__monthly_partition_${month - origin}`,
    }))
    .sort((left, right) => right.start - left.start)
    .reduce((text, replacement) =>
      text.slice(0, replacement.start) + replacement.text + text.slice(replacement.end), source)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runDatabaseTypeGenerator({ check: process.argv.includes('--check') })
  if (result.status !== 0) {
    console.error(result.error)
    process.exitCode = result.status
  }
}
