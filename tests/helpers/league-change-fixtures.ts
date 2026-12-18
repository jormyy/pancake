// Read from a local database: the version a no-swap rookie draft start publishes. Its writes span several topics in
// one transaction, so the version's topic is 'batch' and 'draft' is one of its scope topics.
export const draftStartChange = (version: string) => ({ topic: 'version' as const, scopes: null, version, changes: [{ version, topic: 'batch', created_at: '',
    scope: { topics: ['draft', 'inventory', 'lineup', 'members', 'settings'], tables: ['draft_orders', 'draft_picks', 'drafts', 'faab_balances',
        'league_members', 'league_seasons', 'leagues', 'lineup_optimizer_settings', 'lineup_slot_templates', 'snake_draft_picks', 'waiver_priorities'] } }] })
