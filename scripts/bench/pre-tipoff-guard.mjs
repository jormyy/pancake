export function assertBaselineSource(side, hasMigration) {
  if (side === 'old' && hasMigration) {
    throw new Error('Baseline source already contains 20261014000001_pre_tipoff_lineups.sql; save the baseline before installing the pre-tipoff migration')
  }
}
