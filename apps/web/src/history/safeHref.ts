const SAFE_HREF = /^(https?:|mailto:|#|\/(?!\/))/i;

/** Links in a version preview: only http(s), mailto, in-page anchors and same-site paths are clickable. */
export function safeHref(url: string): string | undefined {
  return SAFE_HREF.test(url.trim()) ? url : undefined;
}
