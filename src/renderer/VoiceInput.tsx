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
  const chunksRef = useRef<Blob[]>([]);
  const chunkStartRef = useRef<number>(0);
  const mimeTypeRef = useRef<string>('audio/webm');
  
  // Audio analysis refs for silence detection
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const silenceStartRef = useRef<number | null>(null);
  const levelCheckIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hasSpokenRef = useRef(false);
  
  // Flag to know if we're in continuous mode (mic stays on)
  const isRecordingRef = useRef(false);
  // Flag to prevent overlapping transcriptions
  const isProcessingChunkRef = useRef(false);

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

  /** Transcribe a blob and auto-send or set as transcript */
  const transcribeAndSend = useCallback(async (blob: Blob, autoSend: boolean) => {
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
          .trim();
        if (cleaned) {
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

  /** Harvest current chunks, start a new recording segment, transcribe the harvested audio */
  const harvestAndTranscribe = useCallback(async () => {
    if (isProcessingChunkRef.current) return;
    
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    
    const chunkDuration = Date.now() - chunkStartRef.current;
    if (chunkDuration < MIN_CHUNK_MS) {
      console.log('[VoiceInput] Chunk too short, ignoring');
      return;
    }

    isProcessingChunkRef.current = true;
    
    // Grab current chunks and reset for next segment
    const currentChunks = [...chunksRef.current];
    const currentMimeType = mimeTypeRef.current;
    chunksRef.current = [];
    chunkStartRef.current = Date.now();
    hasSpokenRef.current = false;
    silenceStartRef.current = null;

    if (currentChunks.length === 0) {
      isProcessingChunkRef.current = false;
      return;
    }

    const blob = new Blob(currentChunks, { type: currentMimeType });
    console.log(`[VoiceInput] Harvested chunk: ${blob.size} bytes, ${chunkDuration}ms`);
    
    // Stop the current recorder and start a new one to get a clean webm segment
    // (webm needs proper headers per file, so we restart the recorder)
    const stream = streamRef.current;
    if (stream && isRecordingRef.current) {
      // Stop old recorder
      recorder.stop();
      
      // Start a new recorder on the same stream
      const newRecorder = new MediaRecorder(stream, { mimeType: currentMimeType });
      newRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };
      newRecorder.onstop = () => {
        // This fires when we harvest or when the user stops — 
        // no action needed here since we handle both cases explicitly
      };
      mediaRecorderRef.current = newRecorder;
      newRecorder.start(250);
      console.log('[VoiceInput] New recording segment started');
    }

    // Transcribe the harvested chunk (async, doesn't block new recording)
    await transcribeAndSend(blob, true);
    isProcessingChunkRef.current = false;
  }, [transcribeAndSend]);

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
    
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    mediaRecorderRef.current = null;
    
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  /** Stop recording — user clicked mic button to turn off */
  const stopRecording = useCallback(async () => {
    console.log('[VoiceInput] Manual stop — turning off mic');
    isRecordingRef.current = false;
    
    // Harvest any remaining audio and transcribe it (but don't auto-send, just put in input)
    const currentChunks = [...chunksRef.current];
    const currentMimeType = mimeTypeRef.current;
    const chunkDuration = Date.now() - chunkStartRef.current;
    chunksRef.current = [];
    
    cleanupAll();
    setIsRecording(false);
    
    // Transcribe remaining audio if substantial enough
    if (currentChunks.length > 0 && chunkDuration >= MIN_CHUNK_MS) {
      const blob = new Blob(currentChunks, { type: currentMimeType });
      if (blob.size >= 1000) {
        console.log(`[VoiceInput] Transcribing remaining ${blob.size} bytes on manual stop`);
        await transcribeAndSend(blob, false); // manual stop → put in input, don't auto-send
      }
    }
  }, [cleanupAll, transcribeAndSend]);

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
      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];
      chunkStartRef.current = Date.now();

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      mediaRecorder.onstop = () => {
        // No-op — we handle cleanup in stopRecording and harvestAndTranscribe
      };

      mediaRecorderRef.current = mediaRecorder;
      mediaRecorder.start(250);
      isRecordingRef.current = true;
      setIsRecording(true);
      console.log('[VoiceInput] Continuous recording started — mic stays on until you click again');

      // Silence detection loop — harvests chunks on silence, keeps mic running
      levelCheckIntervalRef.current = setInterval(() => {
        if (!isRecordingRef.current) return;
        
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
            console.log(`[VoiceInput] Silence detected — harvesting chunk and continuing`);
            harvestAndTranscribe();
          }
        }
      }, LEVEL_CHECK_INTERVAL_MS);

    } catch (err) {
      console.error('[VoiceInput] Failed to start recording:', err);
      cleanupAll();
    }
  }, [getRMSLevel, harvestAndTranscribe, cleanupAll]);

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
