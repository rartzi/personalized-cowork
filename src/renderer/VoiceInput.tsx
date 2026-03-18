import React, { useState, useRef, useCallback, useEffect } from 'react';

interface VoiceInputProps {
  onTranscript: (text: string) => void;
  onAutoSend?: (text: string) => void;
  onInterimTranscript?: (text: string) => void;
  disabled?: boolean;
}

/** Minimum recording duration in ms to avoid corrupt/empty webm files */
const MIN_RECORDING_MS = 600;

/** Silence threshold — RMS level below this = silence (0–1 range, lower = more sensitive) */
const SILENCE_THRESHOLD = 0.01;

/** How long silence must last before auto-stopping (ms) */
const SILENCE_DURATION_MS = 1500;

/** How often to check audio levels (ms) */
const LEVEL_CHECK_INTERVAL_MS = 100;

export default function VoiceInput({ onTranscript, onAutoSend, onInterimTranscript, disabled }: VoiceInputProps) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isAvailable, setIsAvailable] = useState<boolean | null>(null); // null = checking
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordingStartRef = useRef<number>(0);
  const autoSendRef = useRef(false); // true when stopped by silence detection

  // Audio analysis refs for silence detection
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const silenceStartRef = useRef<number | null>(null);
  const levelCheckIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hasSpokenRef = useRef(false); // track if user has spoken at all

  useEffect(() => {
    // Check if whisper backend is available
    window.api.voiceCheckAvailable().then((available) => {
      console.log('[VoiceInput] Whisper available:', available);
      setIsAvailable(available);
    }).catch((err) => {
      console.error('[VoiceInput] Whisper check error:', err);
      setIsAvailable(false);
    });
  }, []);

  /** Calculate RMS (root mean square) audio level from analyser */
  const getRMSLevel = useCallback((): number => {
    if (!analyserRef.current) return 0;
    const dataArray = new Uint8Array(analyserRef.current.fftSize);
    analyserRef.current.getByteTimeDomainData(dataArray);
    let sum = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const normalized = (dataArray[i] - 128) / 128; // normalize to -1..1
      sum += normalized * normalized;
    }
    return Math.sqrt(sum / dataArray.length);
  }, []);

  /** Clean up audio analysis resources */
  const cleanupAudioAnalysis = useCallback(() => {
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
  }, []);

  const stopRecording = useCallback((triggeredBySilence = false) => {
    autoSendRef.current = triggeredBySilence;
    cleanupAudioAnalysis();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current = null;
    }
    setIsRecording(false);
  }, [cleanupAudioAnalysis]);

  const startRecording = useCallback(async () => {
    try {
      console.log('[VoiceInput] Requesting microphone access...');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      console.log('[VoiceInput] Got microphone stream');

      // ─── Set up audio analysis for silence detection ───
      const audioContext = new AudioContext();
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      audioContextRef.current = audioContext;
      analyserRef.current = analyser;
      silenceStartRef.current = null;
      hasSpokenRef.current = false;

      // Use webm/opus — it's well-supported in Chromium and ffmpeg can convert it
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';

      console.log('[VoiceInput] Using MIME type:', mimeType);
      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];
      recordingStartRef.current = Date.now();
      autoSendRef.current = false;

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      mediaRecorder.onstop = async () => {
        // Stop all tracks to release the microphone
        stream.getTracks().forEach((t) => t.stop());
        cleanupAudioAnalysis();

        const recordingDuration = Date.now() - recordingStartRef.current;
        const shouldAutoSend = autoSendRef.current;
        console.log(`[VoiceInput] Recording stopped. Duration: ${recordingDuration}ms, autoSend: ${shouldAutoSend}, Chunks: ${chunksRef.current.length}`);

        if (recordingDuration < MIN_RECORDING_MS) {
          console.log('[VoiceInput] Recording too short, ignoring');
          if (onInterimTranscript) onInterimTranscript('');
          return;
        }

        const blob = new Blob(chunksRef.current, { type: mimeType });
        console.log(`[VoiceInput] Blob size: ${blob.size} bytes`);

        if (blob.size < 1000) {
          console.log('[VoiceInput] Blob too small, ignoring');
          return;
        }

        setIsTranscribing(true);
        if (onInterimTranscript) {
          onInterimTranscript('Transcribing...');
        }

        try {
          // Convert blob to Uint8Array for reliable IPC transfer
          const arrayBuffer = await blob.arrayBuffer();
          const uint8Array = new Uint8Array(arrayBuffer);
          console.log(`[VoiceInput] Sending ${uint8Array.length} bytes for transcription...`);

          const result = await window.api.voiceTranscribe(uint8Array.buffer, mimeType);
          console.log('[VoiceInput] Transcription result:', result);

          if (result.success && result.text) {
            // Clean whisper output: remove leading/trailing whitespace and [BLANK_AUDIO] markers
            const cleaned = result.text
              .replace(/\[BLANK_AUDIO\]/g, '')
              .trim();
            if (cleaned) {
              if (shouldAutoSend && onAutoSend) {
                // Silence-triggered stop → auto-send the message
                console.log('[VoiceInput] Auto-sending transcript');
                onAutoSend(cleaned);
              } else {
                // Manual stop → just put text in the input field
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
          if (onInterimTranscript) {
            onInterimTranscript('');
          }
        }
      };

      mediaRecorderRef.current = mediaRecorder;
      mediaRecorder.start(250); // collect chunks every 250ms
      setIsRecording(true);
      console.log('[VoiceInput] Recording started with silence detection');

      // ─── Start silence detection loop ───
      levelCheckIntervalRef.current = setInterval(() => {
        const level = getRMSLevel();
        const now = Date.now();
        const elapsed = now - recordingStartRef.current;

        if (level > SILENCE_THRESHOLD) {
          // Sound detected
          hasSpokenRef.current = true;
          silenceStartRef.current = null;
        } else {
          // Silence detected
          if (hasSpokenRef.current) {
            // Only start counting silence AFTER the user has spoken
            if (silenceStartRef.current === null) {
              silenceStartRef.current = now;
            } else if (now - silenceStartRef.current >= SILENCE_DURATION_MS) {
              console.log(`[VoiceInput] Silence detected for ${SILENCE_DURATION_MS}ms after speech — auto-stopping`);
              stopRecording(true);
            }
          }
        }
      }, LEVEL_CHECK_INTERVAL_MS);

    } catch (err) {
      console.error('[VoiceInput] Failed to start recording:', err);
      cleanupAudioAnalysis();
    }
  }, [onTranscript, onAutoSend, onInterimTranscript, getRMSLevel, stopRecording, cleanupAudioAnalysis]);

  const toggleRecording = useCallback(() => {
    if (isRecording) {
      stopRecording(false); // manual stop — don't auto-send
    } else {
      startRecording();
    }
  }, [isRecording, startRecording, stopRecording]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      cleanupAudioAnalysis();
    };
  }, [cleanupAudioAnalysis]);

  // Don't render if whisper is not available (still checking = hide too)
  if (isAvailable !== true) {
    return null;
  }

  return (
    <button
      className={`voice-input-button ${isRecording ? 'recording' : ''} ${isTranscribing ? 'transcribing' : ''}`}
      onClick={toggleRecording}
      disabled={disabled || isTranscribing}
      title={isRecording ? 'Stop recording (or wait — auto-sends on silence)' : isTranscribing ? 'Transcribing...' : 'Voice input — click to speak'}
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
