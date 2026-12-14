import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Bookmark, Check, Folder, FolderPlus, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../api/client.ts';
import { keys } from '../api/queryClient.ts';
import { Button } from '../ui/Button.tsx';
import { useUi } from '../state/store.ts';
import { refreshBookmarks } from './queries.ts';

/** “Bookmark…”: pick a group (or none) for a document, or make a new group on the spot. */
export function BookmarkDialog() {
  const docId = useUi((s) => s.bookmarkDialogFor);
  const close = () => useUi.getState().setBookmarkDialogFor(null);
  // The dialog opens from a menu item that unmounts with its menu, so Radix has nothing to return
  // focus to: send it back to that document's "⋯" button instead of the page body.
  const last = useRef<string | null>(null);
  if (docId) last.current = docId;
  return (
    <Dialog.Root open={!!docId} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content
          className="dialog bookmark-dialog"
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            const row = document.querySelector(`.doc-item a[href="/d/${last.current}"]`)?.closest('.doc-item');
            row?.querySelector<HTMLElement>('.doc-more')?.focus();
          }}
        >
          {docId && <Body docId={docId} onClose={close} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Body({ docId, onClose }: { docId: string; onClose: () => void }) {
  const docs = useQuery({ queryKey: keys.documents, queryFn: api.listDocuments });
  const marks = useQuery({ queryKey: keys.bookmarks, queryFn: api.listBookmarks });
  const title = docs.data?.find((d) => d.id === docId)?.title;
  const current = marks.data?.bookmarks.find((b) => b.documentId === docId);
  const [selected, setSelected] = useState<string | null | undefined>(undefined);
  const [newName, setNewName] = useState('');
  const choice = selected === undefined ? (current ? current.groupId : null) : selected;

  useEffect(() => setSelected(undefined), [docId]);

  const addGroup = useMutation({
    mutationFn: (name: string) => api.createBookmarkGroup(name),
    onSuccess: async (g) => {
      await refreshBookmarks();
      setSelected(g.id);
      setNewName('');
    },
    onError: (e) => toast.error(`Could not create the group: ${(e as Error).message}`),
  });

  const save = useMutation({
    mutationFn: () => api.setBookmark(docId, choice),
    onSuccess: async () => {
      await refreshBookmarks();
      const g = marks.data?.groups.find((x) => x.id === choice);
      toast.success(g ? `Bookmarked in “${g.name}”` : 'Bookmarked');
      onClose();
    },
    onError: (e) => toast.error(`Could not bookmark: ${(e as Error).message}`),
  });

  const commitNew = () => {
    const name = newName.trim();
    if (name && !addGroup.isPending) addGroup.mutate(name);
  };

  return (
    <>
      <div className="dialog-head">
        <Dialog.Title>{current ? 'Edit bookmark' : 'Bookmark'}</Dialog.Title>
        <Dialog.Close className="icon-btn" aria-label="Close">
          <X size={16} />
        </Dialog.Close>
      </div>
      <p className="bookmark-doc">{title || 'Untitled'}</p>
      <div className="bookmark-options" role="radiogroup" aria-label="Group">
        <Option
          selected={choice === null}
          onClick={() => setSelected(null)}
          icon={<Bookmark size={15} />}
          label="No group"
          hint="Top level of Bookmarks"
        />
        {marks.data?.groups.map((g) => (
          <Option
            key={g.id}
            selected={choice === g.id}
            onClick={() => setSelected(g.id)}
            icon={<Folder size={15} />}
            label={g.name}
          />
        ))}
      </div>
      <form
        className="bookmark-new"
        onSubmit={(e) => {
          e.preventDefault();
          commitNew();
        }}
      >
        <FolderPlus size={15} aria-hidden="true" />
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="New group…"
          maxLength={80}
          aria-label="New group name"
          data-testid="new-group-input"
        />
        <Button type="submit" size="sm" disabled={!newName.trim() || addGroup.isPending}>
          Add
        </Button>
      </form>
      <div className="dialog-actions">
        {current && (
          <Button
            variant="ghost"
            size="sm"
            onClick={async () => {
              try {
                await api.removeBookmark(docId);
                await refreshBookmarks();
                toast('Bookmark removed');
                onClose();
              } catch (e) {
                toast.error(`Could not remove the bookmark: ${(e as Error).message}`);
              }
            }}
          >
            Remove bookmark
          </Button>
        )}
        <span style={{ flex: 1 }} />
        <Button size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={() => save.mutate()}
          disabled={save.isPending}
          data-testid="bookmark-save"
        >
          {current ? 'Save' : 'Bookmark'}
        </Button>
      </div>
    </>
  );
}

function Option({
  selected,
  onClick,
  icon,
  label,
  hint,
}: {
  selected: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  hint?: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={`bookmark-option${selected ? ' is-selected' : ''}`}
      onClick={onClick}
    >
      {icon}
      <span className="bookmark-option-label">{label}</span>
      {hint && <span className="bookmark-option-hint">{hint}</span>}
      {selected && <Check size={14} aria-hidden="true" />}
    </button>
  );
}
