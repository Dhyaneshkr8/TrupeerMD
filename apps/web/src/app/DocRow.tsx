import { useRef } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Bookmark,
  BookmarkMinus,
  Copy,
  Download,
  FileArchive,
  FileText,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import type { DocumentSummary } from '@truppermd/shared';
import { api } from '../api/client.ts';
import { useTabs } from '../state/tabs.ts';
import { useUi } from '../state/store.ts';
import { RenameField } from './RenameField.tsx';
import { refreshBookmarks, refreshDocumentsAndBookmarks } from './queries.ts';
import { navigate } from './router.ts';

/** One document in the sidebar (Files list and Bookmarks tree share it). */
export function DocRow({
  doc,
  activeId,
  bookmarked,
  nested = false,
}: {
  doc: DocumentSummary;
  activeId: string | null;
  bookmarked: boolean;
  nested?: boolean;
}) {
  const renaming = useUi((s) => s.renaming);
  const setRenaming = useUi((s) => s.setRenaming);
  const setBookmarkDialogFor = useUi((s) => s.setBookmarkDialogFor);
  const keepFocus = useRef(false);
  const label = doc.title || 'Untitled';

  const duplicate = async () => {
    try {
      const copy = await api.duplicateDocument(doc.id);
      await refreshDocumentsAndBookmarks();
      toast.success(`Duplicated as “${copy.title}”`);
      navigate(`/d/${copy.id}`);
    } catch (e) {
      toast.error(`Could not duplicate: ${(e as Error).message}`);
    }
  };

  const unbookmark = async () => {
    try {
      await api.removeBookmark(doc.id);
      await refreshBookmarks();
      toast(`Removed bookmark for “${label}”`);
    } catch (e) {
      toast.error(`Could not remove the bookmark: ${(e as Error).message}`);
    }
  };

  const remove = async () => {
    try {
      await api.deleteDocument(doc.id);
      await refreshDocumentsAndBookmarks();
      const next = useTabs.getState().close(doc.id);
      if (doc.id === activeId) navigate(next ? `/d/${next}` : '/', true);
      toast(`Deleted “${label}”`, {
        action: {
          label: 'Undo',
          onClick: async () => {
            try {
              await api.undeleteDocument(doc.id);
              await refreshDocumentsAndBookmarks();
              navigate(`/d/${doc.id}`);
            } catch (e) {
              toast.error(`Could not undo the delete: ${(e as Error).message}`);
            }
          },
        },
      });
    } catch (e) {
      toast.error(`Could not delete: ${(e as Error).message}`);
    }
  };

  return (
    <div className={`doc-item${doc.id === activeId ? ' is-active' : ''}`} data-testid="doc-row">
      {renaming?.id === doc.id && renaming.origin === 'sidebar' ? (
        <div className="doc-rename">
          <FileText size={15} aria-hidden="true" />
          <RenameField id={doc.id} current={doc.title} onDone={() => setRenaming(null)} />
        </div>
      ) : (
        <a
          href={`/d/${doc.id}`}
          onDoubleClick={(e) => {
            e.preventDefault();
            setRenaming({ id: doc.id, origin: 'sidebar' });
          }}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            navigate(`/d/${doc.id}`);
          }}
          aria-current={doc.id === activeId ? 'page' : undefined}
        >
          <FileText size={15} aria-hidden="true" />
          <span className="doc-title">{doc.title || 'Untitled'}</span>
          {bookmarked && !nested && (
            <>
              <Bookmark size={12} className="doc-bookmarked" aria-hidden="true" fill="currentColor" />
              <span className="sr-only">Bookmarked</span>
            </>
          )}
        </a>
      )}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button className="doc-more" aria-label={`More actions for ${label}`}>
            <MoreHorizontal size={15} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="menu"
            sideOffset={4}
            align="start"
            onCloseAutoFocus={(e) => {
              if (!keepFocus.current) return;
              keepFocus.current = false;
              e.preventDefault();
            }}
          >
            <DropdownMenu.Item className="menu-item" onSelect={() => void duplicate()}>
              <Copy size={14} /> Duplicate
            </DropdownMenu.Item>
            <DropdownMenu.Item className="menu-item" onSelect={() => setBookmarkDialogFor(doc.id)}>
              <Bookmark size={14} /> {bookmarked ? 'Edit bookmark…' : 'Bookmark…'}
            </DropdownMenu.Item>
            {bookmarked && (
              <DropdownMenu.Item className="menu-item" onSelect={() => void unbookmark()}>
                <BookmarkMinus size={14} /> Remove bookmark
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Separator className="menu-sep" />
            <DropdownMenu.Item className="menu-item" asChild>
              <a href={api.exportUrl(doc.id, 'md')} download>
                <Download size={14} /> Download Markdown
              </a>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="menu-item" asChild>
              <a href={api.exportUrl(doc.id, 'zip')} download>
                <FileArchive size={14} /> Download with images (.zip)
              </a>
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="menu-sep" />
            <DropdownMenu.Item
              className="menu-item"
              onSelect={() => {
                keepFocus.current = true;
                setRenaming({ id: doc.id, origin: 'sidebar' });
              }}
            >
              <Pencil size={14} /> Rename
            </DropdownMenu.Item>
            <DropdownMenu.Item className="menu-item danger" onSelect={() => void remove()}>
              <Trash2 size={14} /> Delete
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}
