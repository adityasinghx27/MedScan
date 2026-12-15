import React, { useState, useRef, useEffect } from 'react';
import { ChatMessage, DoctorChatMode, ScanHistoryItem } from '../types.ts';
import { getDoctorAIResponse } from '../services/geminiService.ts';
import LiveVoiceModal from './LiveVoiceModal.tsx';

interface DoctorAIProps {
  isPremium: boolean;
  onOpenPremium: () => void;
  userId: string;
  messages: ChatMessage[];
  onAppendMessages: (newMessages: ChatMessage[]) => void;
  onClearChat: () => void;
  scanHistory: ScanHistoryItem[];
}

declare global {
  interface Window {
    webkitSpeechRecognition: any;
    SpeechRecognition: any;
  }
}

const CHAT_MODES: Array<{ id: DoctorChatMode; label: string; hint: string }> = [
  { id: 'standard', label: 'Balanced', hint: 'Multi-turn health guidance' },
  { id: 'deep', label: 'Deep Think', hint: 'Complex symptom & interaction reasoning' },
  { id: 'fast', label: 'Fast', hint: 'Quick answers' },
  { id: 'search', label: 'Web Search', hint: 'Latest medical guidance & citations' },
  { id: 'maps', label: 'Maps Care', hint: 'Find nearby clinics, hospitals & chemists' },
];

const DoctorAI: React.FC<DoctorAIProps> = ({
  isPremium,
  onOpenPremium,
  userId,
  messages,
  onAppendMessages,
  onClearChat,
  scanHistory,
}) => {
  const getUsageKey = () =>
    userId === 'guest' ? 'mediIQ_daily_chat_usage' : `mediIQ_${userId}_daily_chat_usage`;

  const [input, setInput] = useState('');
  const [mode, setMode] = useState<DoctorChatMode>('standard');
  const [isLoading, setIsLoading] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [showLiveModal, setShowLiveModal] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);
  const recognitionRef = useRef<any>(null);

  const [usage, setUsage] = useState(() => {
    const today = new Date().toISOString().split('T')[0];
    const saved = localStorage.getItem(getUsageKey());
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed.date === today) return parsed.count;
      } catch {
        return 0;
      }
    }
    return 0;
  });

  const scrollRef = useRef<HTMLDivElement>(null);
  const MAX_FREE_MESSAGES = 10;
  const isLimitReached = !isPremium && usage >= MAX_FREE_MESSAGES;

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  useEffect(() => {
    const today = new Date().toISOString().split('T')[0];
    const saved = localStorage.getItem(getUsageKey());
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        setUsage(parsed.date === today ? parsed.count : 0);
      } catch {
        setUsage(0);
      }
    } else {
      setUsage(0);
    }
  }, [userId]);

  useEffect(() => {
    const today = new Date().toISOString().split('T')[0];
    localStorage.setItem(getUsageKey(), JSON.stringify({ date: today, count: usage }));
  }, [usage, userId]);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        recognitionRef.current.stop();
      }
    };
  }, []);

  const fetchOptionalLocation = (): Promise<{ lat: number; lng: number } | null> => {
    if (userLocation) return Promise.resolve(userLocation);
    if (!navigator.geolocation) return Promise.resolve(null);
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          setUserLocation(coords);
          resolve(coords);
        },
        () => resolve(null),
        { timeout: 4000, maximumAge: 60000 }
      );
    });
  };

  const handleModeSelect = (selected: DoctorChatMode) => {
    setMode(selected);
    if (selected === 'maps') {
      void fetchOptionalLocation();
    }
  };

  const handleVoiceInput = () => {
    setInlineNotice(null);
    if (isListening) {
      recognitionRef.current?.stop();
      return;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setInlineNotice('Speech dictation is unsupported here. Try Live Voice instead.');
      return;
    }

    const recognition = new SpeechRecognition();
    recognitionRef.current = recognition;
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => setIsListening(true);
    recognition.onend = () => {
      setIsListening(false);
      recognitionRef.current = null;
    };
    recognition.onresult = (event: any) => {
      const transcript = event.results[0][0].transcript;
      if (transcript) {
        setInput((prev) => {
          const trimmed = prev.trim();
          return trimmed ? `${trimmed} ${transcript}` : transcript;
        });
      }
    };
    recognition.onerror = () => {
      setIsListening(false);
      setInlineNotice('Could not hear clearly. Try again or use Live Voice.');
    };

    try {
      recognition.start();
    } catch {
      setInlineNotice('Microphone is busy. Please try again.');
    }
  };

  const handleSend = async (text: string) => {
    if (!text.trim() || isLoading || isLimitReached) return;
    setInlineNotice(null);

    const userMsg: ChatMessage = {
      id: `${Date.now()}_u`,
      role: 'user',
      content: text.trim(),
      timestamp: Date.now(),
      mode,
    };

    const nextHistory = [...messages, userMsg];
    onAppendMessages([userMsg]);
    setInput('');
    setIsLoading(true);
    if (!isPremium) setUsage((prev) => prev + 1);

    try {
      const coords = mode === 'maps' ? await fetchOptionalLocation() : null;
      const result = await getDoctorAIResponse(nextHistory, scanHistory, mode, coords);
      const assistantMsg: ChatMessage = {
        id: `${Date.now() + 1}_a`,
        role: 'assistant',
        content: result.text,
        timestamp: Date.now(),
        mode,
        groundingLinks: result.groundingLinks,
      };
      onAppendMessages([assistantMsg]);
    } catch (error) {
      console.error('Chat error', error);
      const errorMsg: ChatMessage = {
        id: `${Date.now() + 1}_e`,
        role: 'assistant',
        content: 'Sorry, I encountered an error. Please try again.',
        timestamp: Date.now(),
        mode,
      };
      onAppendMessages([errorMsg]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSaveLiveTranscript = (userText: string, assistantText: string) => {
    const baseTime = Date.now();
    onAppendMessages([
      {
        id: `${baseTime}_lu`,
        role: 'user',
        content: `🎙️ [Live Voice]: ${userText}`,
        timestamp: baseTime,
      },
      {
        id: `${baseTime + 1}_la`,
        role: 'assistant',
        content: assistantText,
        timestamp: baseTime + 1,
      },
    ]);
  };

  const quickPrompts =
    mode === 'maps'
      ? [
          'Nearest open 24 hour medical store',
          'Best rated clinics near me',
          'Closest hospital emergency room',
        ]
      : [
          'Check my history for conflicts',
          'Should I take Paracetamol after food?',
          'Latest dosage safety for Ibuprofen',
          'How to treat a mild burn?',
        ];

  return (
    <div className="flex flex-col h-screen max-w-lg mx-auto bg-slate-50 relative overflow-hidden">
      <header className="p-5 pt-9 bg-white border-b border-slate-100 shrink-0 relative z-[60] shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="w-11 h-11 bg-indigo-600 rounded-2xl flex items-center justify-center text-2xl shadow-lg shadow-indigo-100 relative shrink-0">
              👨‍⚕️
              {scanHistory.length > 0 && (
                <span
                  className="absolute -bottom-1 -right-1 w-4 h-4 bg-teal-500 rounded-full border-2 border-white animate-pulse"
                  title="Connected to Scan History"
                ></span>
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-black text-slate-900 tracking-tight leading-none mb-1">
                Doctor AI
              </h2>
              <div className="flex items-center space-x-2">
                {scanHistory.length > 0 ? (
                  <span className="text-[9px] font-bold text-teal-600 bg-teal-50 px-2 py-0.5 rounded-md uppercase tracking-widest">
                    History Connected
                  </span>
                ) : (
                  <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">
                    No History
                  </span>
                )}
              </div>

              {!isPremium ? (
                <div className="flex items-center space-x-2 mt-1">
                  <div className="w-16 h-1 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-500"
                      style={{ width: `${Math.min(100, (usage / MAX_FREE_MESSAGES) * 100)}%` }}
                    ></div>
                  </div>
                  <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest">
                    {Math.max(0, MAX_FREE_MESSAGES - usage)} Left
                  </span>
                </div>
              ) : (
                <div className="flex items-center mt-1">
                  <div className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse mr-1"></div>
                  <span className="text-[8px] font-bold text-emerald-500 uppercase tracking-widest">
                    Premium Active
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center space-x-2 shrink-0">
            <button
              onClick={() => setShowLiveModal(true)}
              className="px-3 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-black text-[10px] uppercase tracking-wider shadow-md shadow-emerald-600/20 flex items-center space-x-1.5 active:scale-95 transition-all"
              title="Start Real-Time Voice Call"
            >
              <span>🎙️</span>
              <span>Live Voice</span>
            </button>

            {messages.length > 1 && (
              <button
                onClick={onClearChat}
                className="p-2.5 bg-slate-50 text-slate-600 rounded-xl hover:text-rose-600 hover:bg-rose-50 transition-all active:scale-90"
                title="Clear Chat"
                aria-label="Clear chat"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2.5}
                    d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                  />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* AI Reasoning & Grounding Mode Selector */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5 pb-0.5">
          {CHAT_MODES.map((m) => (
            <button
              key={m.id}
              onClick={() => handleModeSelect(m.id)}
              className={`shrink-0 px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all border ${
                mode === m.id
                  ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                  : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100'
              }`}
              title={m.hint}
            >
              {m.label}
            </button>
          ))}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6 space-y-5 pb-64 no-scrollbar bg-slate-50">
        {inlineNotice && (
          <div className="bg-amber-50 border border-amber-200 text-amber-800 px-4 py-2.5 rounded-2xl text-xs font-bold flex items-center justify-between">
            <span>{inlineNotice}</span>
            <button onClick={() => setInlineNotice(null)} className="ml-2 text-amber-500 font-black">
              ✕
            </button>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} animate-slide-up`}
          >
            <div
              className={`max-w-[85%] p-5 rounded-[2rem] shadow-sm text-sm leading-relaxed ${
                msg.role === 'user'
                  ? 'bg-indigo-600 text-white rounded-br-none shadow-indigo-100'
                  : 'bg-white text-slate-800 rounded-bl-none border border-slate-100'
              }`}
            >
              {msg.content.split('\n').map((line, i) => (
                <p key={i} className={i > 0 ? 'mt-2' : ''}>
                  {line}
                </p>
              ))}

              {msg.role === 'assistant' && msg.groundingLinks && msg.groundingLinks.length > 0 && (
                <div className="mt-4 pt-3 border-t border-slate-100 space-y-2">
                  <span className="block text-[9px] font-black uppercase tracking-widest text-slate-400">
                    Verified Sources & Places
                  </span>
                  <div className="flex flex-col gap-1.5">
                    {msg.groundingLinks.map((link, idx) => (
                      <a
                        key={`${link.uri}_${idx}`}
                        href={link.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block p-2.5 rounded-xl bg-slate-50 hover:bg-indigo-50 border border-slate-200/80 transition-colors"
                      >
                        <div className="flex items-center justify-between text-xs font-bold text-indigo-700">
                          <span className="truncate pr-2">
                            {link.type === 'maps' ? '📍 ' : '🔗 '}
                            {link.title}
                          </span>
                          <span className="shrink-0 text-[10px]">↗</span>
                        </div>
                        {link.snippet && (
                          <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">{link.snippet}</p>
                        )}
                      </a>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between mt-3">
                <p
                  className={`text-[8px] font-bold uppercase tracking-widest ${
                    msg.role === 'user' ? 'text-indigo-200' : 'text-slate-300'
                  }`}
                >
                  {new Date(msg.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                  {msg.mode && msg.mode !== 'standard' ? ` • ${msg.mode}` : ''}
                </p>
                {msg.role === 'assistant' && <span className="text-[10px] opacity-20">🏥</span>}
              </div>
            </div>
          </div>
        ))}

        {isLoading && (
          <div className="flex justify-start animate-fade-in">
            <div className="bg-white p-5 rounded-[2rem] rounded-bl-none border border-slate-100 shadow-sm flex items-center space-x-2">
              <div className="w-2 h-2 bg-indigo-300 rounded-full animate-bounce"></div>
              <div className="w-2 h-2 bg-indigo-400 rounded-full animate-bounce delay-75"></div>
              <div className="w-2 h-2 bg-indigo-500 rounded-full animate-bounce delay-150"></div>
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest ml-2">
                {mode === 'deep'
                  ? 'Deep Reasoning...'
                  : mode === 'search'
                  ? 'Searching Web...'
                  : mode === 'maps'
                  ? 'Checking Maps...'
                  : 'Thinking...'}
              </span>
            </div>
          </div>
        )}
        <div ref={scrollRef} />
      </div>

      <div className="fixed bottom-0 left-0 right-0 max-w-md mx-auto z-[70] bg-slate-50 border-t border-slate-100 px-6 pt-4 pb-24">
        {isLimitReached ? (
          <div className="bg-white rounded-[2.5rem] p-6 shadow-xl border-2 border-indigo-100 text-center animate-slide-up">
            <div className="text-2xl mb-2">🛑</div>
            <h3 className="text-sm font-black text-slate-900 uppercase tracking-tight">
              Daily Limit Reached
            </h3>
            <p className="text-[10px] text-slate-500 font-bold mb-4 uppercase tracking-widest">
              Upgrade to Premium for unlimited AI Consultation
            </p>
            <button
              onClick={onOpenPremium}
              className="w-full bg-indigo-600 text-white py-4 rounded-2xl font-black text-xs uppercase tracking-widest shadow-lg shadow-indigo-200 active:scale-95 transition-all"
            >
              Unlock Unlimited Forever 👑
            </button>
          </div>
        ) : (
          <>
            {(messages.length < 3 || mode === 'maps') && !isLoading && (
              <div className="flex flex-wrap gap-2 mb-3">
                {quickPrompts.map((p) => (
                  <button
                    key={p}
                    onClick={() => handleSend(p)}
                    className="bg-white border border-slate-300 text-slate-700 px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-200 transition-all active:scale-95 shadow-sm"
                  >
                    {p}
                  </button>
                ))}
              </div>
            )}

            <div className="bg-white rounded-[2rem] p-2 shadow-[0_-10px_40px_rgba(15,23,42,0.05)] border border-slate-100 flex items-center">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSend(input)}
                placeholder={
                  mode === 'maps'
                    ? 'Ask about nearby pharmacies or clinics...'
                    : 'Describe your symptoms...'
                }
                className="flex-1 bg-transparent border-none focus:ring-0 text-slate-800 text-sm font-bold px-5 placeholder-slate-300 outline-none"
              />

              <button
                onClick={handleVoiceInput}
                className={`w-10 h-10 rounded-xl mr-1.5 flex items-center justify-center transition-all ${
                  isListening
                    ? 'bg-rose-500 text-white animate-pulse'
                    : 'text-slate-400 hover:text-indigo-500 bg-slate-50'
                }`}
                title={isListening ? 'Stop dictation' : 'Dictate text'}
                aria-label={isListening ? 'Stop dictation' : 'Dictate text'}
              >
                {isListening ? (
                  <div className="w-3 h-3 bg-white rounded-sm animate-bounce"></div>
                ) : (
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2.5}
                      d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z"
                    />
                  </svg>
                )}
              </button>

              <button
                onClick={() => handleSend(input)}
                aria-label="Send message"
                disabled={!input.trim() || isLoading}
                className={`w-12 h-12 rounded-2xl flex items-center justify-center transition-all ${
                  input.trim()
                    ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-200'
                    : 'bg-slate-100 text-slate-300'
                }`}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 10l7-7m0 0l7 7m-7-7v18" />
                </svg>
              </button>
            </div>
          </>
        )}
        <p className="text-center text-[10px] font-bold text-slate-600 uppercase tracking-[0.18em] mt-3 leading-relaxed px-4">
          AI Doctor can make mistakes. For serious conditions, see a human doctor immediately.
        </p>
      </div>

      <LiveVoiceModal
        isOpen={showLiveModal}
        onClose={() => setShowLiveModal(false)}
        scanHistory={scanHistory}
        onSaveTranscript={handleSaveLiveTranscript}
      />
    </div>
  );
};

export default DoctorAI;
