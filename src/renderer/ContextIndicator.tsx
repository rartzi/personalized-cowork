import React from 'react';

interface ContextIndicatorProps {
  percent: number;
  tokens: number;
  maxTokens: number;
}

/**
 * A small circular progress indicator showing context window usage.
 * Colour transitions: green (<50%) → yellow (50-75%) → orange (75-90%) → red (>90%).
 */
export const ContextIndicator: React.FC<ContextIndicatorProps> = ({ percent, tokens, maxTokens }) => {
  const size = 22;
  const strokeWidth = 3;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (percent / 100) * circumference;

  // Colour based on percentage
  const getColor = (pct: number): string => {
    if (pct < 50) return '#4ade80'; // green
    if (pct < 75) return '#facc15'; // yellow
    if (pct < 90) return '#fb923c'; // orange
    return '#ef4444'; // red
  };

  const color = getColor(percent);
  const tokensK = Math.round(tokens / 1000);
  const maxK = Math.round(maxTokens / 1000);

  return (
    <div
      className="context-indicator"
      title={`Context window: ~${tokensK}K / ${maxK}K tokens (${percent}%)`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {/* Background circle */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="rgba(255,255,255,0.1)"
          strokeWidth={strokeWidth}
        />
        {/* Progress arc */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: 'stroke-dashoffset 0.5s ease, stroke 0.5s ease' }}
        />
        {/* Center percentage text */}
        <text
          x={size / 2}
          y={size / 2}
          textAnchor="middle"
          dominantBaseline="central"
          fill={color}
          fontSize="7"
          fontWeight="600"
          fontFamily="inherit"
        >
          {percent}
        </text>
      </svg>
    </div>
  );
};
