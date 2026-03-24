import React, { useState, useRef, useEffect, useCallback } from 'react';

declare global {
  interface Window {
    api: any;
  }
}

interface ContextIndicatorProps {
  percent: number;
  tokens: number;
  maxTokens: number;
  conversationId?: string;
}

interface BreakdownItem {
  chars: number;
  tokens: number;
  label: string;
}

interface BreakdownData {
  [key: string]: BreakdownItem;
}

/**
 * A small circular progress indicator showing context window usage.
 * Click to see a detailed breakdown of what's consuming context.
 * The breakdown auto-refreshes when context-usage events arrive while the popup is open.
 * Colour transitions: green (<50%) → yellow (50-75%) → orange (75-90%) → red (>90%).
 */
export const ContextIndicator: React.FC<ContextIndicatorProps> = ({ percent, tokens, maxTokens, conversationId }) => {
  const [showPopup, setShowPopup] = useState(false);
  const [breakdown, setBreakdown] = useState<BreakdownData | null>(null);
  const [total, setTotal] = useState<{ chars: number; tokens: number; maxTokens: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const popupRef = useRef<HTMLDivElement>(null);

  const size = 22;
  const strokeWidth = 3;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (percent / 100) * circumference;

  const getColor = (pct: number): string => {
    if (pct < 50) return '#4ade80';
    if (pct < 75) return '#facc15';
    if (pct < 90) return '#fb923c';
    return '#ef4444';
  };

  const color = getColor(percent);
  const tokensK = Math.round(tokens / 1000);
  const maxK = Math.round(maxTokens / 1000);

  /** Fetch breakdown data from the backend */
  const fetchBreakdown = useCallback(async () => {
    try {
      const result = await window.api.getContextBreakdown(conversationId);
      if (result.success) {
        setBreakdown(result.breakdown);
        setTotal(result.total);
      }
    } catch (err) {
      console.error('Failed to get context breakdown:', err);
    }
  }, [conversationId]);

  /** Click handler: toggle popup and fetch initial data */
  const handleClick = useCallback(async () => {
    if (showPopup) {
      setShowPopup(false);
      return;
    }
    setShowPopup(true);
    setLoading(true);
    await fetchBreakdown();
    setLoading(false);
  }, [showPopup, fetchBreakdown]);

  /**
   * Auto-refresh breakdown when context-usage events arrive while popup is open.
   * The parent's props (percent/tokens) update on these events, so we watch them.
   */
  useEffect(() => {
    if (!showPopup || loading) return;
    fetchBreakdown();
  }, [showPopup, loading, percent, tokens, fetchBreakdown]);

  // Close popup on outside click
  useEffect(() => {
    if (!showPopup) return;
    const handleOutside = (e: MouseEvent) => {
      if (popupRef.current && !popupRef.current.contains(e.target as Node)) {
        setShowPopup(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [showPopup]);

  /** Format token count as human-readable string */
  const fmtTokens = (t: number) => t >= 1000 ? `${(t / 1000).toFixed(1)}K` : String(t);

  /** Compute percentage bar width */
  const barPct = (itemTokens: number, maxTk: number) => Math.max(1, Math.min(100, (itemTokens / maxTk) * 100));

  return (
    <div className="context-indicator-wrapper" ref={popupRef}>
      <div
        className="context-indicator"
        title={`Context window: ~${tokensK}K / ${maxK}K tokens (${percent}%) — click for details`}
        onClick={handleClick}
        style={{ cursor: 'pointer' }}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <circle
            cx={size / 2} cy={size / 2} r={radius}
            fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth={strokeWidth}
          />
          <circle
            cx={size / 2} cy={size / 2} r={radius}
            fill="none" stroke={color} strokeWidth={strokeWidth}
            strokeDasharray={circumference} strokeDashoffset={offset}
            strokeLinecap="round"
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
            style={{ transition: 'stroke-dashoffset 0.5s ease, stroke 0.5s ease' }}
          />
          <text
            x={size / 2} y={size / 2}
            textAnchor="middle" dominantBaseline="central"
            fill={color} fontSize="7" fontWeight="600" fontFamily="inherit"
          >
            {percent}
          </text>
        </svg>
      </div>

      {showPopup && (
        <div className="context-breakdown-popup">
          <div className="context-breakdown-header">
            <span className="context-breakdown-title">Context Window Breakdown</span>
            <button className="context-breakdown-close" onClick={() => setShowPopup(false)}>✕</button>
          </div>

          {loading ? (
            <div className="context-breakdown-loading">Loading…</div>
          ) : breakdown && total ? (
            <>
              <div className="context-breakdown-summary">
                <span style={{ color }}>{fmtTokens(total.tokens)}</span>
                <span className="context-breakdown-sep"> / </span>
                <span>{fmtTokens(total.maxTokens)}</span>
                <span className="context-breakdown-sep"> tokens </span>
                <span className="context-breakdown-pct" style={{ color }}>({Math.round((total.tokens / total.maxTokens) * 100)}%)</span>
              </div>

              <div className="context-breakdown-bar-total">
                <div
                  className="context-breakdown-bar-fill"
                  style={{ width: `${Math.min(100, (total.tokens / total.maxTokens) * 100)}%`, background: color }}
                />
              </div>

              <div className="context-breakdown-items">
                {Object.entries(breakdown).map(([key, item]) => {
                  const itemPct = barPct(item.tokens, total.maxTokens);
                  const itemColor = item.tokens > 0 ? getColor((item.tokens / total.maxTokens) * 100 * 3) : 'rgba(255,255,255,0.2)';
                  return (
                    <div key={key} className="context-breakdown-item">
                      <div className="context-breakdown-item-header">
                        <span className="context-breakdown-item-label">{item.label}</span>
                        <span className="context-breakdown-item-tokens">{fmtTokens(item.tokens)}</span>
                      </div>
                      <div className="context-breakdown-item-bar">
                        <div
                          className="context-breakdown-item-bar-fill"
                          style={{ width: `${itemPct}%`, background: itemColor }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="context-breakdown-loading">Failed to load breakdown</div>
          )}
        </div>
      )}
    </div>
  );
};
