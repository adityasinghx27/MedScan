import React, { useEffect, useRef, useState } from 'react';
import { ScanHistoryItem } from '../types.ts';

interface LiveVoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  scanHistory: ScanHistoryItem[];
  onSaveTranscript?: (userText: string, assistantText: string) => void;
}

type VoiceName = 'Zephyr' | 'Kore' | 'Puck' | 'Charon' | 'Fenrir';

interface TranscriptEntry {
  id: string;
  speaker: 'you' | 'doctor';
  text: string;
}

const VOICES: Array<{ id: VoiceName; label: string }> = [
  { id: 'Zephyr', label: 'Zephyr (Warm)' },
  { id: 'Kore', label: 'Kore (Calm)' },
  { id: 'Puck', label: 'Puck (Upbeat)' },
  { id: 'Charon', label: 'Charon (Deep)' },
  { id: 'Fenrir', label: 'Fenrir (Clear)' },
];

function float32ToBase64Pcm16(float32: Float32Array): string {
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const float32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

const LiveVoiceModal: React.FC<LiveVoiceModalProps> = ({
  isOpen,
  onClose,
  scanHistory,
  onSaveTranscript,
}) => {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [voice, setVoice] = useState<VoiceName>('Zephyr');
  const [isMuted, setIsMuted] = useState(false);
  const [isAiSpeaking, setIsAiSpeaking] = useState(false);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const isMutedRef = useRef<boolean>(false);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const scrollEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcripts]);

  const stopScheduledAudio = () => {
    activeSourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {
        // ignore stopped sources
      }
    });
    activeSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
    setIsAiSpeaking(false);
  };

  const cleanupSession = () => {
    stopScheduledAudio();

    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
        processorRef.current.onaudioprocess = null;
      } catch {
        // ignore
      }
      processorRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }

    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
  };

  useEffect(() => {
    if (!isOpen) {
      cleanupSession();
      setStatus('idle');
      setErrorMsg(null);
      return;
    }

    return () => {
      cleanupSession();
    };
  }, [isOpen]);

  const appendTranscriptChunk = (speaker: 'you' | 'doctor', chunkText: string) => {
    if (!chunkText) return;
    setTranscripts((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.speaker === speaker) {
        const updated = [...prev];
        updated[updated.length - 1] = {
          ...last,
          text: `${last.text}${chunkText}`,
        };
        return updated;
      }
      return [
        ...prev,
        {
          id: `${Date.now()}_${Math.random()}`,
          speaker,
          text: chunkText.trimStart(),
        },
      ];
    });
  };

  const playAudioChunk = (base64Audio: string) => {
    const ctx = outputCtxRef.current;
    if (!ctx) return;

    const pcmFloat = base64Pcm16ToFloat32(base64Audio);
    if (pcmFloat.length === 0) return;

    const buffer = ctx.createBuffer(1, pcmFloat.length, 24000);
    buffer.getChannelData(0).set(pcmFloat);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    if (nextStartTimeRef.current < now) {
      nextStartTimeRef.current = now + 0.02;
    }

    source.start(nextStartTimeRef.current);
    nextStartTimeRef.current += buffer.duration;
    setIsAiSpeaking(true);

    activeSourcesRef.current.push(source);
    source.onended = () => {
      activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== source);
      if (activeSourcesRef.current.length === 0) {
        setIsAiSpeaking(false);
      }
    };
  };

  const startLiveSession = async () => {
    cleanupSession();
    setErrorMsg(null);
    setStatus('connecting');
    setTranscripts([]);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const inputCtx = new AudioContext({ sampleRate: 16000 });
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      inputCtxRef.current = inputCtx;
      outputCtxRef.current = outputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const recentScans = scanHistory
        .slice(0, 5)
        .map((s) => s.medicineName)
        .join(', ');
      const wsUrl = `${protocol}//${window.location.host}/ws/live?voice=${encodeURIComponent(
        voice
      )}&scans=${encodeURIComponent(recentScans)}`;

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;

      source.connect(processor);
      processor.connect(inputCtx.destination);

      processor.onaudioprocess = (event) => {
        if (isMutedRef.current) return;
        const socket = wsRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) return;

        const inputData = event.inputBuffer.getChannelData(0);
        const base64Audio = float32ToBase64Pcm16(inputData);
        socket.send(JSON.stringify({ audio: base64Audio }));
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            ready?: boolean;
            audio?: string;
            interrupted?: boolean;
            turnComplete?: boolean;
            inputTranscript?: string;
            outputTranscript?: string;
            error?: string;
            closed?: boolean;
          };

          if (msg.ready) {
            setStatus('connected');
          }
          if (msg.error) {
            setErrorMsg(msg.error);
            setStatus('error');
          }
          if (msg.audio) {
            playAudioChunk(msg.audio);
          }
          if (msg.interrupted) {
            stopScheduledAudio();
          }
          if (msg.inputTranscript) {
            appendTranscriptChunk('you', msg.inputTranscript);
          }
          if (msg.outputTranscript) {
            appendTranscriptChunk('doctor', msg.outputTranscript);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        setErrorMsg('Live voice connection failed. Please check microphone permissions and retry.');
        setStatus('error');
      };

      ws.onclose = () => {
        setStatus((prev) => (prev === 'error' ? 'error' : 'idle'));
      };
    } catch (err: any) {
      setErrorMsg(err?.message || 'Microphone access denied or unavailable.');
      setStatus('error');
      cleanupSession();
    }
  };

  const handleCloseAndSave = () => {
    if (onSaveTranscript && transcripts.length > 0) {
      const userLines = transcripts
        .filter((t) => t.speaker === 'you')
        .map((t) => t.text.trim())
        .join(' ');
      const docLines = transcripts
        .filter((t) => t.speaker === 'doctor')
        .map((t) => t.text.trim())
        .join(' ');
      if (userLines || docLines) {
        onSaveTranscript(
          userLines || '[Live voice consultation]',
          docLines || '[Live voice audio session completed]'
        );
      }
    }
    cleanupSession();
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[220] bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in">
      <div className="bg-slate-900 text-white w-full max-w-md rounded-[2.5rem] border border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="p-6 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div
              className={`w-11 h-11 rounded-2xl flex items-center justify-center text-xl ${
                status === 'connected'
                  ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 animate-pulse'
                  : 'bg-indigo-500/20 text-indigo-400 border border-indigo-500/30'
              }`}
            >
              🎙️
            </div>
            <div>
              <h3 className="text-lg font-black tracking-tight">Live Doctor Voice</h3>
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                {status === 'connected'
                  ? isAiSpeaking
                    ? 'Doctor AI Speaking...'
                    : isMuted
                    ? 'Microphone Muted'
                    : 'Listening Live'
                  : status === 'connecting'
                  ? 'Connecting Session...'
                  : status === 'error'
                  ? 'Session Error'
                  : 'Ready to Talk'}
              </p>
            </div>
          </div>

          <button
            onClick={handleCloseAndSave}
            className="p-2.5 rounded-xl bg-slate-800 text-slate-400 hover:text-white transition-colors"
            title="Close Live Voice"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="p-5 flex-1 overflow-y-auto space-y-4">
          {status === 'idle' && (
            <div className="space-y-4">
              <div className="bg-slate-800/70 rounded-2xl p-4 border border-slate-700/50">
                <p className="text-xs text-slate-300 leading-relaxed">
                  Speak naturally in English, Hindi, or Hinglish for an instant voice consultation. Doctor AI automatically considers your recent medicine scans.
                </p>
              </div>

              <div>
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-2">
                  Select Doctor Voice
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {VOICES.map((v) => (
                    <button
                      key={v.id}
                      onClick={() => setVoice(v.id)}
                      className={`p-3 rounded-xl text-left text-xs font-bold border transition-all ${
                        voice === v.id
                          ? 'bg-indigo-600 border-indigo-400 text-white'
                          : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="bg-rose-500/15 border border-rose-500/30 rounded-2xl p-4 text-xs font-bold text-rose-300">
              {errorMsg}
            </div>
          )}

          {(status === 'connected' || status === 'connecting' || transcripts.length > 0) && (
            <div className="space-y-3">
              <div className="flex items-center justify-center py-4">
                <div
                  className={`w-24 h-24 rounded-full flex items-center justify-center transition-all duration-300 ${
                    isAiSpeaking
                      ? 'bg-indigo-500/30 ring-8 ring-indigo-500/20 scale-105'
                      : status === 'connected'
                      ? 'bg-emerald-500/20 ring-4 ring-emerald-500/20'
                      : 'bg-slate-800'
                  }`}
                >
                  <span className="text-4xl">{isAiSpeaking ? '🔊' : '🩺'}</span>
                </div>
              </div>

              <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
                {transcripts.length === 0 && (
                  <p className="text-center text-xs text-slate-400 py-3">
                    {status === 'connecting'
                      ? 'Initializing real-time voice channel...'
                      : 'Start speaking — your live transcript will appear here.'}
                  </p>
                )}
                {transcripts.map((entry) => (
                  <div
                    key={entry.id}
                    className={`p-3 rounded-2xl text-xs leading-relaxed ${
                      entry.speaker === 'you'
                        ? 'bg-indigo-600/30 border border-indigo-500/30 text-indigo-100 ml-6'
                        : 'bg-slate-800 border border-slate-700 text-slate-200 mr-6'
                    }`}
                  >
                    <span className="block text-[9px] font-black uppercase tracking-widest text-slate-400 mb-1">
                      {entry.speaker === 'you' ? 'You' : 'Doctor AI'}
                    </span>
                    {entry.text}
                  </div>
                ))}
                <div ref={scrollEndRef} />
              </div>
            </div>
          )}
        </div>

        <div className="p-5 border-t border-slate-800 bg-slate-900/95 space-y-3">
          {status === 'idle' || status === 'error' ? (
            <button
              onClick={startLiveSession}
              className="w-full py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs uppercase tracking-widest shadow-lg shadow-emerald-500/20 active:scale-95 transition-all"
            >
              {status === 'error' ? 'Reconnect Voice Session' : 'Start Live Voice Consultation'}
            </button>
          ) : (
            <div className="flex space-x-3">
              <button
                onClick={() => setIsMuted((m) => !m)}
                className={`flex-1 py-4 rounded-2xl font-black text-xs uppercase tracking-widest border transition-all ${
                  isMuted
                    ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                    : 'bg-slate-800 border-slate-700 text-white'
                }`}
              >
                {isMuted ? 'Unmute Mic' : 'Mute Mic'}
              </button>
              <button
                onClick={handleCloseAndSave}
                className="flex-1 py-4 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white font-black text-xs uppercase tracking-widest active:scale-95 transition-all"
              >
                End Call
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default LiveVoiceModal;
