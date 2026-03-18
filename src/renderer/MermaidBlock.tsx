import React, { useEffect, useRef, useState, useCallback } from 'react';
import mermaid from 'mermaid';

// Initialize mermaid — render at 2x for crisp Retina output
const MERMAID_SCALE = 2;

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
    fontSize: `${16 * MERMAID_SCALE}px`,
  },
  flowchart: { useMaxWidth: false, htmlLabels: true, curve: 'basis', padding: 20 * MERMAID_SCALE, nodeSpacing: 50 * MERMAID_SCALE, rankSpacing: 60 * MERMAID_SCALE, defaultRenderer: 'dagre-wrapper' },
  sequence: { useMaxWidth: false, actorFontSize: 16 * MERMAID_SCALE, messageFontSize: 15 * MERMAID_SCALE },
  fontFamily: 'Inter, system-ui, sans-serif',
  fontSize: 16 * MERMAID_SCALE,
});

let mermaidCounter = 0;

/**
 * Copy SVG as high-res PNG to clipboard.
 * 
 * Mermaid uses foreignObject (htmlLabels) which taints canvas when drawn via Image.
 * Workaround: render the SVG in a hidden iframe, use html2canvas-style capture,
 * or — simplest — render via an OffscreenDocument/webContents in main process.
 * 
 * Simplest approach that works: use the DOM element directly with the
 * built-in mermaid container, capture it via Electron's capturePage or
 * by temporarily creating a clean SVG without foreignObject.
 * 
 * We use a robust fallback: pass the SVG to main process for conversion.
 */
async function copySvgAsPng(svgString: string, scale = 3, containerEl?: HTMLElement | null): Promise<void> {
  // Strategy: capture the rendered DOM element using IPC to main process
  // The main process can use BrowserWindow.capturePage or offscreen rendering
  
  // First, try the direct canvas approach (works if no foreignObject / CORS issues)
  try {
    const result = await canvasCopySvg(svgString, scale);
    if (result) return;
  } catch (_) {
    // Fall through to fallback
  }

  // Fallback: use Electron IPC to render SVG in an offscreen window
  await (window as any).api.copySvgToClipboard(svgString, scale);
}

/** Direct canvas approach — works for SVGs without foreignObject */
async function canvasCopySvg(svgString: string, scale: number): Promise<boolean> {
  return new Promise((resolve) => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgString, 'image/svg+xml');
    const svgEl = doc.querySelector('svg');
    if (!svgEl) { resolve(false); return; }

    // Check if SVG has foreignObject — canvas can't render those
    if (svgEl.querySelector('foreignObject')) {
      resolve(false);
      return;
    }

    const viewBox = svgEl.getAttribute('viewBox');
    let width = parseFloat(svgEl.getAttribute('width') || '800');
    let height = parseFloat(svgEl.getAttribute('height') || '600');

    if (viewBox) {
      const parts = viewBox.split(/\s+|,/).map(Number);
      if (parts.length === 4) { width = parts[2]; height = parts[3]; }
    }

    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) { resolve(false); return; }

    ctx.fillStyle = '#1e1e2e';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const img = new Image();
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);

    img.onload = () => {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      const dataUrl = canvas.toDataURL('image/png');
      try {
        (window as any).api.copyImageToClipboard(dataUrl);
        resolve(true);
      } catch (_) {
        resolve(false);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(false); };
    img.src = url;
  });
}

export default function MermaidBlock({ code }: { code: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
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
    try {
      await copySvgAsPng(svg, 3); // 3x scale for high-DPI
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy image:', err);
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
            {copied ? '✓' : '📋'}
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
              {copied ? '✓ Copied' : '📋 Copy Image'}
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
