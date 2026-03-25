/**
 * Global DOM-level interceptor for local file links.
 * Captures clicks on <a> tags with file:// or open-file:// hrefs
 * at the document level (capture phase) and opens them via IPC
 * instead of browser navigation.
 * 
 * Import this file early in the renderer entry point (main.tsx).
 */

document.addEventListener('click', (e: MouseEvent) => {
  const target = e.target as HTMLElement;
  // Walk up the DOM tree to find an <a> ancestor
  const anchor = target.closest('a') as HTMLAnchorElement | null;
  if (!anchor) return;

  const href = anchor.getAttribute('href') || '';
  
  // Handle open-file:// custom protocol links
  if (href.startsWith('open-file://')) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const filePath = decodeURIComponent(href.replace('open-file://', ''));
    console.log('[file-link-handler] Opening file (open-file://):', filePath);
    (window as any).api?.openFilePath(filePath).then((r: any) => {
      if (r && !r.success) console.warn('[file-link-handler] Failed:', r.error);
    }).catch((err: any) => {
      console.error('[file-link-handler] IPC error:', err);
    });
    return;
  }

  // Handle file:// protocol links
  if (href.startsWith('file://') || href.startsWith('file:///')) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    try {
      const filePath = decodeURIComponent(new URL(href).pathname);
      console.log('[file-link-handler] Opening file (file://):', filePath);
      (window as any).api?.openFilePath(filePath).then((r: any) => {
        if (r && !r.success) console.warn('[file-link-handler] Failed:', r.error);
      }).catch((err: any) => {
        console.error('[file-link-handler] IPC error:', err);
      });
    } catch (err) {
      console.error('[file-link-handler] URL parse error:', err, 'href:', href);
    }
    return;
  }
}, true); // <-- capture phase = fires BEFORE React synthetic events and bubble handlers
