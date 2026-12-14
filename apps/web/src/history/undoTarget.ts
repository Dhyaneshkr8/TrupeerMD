import type { VersionSummaryDto } from '@truppermd/shared';

/**
 * Which version "Undo" should restore after a restore. `before`/`after` are the version lists (newest
 * first) around the restore. The checkpoint is the version the restore itself created, found by id so
 * that thinning old versions cannot make us pick an unrelated earlier "pre-restore". When the server
 * deduped the checkpoint (the current state already equalled the latest version) that latest version,
 * `prevHeadId`, is the target. Returns undefined when neither can be identified: no Undo is offered.
 */
export function pickUndoTarget(
  before: readonly VersionSummaryDto[],
  after: readonly VersionSummaryDto[],
): VersionSummaryDto | undefined {
  const known = new Set(before.map((v) => v.id));
  const created = after.filter((v) => !known.has(v.id));
  const prevHeadId = before[0]?.id;
  return (
    created.find((v) => v.reason === 'pre-restore') ?? (prevHeadId ? after.find((v) => v.id === prevHeadId) : undefined)
  );
}
