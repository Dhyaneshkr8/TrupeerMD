import { toast } from 'sonner';
import type { DocumentDto, VersionSummaryDto } from '@truppermd/shared';
import { api } from '../api/client.ts';
import { keys, queryClient } from '../api/queryClient.ts';
import { navigate } from '../app/router.ts';
import { useUi } from '../state/store.ts';
import { absoluteTime } from './model.ts';
import { pickUndoTarget } from './undoTarget.ts';

/** Persist pending editor changes for this document (no-op when no editor bridge is registered). */
async function flushEditor(documentId: string): Promise<void> {
  const bridge = useUi.getState().editor;
  if (bridge && bridge.documentId === documentId) {
    const rev = await bridge.flush();
    useUi.getState().setDocRev(rev);
  }
}

function applyRestoredDoc(documentId: string, doc: DocumentDto) {
  const bridge = useUi.getState().editor;
  // Only the document the editor currently shows owns `docRev`: the Undo toast can fire after a tab switch.
  if (bridge && bridge.documentId === documentId) {
    bridge.reload(doc.markdown, doc.rev);
    useUi.getState().setDocRev(doc.rev);
  }
  queryClient.setQueryData(keys.document(documentId), doc);
  void queryClient.invalidateQueries({ queryKey: keys.versions(documentId) });
  void queryClient.invalidateQueries({ queryKey: keys.documents });
  // Image edit revisions were appended by the restore; every image block must refetch.
  void queryClient.invalidateQueries({ queryKey: ['image'] });
}

/**
 * Figma-style restore: flush → server snapshots current as 'pre-restore' → old state becomes head.
 * The toast's Undo restores that pre-restore checkpoint.
 */
export async function restoreVersion(
  documentId: string,
  version: VersionSummaryDto,
  opts: { undoable?: boolean } = {},
) {
  const undoable = opts.undoable ?? true;
  await flushEditor(documentId);
  const before = await api.listVersions(documentId);
  const doc = await api.restoreVersion(version.id);
  applyRestoredDoc(documentId, doc);
  if (!undoable) {
    toast.success('Restore undone');
    return doc;
  }
  let undoTarget: VersionSummaryDto | undefined;
  try {
    undoTarget = pickUndoTarget(before, await api.listVersions(documentId));
  } catch {
    undoTarget = undefined;
  }
  toast.success(`Restored version from ${absoluteTime(version.createdAt)}`, {
    action: undoTarget
      ? {
          label: 'Undo',
          onClick: () => {
            void restoreVersion(documentId, undoTarget, { undoable: false }).catch((e: Error) =>
              toast.error(`Could not undo: ${e.message}`),
            );
          },
        }
      : undefined,
  });
  return doc;
}

export async function copyVersion(documentId: string, version: VersionSummaryDto) {
  const copy = await api.copyDocument(documentId, version.id);
  await queryClient.invalidateQueries({ queryKey: keys.documents });
  useUi.getState().setHistoryOpen(false);
  navigate(`/d/${copy.id}`);
  toast.success(`Created “${copy.title}”`, {
    description: `Copy of the version from ${absoluteTime(version.createdAt)}`,
  });
  return copy;
}

export async function nameCurrentVersion(documentId: string, label: string, description?: string) {
  await flushEditor(documentId);
  const v = await api.createVersion(documentId, label, description || undefined);
  await queryClient.invalidateQueries({ queryKey: keys.versions(documentId) });
  return v;
}

export async function renameVersion(documentId: string, versionId: string, label: string | null) {
  const v = await api.labelVersion(versionId, label);
  await queryClient.invalidateQueries({ queryKey: keys.versions(documentId) });
  queryClient.removeQueries({ queryKey: keys.version(versionId) });
  return v;
}
