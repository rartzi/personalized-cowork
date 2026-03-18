import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';

// Configure pdf.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

interface PdfViewerProps {
  /** base64 data URL (data:application/pdf;base64,...) or file path */
  src: string;
  title: string;
  filePath?: string;
}

/**
 * PDF Viewer component using pdf.js.
 * Renders all pages of a PDF onto canvas elements.
 */
export default function PdfViewer({ src, title, filePath }: PdfViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [numPages, setNumPages] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function renderPdf() {
      if (!containerRef.current) return;
      setLoading(true);
      setError(null);

      try {
        // Load the PDF document
        let loadingTask;
        if (src.startsWith('data:')) {
          // Extract base64 data from data URL
          const base64 = src.split(',')[1];
          const binaryString = atob(base64);
          const bytes = new Uint8Array(binaryString.length);
          for (let i = 0; i < binaryString.length; i++) {
            bytes[i] = binaryString.charCodeAt(i);
          }
          loadingTask = pdfjsLib.getDocument({ data: bytes });
        } else {
          loadingTask = pdfjsLib.getDocument(src);
        }

        const pdf = await loadingTask.promise;
        if (cancelled) return;

        setNumPages(pdf.numPages);

        // Clear container
        const container = containerRef.current;
        if (!container) return;
        container.innerHTML = '';

        // Render each page
        const containerWidth = container.clientWidth - 32; // 16px padding each side

        for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
          const page = await pdf.getPage(pageNum);
          if (cancelled) return;

          // Scale to fit container width
          const viewport = page.getViewport({ scale: 1 });
          const scale = containerWidth / viewport.width;
          const scaledViewport = page.getViewport({ scale });

          // Create canvas for this page
          const canvas = document.createElement('canvas');
          canvas.className = 'pdf-page-canvas';
          canvas.width = scaledViewport.width * window.devicePixelRatio;
          canvas.height = scaledViewport.height * window.devicePixelRatio;
          canvas.style.width = `${scaledViewport.width}px`;
          canvas.style.height = `${scaledViewport.height}px`;
          canvas.style.marginBottom = '12px';
          canvas.style.boxShadow = '0 1px 4px rgba(0,0,0,0.2)';
          canvas.style.borderRadius = '2px';

          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
            await page.render({
              canvasContext: ctx,
              viewport: scaledViewport,
            }).promise;
          }

          if (cancelled) return;
          container.appendChild(canvas);
        }
      } catch (err: any) {
        if (!cancelled) {
          console.error('[PdfViewer] Error rendering PDF:', err);
          setError(err?.message || 'Failed to render PDF');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    renderPdf();

    return () => {
      cancelled = true;
    };
  }, [src]);

  return (
    <>
      <div className="editor-header">
        <span className="editor-title-label" title={filePath}>{title}</span>
        {numPages > 0 && <span className="pdf-page-count">{numPages} page{numPages !== 1 ? 's' : ''}</span>}
      </div>
      {loading && (
        <div className="pdf-loading">Loading PDF…</div>
      )}
      {error && (
        <div className="pdf-error">
          <span>⚠️ {error}</span>
        </div>
      )}
      <div
        ref={containerRef}
        className="pdf-viewer-container"
      />
    </>
  );
}
