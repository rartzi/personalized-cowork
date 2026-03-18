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
 * Copy the rendered Mermaid diagram as a PNG image to the clipboard.
 * 
 * Mermaid with htmlLabels uses <foreignObject> in SVGs, which taints canvas
 * and makes toDataURL/toBlob throw SecurityError. So we skip canvas entirely
 * and use Electron's offscreen BrowserWindow via IPC to capture the SVG.
 */
async function copySvgAsPng(svgString: string, scale = 3): Promise<void> {
  // Send SVG to main process for offscreen rendering + clipboard write
  const result = await (window as any).api.copySvgToClipboard(svgString, scale);
  console.log('copySvgToClipboard result:', result);
  if (!result?.success) {
    throw new Error('Copy failed — image may be empty');
  }
}

export default function MermaidBlock({ code }: { code: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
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
    console.log('handleCopyImage called, svg length:', svg?.length, 'svg starts with:', svg?.substring(0, 60));
    setCopyState('copying');
    try {
      await copySvgAsPng(svg, 3); // 3x scale for high-DPI
      console.log('copySvgAsPng resolved successfully');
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
