import type { ReactNode } from 'react';
import type { AlignType, Image, List, ListItem, Nodes, PhrasingContent, RootContent, Table } from 'mdast';
import { highlightToHtml } from '@truppermd/highlight';
import { imageIdFromUrl } from '@truppermd/shared';
import { ShotView } from '../components/ShotView.tsx';
import type { ImageMap } from './model.ts';
import { safeHref } from './safeHref.ts';

/**
 * Read-only mdast → React renderer for version previews. Uses the same `.doc-content` typography as
 * the editor and print. No raw HTML is ever injected: the only `dangerouslySetInnerHTML` is the
 * highlighter output, which escapes every token.
 */

export interface RenderCtx {
  images: ImageMap;
  /** Image id -> change strings (diff mode badges). */
  imageChanges?: Record<string, string[]>;
  /** Older image map for "before" thumbnails in diff mode. */
  beforeImages?: ImageMap;
}

function isImageOnlyParagraph(children: PhrasingContent[]) {
  return (
    children.length > 0 &&
    children.every((c) => c.type === 'image' || (c.type === 'text' && !c.value.trim()) || c.type === 'break')
  );
}

function containsImage(children: PhrasingContent[]): boolean {
  return children.some(
    (c) => c.type === 'image' || ('children' in c && containsImage(c.children as PhrasingContent[])),
  );
}

function Screenshot({ node, ctx }: { node: Image; ctx: RenderCtx }) {
  const id = imageIdFromUrl(node.url);
  const img = id ? ctx.images[id] : undefined;
  if (!id || !img) {
    return (
      <div className="shot-missing vp-missing" title={node.url}>
        {id ? 'Image unavailable in this version' : `External image · ${node.alt || node.url}`}
      </div>
    );
  }
  const changes = ctx.imageChanges?.[id];
  const before = changes && ctx.beforeImages?.[id];
  return (
    <div className={`vp-shot${changes ? ' is-changed' : ''}`}>
      <ShotView
        imageId={id}
        rev={img.rev}
        width={img.width}
        height={img.height}
        edits={img.edits}
        alt={node.alt ?? ''}
        displayWidth={660}
      />
      {changes && (
        <div className="vp-shot-changes">
          <span className="vp-badge">Image changed · {changes.join(' · ')}</span>
          {before && (
            <div className="vp-before">
              <span>Before</span>
              <div className="vp-before-clip">
                <ShotView
                  imageId={id}
                  rev={before.rev}
                  width={before.width}
                  height={before.height}
                  edits={before.edits}
                  alt=""
                  displayWidth={200}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function inline(nodes: PhrasingContent[], ctx: RenderCtx): ReactNode[] {
  return nodes.map((n, i) => renderInline(n, ctx, i));
}

function renderInline(n: PhrasingContent, ctx: RenderCtx, key: number): ReactNode {
  switch (n.type) {
    case 'text':
      return n.value;
    case 'emphasis':
      return <em key={key}>{inline(n.children, ctx)}</em>;
    case 'strong':
      return <strong key={key}>{inline(n.children, ctx)}</strong>;
    case 'delete':
      return <del key={key}>{inline(n.children, ctx)}</del>;
    case 'inlineCode':
      return <code key={key}>{n.value}</code>;
    case 'break':
      return <br key={key} />;
    case 'link':
      return (
        <a key={key} href={safeHref(n.url)} title={n.title ?? undefined} target="_blank" rel="noopener noreferrer">
          {inline(n.children, ctx)}
        </a>
      );
    case 'linkReference':
      return <span key={key}>{inline(n.children, ctx)}</span>;
    case 'image':
      return <Screenshot key={key} node={n} ctx={ctx} />;
    case 'imageReference':
      return (
        <span key={key} className="shot-missing vp-missing">
          Image reference · {n.alt}
        </span>
      );
    case 'html':
      // Raw HTML is shown as text, never parsed (matches the editor and sanitised print).
      return <span key={key}>{n.value}</span>;
    case 'footnoteReference':
      return <sup key={key}>[{n.label ?? n.identifier}]</sup>;
    default:
      return null;
  }
}

function ListView({ node, ctx }: { node: List; ctx: RenderCtx }) {
  const isTask = node.children.some((li) => typeof li.checked === 'boolean');
  const items = node.children.map((li, i) => <ListItemView key={i} node={li} ctx={ctx} spread={!!node.spread} />);
  return node.ordered ? (
    <ol start={node.start ?? undefined} className={isTask ? 'contains-task-list' : undefined}>
      {items}
    </ol>
  ) : (
    <ul className={isTask ? 'contains-task-list' : undefined}>{items}</ul>
  );
}

function ListItemView({ node, ctx, spread }: { node: ListItem; ctx: RenderCtx; spread: boolean }) {
  const task = typeof node.checked === 'boolean';
  const children = node.children.map((c, i) => {
    // Tight lists render paragraphs inline (like remark-rehype).
    if (c.type === 'paragraph' && !spread && !node.spread && !containsImage(c.children)) {
      return <span key={i}>{inline(c.children, ctx)}</span>;
    }
    return <Block key={i} node={c} ctx={ctx} />;
  });
  return (
    <li className={task ? 'task-list-item' : undefined}>
      {task && (
        <input
          type="checkbox"
          checked={!!node.checked}
          disabled
          readOnly
          aria-label={node.checked ? 'Done' : 'Not done'}
        />
      )}
      {children}
    </li>
  );
}

const alignOf = (a: AlignType | undefined) => (a ? { textAlign: a } : undefined);

function TableView({ node, ctx }: { node: Table; ctx: RenderCtx }) {
  const [head, ...body] = node.children;
  const align = node.align ?? [];
  return (
    <table>
      {head && (
        <thead>
          <tr>
            {head.children.map((c, i) => (
              <th key={i} style={alignOf(align[i] ?? undefined)}>
                {inline(c.children, ctx)}
              </th>
            ))}
          </tr>
        </thead>
      )}
      <tbody>
        {body.map((r, ri) => (
          <tr key={ri}>
            {r.children.map((c, i) => (
              <td key={i} style={alignOf(align[i] ?? undefined)}>
                {inline(c.children, ctx)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Block({ node, ctx }: { node: RootContent | Nodes; ctx: RenderCtx }): ReactNode {
  switch (node.type) {
    case 'heading': {
      const H = `h${node.depth}` as 'h1';
      return <H>{inline(node.children, ctx)}</H>;
    }
    case 'paragraph':
      if (isImageOnlyParagraph(node.children)) {
        return <>{node.children.filter((c) => c.type === 'image').map((c, i) => renderInline(c, ctx, i))}</>;
      }
      // <figure> cannot live inside <p>; mixed text + image paragraphs use a div with p spacing.
      return containsImage(node.children) ? (
        <div className="vp-para">{inline(node.children, ctx)}</div>
      ) : (
        <p>{inline(node.children, ctx)}</p>
      );
    case 'blockquote':
      return (
        <blockquote>
          {node.children.map((c, i) => (
            <Block key={i} node={c} ctx={ctx} />
          ))}
        </blockquote>
      );
    case 'list':
      return <ListView node={node} ctx={ctx} />;
    case 'code':
      return (
        <pre data-lang={node.lang ?? undefined}>
          <code
            className={node.lang ? `language-${node.lang}` : undefined}
            dangerouslySetInnerHTML={{ __html: highlightToHtml(node.value, node.lang) }}
          />
        </pre>
      );
    case 'table':
      return <TableView node={node} ctx={ctx} />;
    case 'thematicBreak':
      return <hr />;
    case 'html':
      return <pre className="vp-html">{node.value}</pre>;
    case 'footnoteDefinition':
      return (
        <div className="vp-footnote">
          <sup>[{node.label ?? node.identifier}]</sup>{' '}
          {node.children.map((c, i) => (
            <Block key={i} node={c} ctx={ctx} />
          ))}
        </div>
      );
    case 'definition':
      return null;
    default:
      return null;
  }
}
