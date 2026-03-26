/**
 * VoiceSelector — Modal for previewing and selecting TTS voices.
 *
 * Shows all available Chirp 3 HD voices with play/stop buttons.
 * The user can filter by gender and preview each voice before selecting.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';

declare global {
  interface Window {
    api: {
      ttsListVoices: () => Promise<{ voices: VoiceEntry[]; currentVoice: string; previewText: string }>;
      ttsPreviewVoice: (voiceId: string, text?: string) => Promise<{ success: boolean; error?: string }>;
      ttsStop: () => Promise<{ success: boolean }>;
      ttsSetVoice: (voiceId: string) => Promise<{ success: boolean; voice?: string; error?: string }>;
      [key: string]: any;
    };
  }
}

interface VoiceEntry {
  id: string;
  name: string;
  gender: 'male' | 'female';
  description: string;
}

interface VoiceSelectorProps {
  onClose: () => void;
}

export default function VoiceSelector({ onClose }: VoiceSelectorProps) {
  const [voices, setVoices] = useState<VoiceEntry[]>([]);
  const [currentVoice, setCurrentVoice] = useState('');
  const [previewText, setPreviewText] = useState('');
  const [filter, setFilter] = useState<'all' | 'male' | 'female'>('all');
  const [playingVoice, setPlayingVoice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);

  // Load voices on mount
  useEffect(() => {
    window.api.ttsListVoices().then((data) => {
      setVoices(data.voices);
      setCurrentVoice(data.currentVoice);
      setPreviewText(data.previewText);
      setLoading(false);
    }).catch((err) => {
      console.error('Failed to load voices:', err);
      setLoading(false);
    });
  }, []);

  // Close on Escape key
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  // Close on backdrop click
  const handleBackdropClick = useCallback((e: React.MouseEvent) => {
    if (e.target === modalRef.current) {
      window.api.ttsStop();
      onClose();
    }
  }, [onClose]);

  const handlePreview = useCallback(async (voiceId: string) => {
    if (playingVoice === voiceId) {
      // Stop currently playing
      await window.api.ttsStop();
      setPlayingVoice(null);
      return;
    }

    setPlayingVoice(voiceId);
    const result = await window.api.ttsPreviewVoice(voiceId, previewText);
    // Audio finished playing (or failed)
    setPlayingVoice(null);
    if (!result.success) {
      console.error('Preview failed:', result.error);
    }
  }, [playingVoice, previewText]);

  const handleSelect = useCallback(async (voiceId: string) => {
    setSaving(true);
    await window.api.ttsStop();
    const result = await window.api.ttsSetVoice(voiceId);
    if (result.success) {
      setCurrentVoice(voiceId);
    }
    setSaving(false);
  }, []);

  const filteredVoices = voices.filter(v => filter === 'all' || v.gender === filter);

  return (
    <div className="voice-selector-backdrop" ref={modalRef} onClick={handleBackdropClick}>
      <div className="voice-selector-modal">
        <div className="voice-selector-header">
          <h2>🎙️ Select Voice</h2>
          <button className="voice-selector-close" onClick={() => { window.api.ttsStop(); onClose(); }}>✕</button>
        </div>

        {/* Gender filter tabs */}
        <div className="voice-selector-filters">
          {(['all', 'male', 'female'] as const).map(f => (
            <button
              key={f}
              className={`voice-filter-btn ${filter === f ? 'active' : ''}`}
              onClick={() => setFilter(f)}
            >
              {f === 'all' ? '👥 All' : f === 'male' ? '👨 Male' : '👩 Female'}
            </button>
          ))}
        </div>

        {/* Voice list */}
        <div className="voice-selector-list">
          {loading ? (
            <div className="voice-selector-loading">Loading voices...</div>
          ) : (
            filteredVoices.map(voice => {
              const isSelected = voice.id === currentVoice;
              const isPlaying = playingVoice === voice.id;
              return (
                <div
                  key={voice.id}
                  className={`voice-selector-item ${isSelected ? 'selected' : ''}`}
                >
                  <div className="voice-item-info">
                    <span className="voice-item-name">
                      {voice.name}
                      {isSelected && <span className="voice-item-badge">✓ Active</span>}
                    </span>
                    <span className="voice-item-desc">{voice.description}</span>
                  </div>
                  <div className="voice-item-actions">
                    <button
                      className={`voice-preview-btn ${isPlaying ? 'playing' : ''}`}
                      onClick={() => handlePreview(voice.id)}
                      title={isPlaying ? 'Stop preview' : 'Preview voice'}
                    >
                      {isPlaying ? '⏹' : '▶'}
                    </button>
                    <button
                      className={`voice-select-btn ${isSelected ? 'active' : ''}`}
                      onClick={() => handleSelect(voice.id)}
                      disabled={isSelected || saving}
                      title={isSelected ? 'Currently active' : 'Set as active voice'}
                    >
                      {isSelected ? 'Active' : 'Select'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="voice-selector-footer">
          <span className="voice-selector-hint">
            Click ▶ to preview, then Select to make it your voice
          </span>
        </div>
      </div>
    </div>
  );
}
