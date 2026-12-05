export function requireBaselineProof(proof, { name, fixturesSha256, snapshotDumpSha256 }) {
  if (!proof) throw new Error(`Run segment ${name} without a mutation before using it as an oracle`)
  if (proof.passed !== true || proof.baseline !== true) throw new Error(`Segment ${name} baseline has not passed`)
  if (proof.fixturesSha256 !== fixturesSha256 || proof.snapshotDumpSha256 !== snapshotDumpSha256) {
    throw new Error(`Segment ${name} baseline belongs to different fixtures or snapshot`)
  }
}
