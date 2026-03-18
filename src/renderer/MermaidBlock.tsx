import React, { useEffect, useRef, useState, useCallback } from 'react';
import mermaid from 'mermaid';

mermaid.initialize({
  startOnLoad: false,
  theme: 'dark',
  themeVariables: {
    darkMode: true,
    background: '#1e1e2e',
    primaryColor: '#4361ee',
    primaryTextColor: '#e0e0e0',
    primaryBorderColor: '#555',
    lineColor: '#888',
    secondaryColor: '#3a3a5c',
    tertiaryColor: '#2a2a4a',
    fontSize: '16px',
  },
  flowchart: { useMaxWidth: false, htmlLabels: true, curve: 'basis', padding: 20, nodeSpacing: 50, rankSpacing: 60, defaultRenderer: 'dagre-wrapper' },
  sequence: { useMaxWidth: false, actorFontSize: 16, messageFontSize: 15 },
  fontFamily: 'Inter, system-ui, sans-serif',
  fontSize: 16,
});

let mermaidCounter = 0;

/**
 * Copy the rendered Mermaid diagram as a high-res PNG image to the clipboard.
 *
 * Mermaid with htmlLabels uses <foreignObject> in SVGs, which taints canvas
 * and makes toDataURL/toBlob throw SecurityError. So we use Electron's
 * offscreen BrowserWindow via IPC to render the SVG at high DPI and capture it.
 */
async function copySvgAsPng(svgString: string, scale = 3): Promise<void> {
  const result = await (window as any).api.copySvgToClipboard(svgString, scale);
  console.log('copySvgToClipboard result:', result);
  if (!result?.success) {
    throw new Error('Copy failed — image may be empty');
  }
}

/**
 * Get the live SVG string from the DOM container.
 * This is more reliable than the string from mermaid.render() because the DOM
 * contains the fully-rendered content (dagre-wrapper nodes, foreignObject labels, etc.)
 * which may not be present in the initial render string.
 */
function getLiveSvgFromContainer(container: HTMLElement): string | null {
  const svgEl = container.querySelector('svg');
  if (!svgEl) return null;

  // Clone the SVG so we don't modify the live DOM
  const clone = svgEl.cloneNode(true) as SVGSVGElement;

  // Ensure the SVG has explicit pixel dimensions (not %) for offscreen rendering
  const bbox = svgEl.getBBox();
  const width = Math.ceil(bbox.x + bbox.width + 20);
  const height = Math.ceil(bbox.y + bbox.height + 20);

  // If the SVG has width="100%" or no explicit pixel width, set it
  const currentWidth = clone.getAttribute('width');
  if (!currentWidth || currentWidth.includes('%') || parseFloat(currentWidth) < 10) {
    clone.setAttribute('width', `${width}`);
    clone.setAttribute('height', `${height}`);
  }

  // Ensure there's a viewBox if there isn't one
  if (!clone.getAttribute('viewBox')) {
    clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
  }

  // Add xmlns if missing (needed for standalone SVG rendering)
  if (!clone.getAttribute('xmlns')) {
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }
  if (!clone.getAttribute('xmlns:xlink')) {
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  }
  // Ensure xmlns:xhtml for foreignObject content
  if (!clone.getAttribute('xmlns:xhtml')) {
    clone.setAttribute('xmlns:fo', 'http://www.w3.org/1999/xhtml');
  }

  return clone.outerHTML;
}

export default function MermaidBlock({ code }: { code: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const diagramRef = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [fullscreen, setFullscreen] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'done' | 'error'>('idle');
  const idRef = useRef(`mermaid-${Date.now()}-${mermaidCounter++}`);

  useEffect(() => {
    let cancelled = false;

    async function render() {
      try {
        const { svg: rendered } = await mermaid.render(idRef.current, code.trim());
        if (!cancelled) {
          setSvg(rendered);
          setError('');
        }
      } catch (err: any) {
        if (!cancelled) {
          setError(err?.message || 'Failed to render diagram');
          setSvg('');
        }
        // Mermaid leaves error elements in the DOM — clean up
        const errorEl = document.getElementById('d' + idRef.current);
        if (errorEl) errorEl.remove();
      }
    }

    render();
    return () => { cancelled = true; };
  }, [code]);

  // Close fullscreen on Escape key
  useEffect(() => {
    if (!fullscreen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [fullscreen]);

  const handleCopyImage = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    setCopyState('copying');
    try {
      // Grab the live SVG from the DOM — much more reliable than the state string
      // because the DOM has the fully-rendered content with dagre nodes
      const sourceContainer = diagramRef.current || containerRef.current;
      let svgToExport = svg; // fallback to state

      if (sourceContainer) {
        const liveSvg = getLiveSvgFromContainer(sourceContainer);
        if (liveSvg) {
          console.log('Using live SVG from DOM, length:', liveSvg.length);
          svgToExport = liveSvg;
        } else {
          console.warn('Could not get live SVG, falling back to state string');
        }
      }

      await copySvgAsPng(svgToExport, 3); // 3x scale for crisp pasting
      setCopyState('done');
      setTimeout(() => setCopyState('idle'), 2000);
    } catch (err) {
      console.error('Failed to copy image:', err);
      setCopyState('error');
      setTimeout(() => setCopyState('idle'), 2000);
    }
  }, [svg]);

  const handleClick = useCallback(() => {
    setFullscreen(true);
  }, []);

  const handleCloseFullscreen = useCallback(() => {
    setFullscreen(false);
  }, []);

  if (error) {
    return (
      <div className="mermaid-error">
        <div className="mermaid-error-label">⚠️ Mermaid syntax error</div>
        <pre>{error}</pre>
        <pre className="mermaid-source">{code}</pre>
      </div>
    );
  }

  if (!svg) {
    return <div className="mermaid-loading">Rendering diagram...</div>;
  }

  return (
    <>
      {/* Inline diagram */}
      <div
        className="mermaid-container"
        ref={containerRef}
        onClick={handleClick}
        title="Click to fullscreen"
      >
        <div className="mermaid-toolbar">
          <button
            className="mermaid-btn"
            onClick={handleCopyImage}
            title="Copy as image"
          >
            {copyState === 'copying' ? '⏳' : copyState === 'done' ? '✅' : copyState === 'error' ? '❌' : '📋'}
          </button>
          <button
            className="mermaid-btn"
            onClick={(e) => { e.stopPropagation(); setFullscreen(true); }}
            title="Fullscreen"
          >
            ⛶
          </button>
        </div>
        <div
          className="mermaid-diagram"
          ref={diagramRef}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      </div>

      {/* Fullscreen modal */}
      {fullscreen && (
        <div className="mermaid-fullscreen-overlay" onClick={handleCloseFullscreen}>
          <div className="mermaid-fullscreen-toolbar">
            <button
              className="mermaid-fullscreen-btn"
              onClick={handleCopyImage}
              title="Copy as high-res image"
            >
              {copyState === 'copying' ? '⏳ Copying...' : copyState === 'done' ? '✅ Copied!' : copyState === 'error' ? '❌ Failed' : '📋 Copy Image'}
            </button>
            <button
              className="mermaid-fullscreen-btn"
              onClick={handleCloseFullscreen}
              title="Close (Esc)"
            >
              ✕ Close
            </button>
          </div>
          <div
            className="mermaid-fullscreen-content"
            onClick={(e) => e.stopPropagation()}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      )}
    </>
  );
}
