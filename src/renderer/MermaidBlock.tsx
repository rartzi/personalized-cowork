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
 * Copy SVG as high-res PNG to clipboard using Canvas
 */
async function copySvgAsPng(svgString: string, scale = 3): Promise<void> {
  return new Promise((resolve, reject) => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgString, 'image/svg+xml');
    const svgEl = doc.querySelector('svg');
    if (!svgEl) return reject(new Error('No SVG found'));

    // Get actual dimensions from the SVG
    const viewBox = svgEl.getAttribute('viewBox');
    let width = parseFloat(svgEl.getAttribute('width') || '800');
    let height = parseFloat(svgEl.getAttribute('height') || '600');

    if (viewBox) {
      const parts = viewBox.split(/\s+|,/).map(Number);
      if (parts.length === 4) {
        width = parts[2];
        height = parts[3];
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return reject(new Error('No canvas context'));

    // Dark background
    ctx.fillStyle = '#1e1e2e';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const img = new Image();
    const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);

    img.onload = async () => {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      try {
        canvas.toBlob(async (blob) => {
          if (!blob) return reject(new Error('Canvas toBlob failed'));
          await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': blob })
          ]);
          resolve();
        }, 'image/png');
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load SVG as image'));
    };
    img.src = url;
  });
}

export default function MermaidBlock({ code }: { code: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyType, setCopyType] = useState<'svg' | 'png' | ''>('');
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

  const handleCopySvg = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(svg);
      setCopied(true);
      setCopyType('svg');
      setTimeout(() => { setCopied(false); setCopyType(''); }, 2000);
    } catch (err) {
      console.error('Failed to copy SVG:', err);
    }
  }, [svg]);

  const handleCopyPng = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await copySvgAsPng(svg, 3); // 3x scale for high-DPI
      setCopied(true);
      setCopyType('png');
      setTimeout(() => { setCopied(false); setCopyType(''); }, 2000);
    } catch (err) {
      console.error('Failed to copy PNG:', err);
      // Fallback to SVG copy
      await navigator.clipboard.writeText(svg);
      setCopied(true);
      setCopyType('svg');
      setTimeout(() => { setCopied(false); setCopyType(''); }, 2000);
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
            onClick={handleCopyPng}
            title="Copy as PNG (high-res)"
          >
            {copied && copyType === 'png' ? '✓' : '🖼️'}
          </button>
          <button
            className="mermaid-btn"
            onClick={handleCopySvg}
            title="Copy SVG to clipboard"
          >
            {copied && copyType === 'svg' ? '✓' : '📋'}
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
              onClick={handleCopyPng}
              title="Copy as high-res PNG"
            >
              {copied && copyType === 'png' ? '✓ Copied PNG' : '🖼️ Copy PNG'}
            </button>
            <button
              className="mermaid-fullscreen-btn"
              onClick={handleCopySvg}
              title="Copy SVG code"
            >
              {copied && copyType === 'svg' ? '✓ Copied SVG' : '📋 Copy SVG'}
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
