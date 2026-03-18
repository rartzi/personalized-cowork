import React, { useState, useRef, useCallback, useEffect } from 'react';

interface VoiceInputProps {
  onTranscript: (text: string) => void;
  onAutoSend?: (text: string) => void;
  onInterimTranscript?: (text: string) => void;
  disabled?: boolean;
}

/** Minimum recording duration in ms to avoid corrupt/empty webm files */
const MIN_CHUNK_MS = 600;

/** Silence threshold — RMS level below this = silence (0–1 range, lower = more sensitive) */
const SILENCE_THRESHOLD = 0.01;

/** How long silence must last before auto-sending a chunk (ms) */
const SILENCE_DURATION_MS = 1500;

/** How often to check audio levels (ms) */
const LEVEL_CHECK_INTERVAL_MS = 100;

export default function VoiceInput({ onTranscript, onAutoSend, onInterimTranscript, disabled }: VoiceInputProps) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isAvailable, setIsAvailable] = useState<boolean | null>(null);
  
  // Recording refs
  const streamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mimeTypeRef = useRef<string>('audio/webm');
  const chunkStartRef = useRef<number>(0);
  
  // Audio analysis refs for silence detection
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const silenceStartRef = useRef<number | null>(null);
  const levelCheckIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hasSpokenRef = useRef(false);
  
  // Continuous mode flag
  const isRecordingRef = useRef(false);
  // Prevent overlapping harvest operations
  const isHarvestingRef = useRef(false);
  // Whether the current stop is a harvest (auto-send) vs manual stop
  const isAutoHarvestRef = useRef(false);
  // Whether TTS is currently playing (mic should be muted)
  const isTtsMutedRef = useRef(false);

  useEffect(() => {
    window.api.voiceCheckAvailable().then((available) => {
      console.log('[VoiceInput] Whisper available:', available);
      setIsAvailable(available);
    }).catch((err) => {
      console.error('[VoiceInput] Whisper check error:', err);
      setIsAvailable(false);
    });
  }, []);

  /** Calculate RMS audio level from analyser */
  const getRMSLevel = useCallback((): number => {
    if (!analyserRef.current) return 0;
    const dataArray = new Uint8Array(analyserRef.current.fftSize);
    analyserRef.current.getByteTimeDomainData(dataArray);
    let sum = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const normalized = (dataArray[i] - 128) / 128;
      sum += normalized * normalized;
    }
    return Math.sqrt(sum / dataArray.length);
  }, []);

  /** Transcribe a blob and either auto-send or set as transcript */
  const transcribeBlob = useCallback(async (blob: Blob, autoSend: boolean) => {
    if (blob.size < 1000) {
      console.log('[VoiceInput] Blob too small, ignoring');
      return;
    }

    setIsTranscribing(true);
    if (onInterimTranscript) onInterimTranscript('Transcribing...');

    try {
      const arrayBuffer = await blob.arrayBuffer();
      const uint8Array = new Uint8Array(arrayBuffer);
      console.log(`[VoiceInput] Sending ${uint8Array.length} bytes for transcription...`);

      const result = await window.api.voiceTranscribe(uint8Array.buffer, blob.type || 'audio/webm');
      console.log('[VoiceInput] Transcription result:', result);

      if (result.success && result.text) {
        const cleaned = result.text
          .replace(/\[BLANK_AUDIO\]/g, '')
          .replace(/\(.*?\)/g, '')       // Remove Whisper annotations like (chuckling), (laughing), etc.
          .replace(/\[.*?\]/g, '')        // Remove any remaining bracket annotations
          .replace(/\s+/g, ' ')           // Normalize whitespace
          .trim();
        if (cleaned && cleaned.length > 1) {  // Must be more than a single character
          if (autoSend && onAutoSend) {
            console.log('[VoiceInput] Auto-sending transcript');
            onAutoSend(cleaned);
          } else {
            onTranscript(cleaned);
          }
        }
      } else if (result.error) {
        console.error('[VoiceInput] Transcription error:', result.error);
      }
    } catch (err) {
      console.error('[VoiceInput] Transcription failed:', err);
    } finally {
      setIsTranscribing(false);
      if (onInterimTranscript) onInterimTranscript('');
    }
  }, [onTranscript, onAutoSend, onInterimTranscript]);

  /** Create and start a new MediaRecorder on the existing stream */
  const startNewRecorder = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;
    
    const mimeType = mimeTypeRef.current;
    const recorder = new MediaRecorder(stream, { mimeType });
    
    // Collect data into a complete blob when stopped
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) {
        chunks.push(e.data);
      }
    };
    
    recorder.onstop = async () => {
      const blob = new Blob(chunks, { type: mimeType });
      const chunkDuration = Date.now() - chunkStartRef.current;
      const autoHarvest = isAutoHarvestRef.current;
      
      console.log(`[VoiceInput] Recorder stopped: ${blob.size} bytes, ${chunkDuration}ms, autoHarvest=${autoHarvest}`);
      
      if (chunkDuration >= MIN_CHUNK_MS && blob.size >= 1000) {
        // Transcribe — auto-send if this was a silence-triggered harvest
        await transcribeBlob(blob, autoHarvest);
      }
      
      // If still in continuous mode, start a fresh recorder for the next phrase
      if (isRecordingRef.current && autoHarvest) {
        chunkStartRef.current = Date.now();
        hasSpokenRef.current = false;
        silenceStartRef.current = null;
        isHarvestingRef.current = false;
        startNewRecorder();
        console.log('[VoiceInput] New recording segment started');
      } else {
        isHarvestingRef.current = false;
      }
    };
    
    mediaRecorderRef.current = recorder;
    chunkStartRef.current = Date.now();
    // Start WITHOUT timeslice — produces a complete, valid webm on stop()
    recorder.start();
    console.log('[VoiceInput] MediaRecorder started (no timeslice)');
  }, [transcribeBlob]);

  /** Clean up everything */
  const cleanupAll = useCallback(() => {
    if (levelCheckIntervalRef.current) {
      clearInterval(levelCheckIntervalRef.current);
      levelCheckIntervalRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    analyserRef.current = null;
    silenceStartRef.current = null;
    hasSpokenRef.current = false;
    isHarvestingRef.current = false;
    
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  /** Stop recording — user clicked mic button to turn off */
  const stopRecording = useCallback(() => {
    console.log('[VoiceInput] Manual stop — turning off mic');
    isRecordingRef.current = false;
    isAutoHarvestRef.current = false; // Manual stop → don't auto-send
    
    // Stop the interval first
    if (levelCheckIntervalRef.current) {
      clearInterval(levelCheckIntervalRef.current);
      levelCheckIntervalRef.current = null;
    }
    
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      // Stop will trigger onstop → transcribe remaining audio (with autoSend=false)
      recorder.stop();
    }
    
    // Clean up audio analysis (but NOT the stream — let onstop finish first)
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    analyserRef.current = null;
    
    // Release the mic stream after a delay to let onstop process
    const stream = streamRef.current;
    streamRef.current = null;
    setTimeout(() => {
      if (stream) stream.getTracks().forEach((t) => t.stop());
    }, 500);
    
    setIsRecording(false);
  }, []);

  /** Start recording — continuous mode */
  const startRecording = useCallback(async () => {
    try {
      console.log('[VoiceInput] Starting continuous recording mode...');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      console.log('[VoiceInput] Got microphone stream');

      // Set up audio analysis
      const audioContext = new AudioContext();
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      audioContextRef.current = audioContext;
      analyserRef.current = analyser;
      silenceStartRef.current = null;
      hasSpokenRef.current = false;

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      mimeTypeRef.current = mimeType;
      console.log('[VoiceInput] Using MIME type:', mimeType);

      isRecordingRef.current = true;
      setIsRecording(true);
      
      // Start the first recorder
      startNewRecorder();
      
      console.log('[VoiceInput] Continuous recording started — mic stays on until you click again');

      // Silence detection loop
      levelCheckIntervalRef.current = setInterval(() => {
        if (!isRecordingRef.current) return;
        if (isHarvestingRef.current) return; // Don't trigger while already harvesting
        if (isTtsMutedRef.current) return; // Don't detect silence while TTS is playing
        
        const level = getRMSLevel();
        const now = Date.now();

        if (level > SILENCE_THRESHOLD) {
          // Sound detected
          hasSpokenRef.current = true;
          silenceStartRef.current = null;
        } else if (hasSpokenRef.current) {
          // Silence after speech
          if (silenceStartRef.current === null) {
            silenceStartRef.current = now;
          } else if (now - silenceStartRef.current >= SILENCE_DURATION_MS) {
            const chunkDuration = now - chunkStartRef.current;
            if (chunkDuration >= MIN_CHUNK_MS) {
              console.log(`[VoiceInput] Silence detected — stopping recorder to harvest chunk`);
              isHarvestingRef.current = true;
              isAutoHarvestRef.current = true; // Auto-harvest → auto-send
              
              const recorder = mediaRecorderRef.current;
              if (recorder && recorder.state !== 'inactive') {
                // stop() → triggers onstop → transcribes → starts new recorder
                recorder.stop();
              }
            }
          }
        }
      }, LEVEL_CHECK_INTERVAL_MS);

    } catch (err) {
      console.error('[VoiceInput] Failed to start recording:', err);
      cleanupAll();
    }
  }, [getRMSLevel, startNewRecorder, cleanupAll]);

  const toggleRecording = useCallback(() => {
    if (isRecording) {
      stopRecording();
    } else {
      startRecording();
    }
  }, [isRecording, startRecording, stopRecording]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      isRecordingRef.current = false;
      cleanupAll();
    };
  }, [cleanupAll]);

  // Listen for TTS start/stop to mute/unmute mic (prevent feedback loop)
  useEffect(() => {
    const unsubStart = window.api.onTtsStart(() => {
      console.log('[VoiceInput] TTS started — muting mic');
      isTtsMutedRef.current = true;
      // Disable all audio tracks so the recorder captures silence
      const stream = streamRef.current;
      if (stream) {
        stream.getAudioTracks().forEach((track) => {
          track.enabled = false;
        });
      }
    });

    const unsubStop = window.api.onTtsStop(() => {
      console.log('[VoiceInput] TTS stopped — unmuting mic');
      isTtsMutedRef.current = false;
      // Re-enable audio tracks
      const stream = streamRef.current;
      if (stream) {
        stream.getAudioTracks().forEach((track) => {
          track.enabled = true;
        });
      }
      // Reset silence detection so we don't immediately harvest stale silence
      silenceStartRef.current = null;
      hasSpokenRef.current = false;
    });

    return () => {
      unsubStart();
      unsubStop();
    };
  }, []);

  if (isAvailable !== true) return null;

  return (
    <button
      className={`voice-input-button ${isRecording ? 'recording' : ''} ${isTranscribing ? 'transcribing' : ''}`}
      onClick={toggleRecording}
      disabled={disabled || isTranscribing}
      title={isRecording ? 'Click to stop mic' : isTranscribing ? 'Transcribing...' : 'Voice input — continuous mode'}
    >
      {isRecording ? (
        <span className="voice-input-recording">
          <span className="voice-pulse"></span>
          🎙️
        </span>
      ) : isTranscribing ? (
        <span className="voice-input-transcribing">⏳</span>
      ) : (
        '🎤'
      )}
    </button>
  );
}
