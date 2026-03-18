import React, { useState, useRef, useCallback, useEffect } from 'react';

interface VoiceInputProps {
  onTranscript: (text: string) => void;
  onInterimTranscript?: (text: string) => void;
  disabled?: boolean;
}

/** Minimum recording duration in ms to avoid corrupt/empty webm files */
const MIN_RECORDING_MS = 600;

export default function VoiceInput({ onTranscript, onInterimTranscript, disabled }: VoiceInputProps) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isAvailable, setIsAvailable] = useState<boolean | null>(null); // null = checking
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordingStartRef = useRef<number>(0);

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

  const startRecording = useCallback(async () => {
    try {
      console.log('[VoiceInput] Requesting microphone access...');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      console.log('[VoiceInput] Got microphone stream');

      // Use webm/opus — it's well-supported in Chromium and ffmpeg can convert it
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';

      console.log('[VoiceInput] Using MIME type:', mimeType);
      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];
      recordingStartRef.current = Date.now();

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
          console.log(`[VoiceInput] Chunk received: ${e.data.size} bytes (total chunks: ${chunksRef.current.length})`);
        }
      };

      mediaRecorder.onstop = async () => {
        // Stop all tracks to release the microphone
        stream.getTracks().forEach((t) => t.stop());

        const recordingDuration = Date.now() - recordingStartRef.current;
        console.log(`[VoiceInput] Recording stopped. Duration: ${recordingDuration}ms, Chunks: ${chunksRef.current.length}`);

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
              onTranscript(cleaned);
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
      console.log('[VoiceInput] Recording started');
    } catch (err) {
      console.error('[VoiceInput] Failed to start recording:', err);
    }
  }, [onTranscript, onInterimTranscript]);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current = null;
    }
    setIsRecording(false);
  }, []);

  const toggleRecording = useCallback(() => {
    if (isRecording) {
      stopRecording();
    } else {
      startRecording();
    }
  }, [isRecording, startRecording, stopRecording]);

  // Don't render if whisper is not available (still checking = hide too)
  if (isAvailable !== true) {
    return null;
  }

  return (
    <button
      className={`voice-input-button ${isRecording ? 'recording' : ''} ${isTranscribing ? 'transcribing' : ''}`}
      onClick={toggleRecording}
      disabled={disabled || isTranscribing}
      title={isRecording ? 'Stop recording' : isTranscribing ? 'Transcribing...' : 'Voice input — click to speak'}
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
