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
 */
function getLiveSvgFromContainer(container: HTMLElement): string | null {
  const svgEl = container.querySelector('svg');
  if (!svgEl) return null;

  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const bbox = svgEl.getBBox();
  const width = Math.ceil(bbox.x + bbox.width + 20);
  const height = Math.ceil(bbox.y + bbox.height + 20);

  const currentWidth = clone.getAttribute('width');
  if (!currentWidth || currentWidth.includes('%') || parseFloat(currentWidth) < 10) {
    clone.setAttribute('width', `${width}`);
    clone.setAttribute('height', `${height}`);
  }

  if (!clone.getAttribute('viewBox')) {
    clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
  }

  if (!clone.getAttribute('xmlns')) {
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }
  if (!clone.getAttribute('xmlns:xlink')) {
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  }
  if (!clone.getAttribute('xmlns:xhtml')) {
    clone.setAttribute('xmlns:fo', 'http://www.w3.org/1999/xhtml');
  }

  return clone.outerHTML;
}

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 5;
const ZOOM_STEP = 0.15;

export default function MermaidBlock({ code }: { code: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const diagramRef = useRef<HTMLDivElement>(null);
  const fullscreenContentRef = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [fullscreen, setFullscreen] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'done' | 'error'>('idle');
  const idRef = useRef(`mermaid-${Date.now()}-${mermaidCounter++}`);

  // Zoom & pan state for fullscreen
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const isPanning = useRef(false);
  const panStart = useRef({ x: 0, y: 0 });
  const panOffset = useRef({ x: 0, y: 0 });

  // Reset zoom/pan when entering fullscreen
  useEffect(() => {
    if (fullscreen) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      panOffset.current = { x: 0, y: 0 };
    }
  }, [fullscreen]);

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

  // Mouse wheel zoom in fullscreen
  useEffect(() => {
    if (!fullscreen) return;
    const el = fullscreenContentRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = -e.deltaY * 0.002;
      setZoom(prev => {
        const next = prev * (1 + delta * 3);
        return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
      });
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [fullscreen]);

  // Pan handlers
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (!fullscreen) return;
    isPanning.current = true;
    panStart.current = { x: e.clientX - panOffset.current.x, y: e.clientY - panOffset.current.y };
    e.preventDefault();
  }, [fullscreen]);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!isPanning.current) return;
    const newX = e.clientX - panStart.current.x;
    const newY = e.clientY - panStart.current.y;
    panOffset.current = { x: newX, y: newY };
    setPan({ x: newX, y: newY });
  }, []);

  const handleMouseUp = useCallback(() => {
    isPanning.current = false;
  }, []);

  const handleZoomIn = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setZoom(prev => Math.min(MAX_ZOOM, prev + ZOOM_STEP));
  }, []);

  const handleZoomOut = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setZoom(prev => Math.max(MIN_ZOOM, prev - ZOOM_STEP));
  }, []);

  const handleZoomReset = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setZoom(1);
    setPan({ x: 0, y: 0 });
    panOffset.current = { x: 0, y: 0 };
  }, []);

  const handleZoomFit = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    // Reset to fit view
    setZoom(1);
    setPan({ x: 0, y: 0 });
    panOffset.current = { x: 0, y: 0 };
  }, []);

  const handleCopyImage = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    setCopyState('copying');
    try {
      const sourceContainer = diagramRef.current || containerRef.current;
      let svgToExport = svg;

      if (sourceContainer) {
        const liveSvg = getLiveSvgFromContainer(sourceContainer);
        if (liveSvg) {
          console.log('Using live SVG from DOM, length:', liveSvg.length);
          svgToExport = liveSvg;
        } else {
          console.warn('Could not get live SVG, falling back to state string');
        }
      }

      await copySvgAsPng(svgToExport, 3);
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

  const zoomPercent = Math.round(zoom * 100);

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

      {/* Fullscreen modal with zoom & pan */}
      {fullscreen && (
        <div className="mermaid-fullscreen-overlay" onClick={handleCloseFullscreen}>
          <div className="mermaid-fullscreen-toolbar" onClick={(e) => e.stopPropagation()}>
            {/* Zoom controls */}
            <div className="mermaid-zoom-controls">
              <button className="mermaid-fullscreen-btn mermaid-zoom-btn" onClick={handleZoomOut} title="Zoom out (−)">−</button>
              <span className="mermaid-zoom-label">{zoomPercent}%</span>
              <button className="mermaid-fullscreen-btn mermaid-zoom-btn" onClick={handleZoomIn} title="Zoom in (+)">+</button>
              <button className="mermaid-fullscreen-btn" onClick={handleZoomReset} title="Reset zoom">↺ Reset</button>
            </div>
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
            className="mermaid-fullscreen-content mermaid-zoomable"
          >
            <div
              className="mermaid-zoom-wrapper"
              ref={fullscreenContentRef}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseUp}
              style={{
                cursor: isPanning.current ? 'grabbing' : 'grab',
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
              }}
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        </div>
      )}
    </>
  );
}
