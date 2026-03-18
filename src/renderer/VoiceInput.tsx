import React, { useState, useRef, useCallback, useEffect } from 'react';

interface VoiceInputProps {
  onTranscript: (text: string) => void;
  onInterimTranscript?: (text: string) => void;
  disabled?: boolean;
}

export default function VoiceInput({ onTranscript, onInterimTranscript, disabled }: VoiceInputProps) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isAvailable, setIsAvailable] = useState<boolean | null>(null); // null = checking
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    // Check if whisper backend is available
    window.api.voiceCheckAvailable().then((available) => {
      setIsAvailable(available);
    }).catch(() => {
      setIsAvailable(false);
    });
  }, []);

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // Use webm/opus — it's well-supported in Chromium and ffmpeg can convert it
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';

      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      mediaRecorder.onstop = async () => {
        // Stop all tracks to release the microphone
        stream.getTracks().forEach((t) => t.stop());

        const blob = new Blob(chunksRef.current, { type: mimeType });
        if (blob.size < 1000) {
          // Too small — probably no actual audio
          return;
        }

        setIsTranscribing(true);
        if (onInterimTranscript) {
          onInterimTranscript('Transcribing...');
        }

        try {
          const arrayBuffer = await blob.arrayBuffer();
          const result = await window.api.voiceTranscribe(arrayBuffer, mimeType);

          if (result.success && result.text) {
            // Clean whisper output: remove leading/trailing whitespace and [BLANK_AUDIO] markers
            const cleaned = result.text
              .replace(/\[BLANK_AUDIO\]/g, '')
              .trim();
            if (cleaned) {
              onTranscript(cleaned);
            }
          } else if (result.error) {
            console.error('Transcription error:', result.error);
          }
        } catch (err) {
          console.error('Transcription failed:', err);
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
    } catch (err) {
      console.error('Failed to start recording:', err);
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
