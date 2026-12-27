import React, { useEffect, useState } from 'react';
import { useLang } from '../services/i18n.tsx';

// PWA install prompt: shows only when Chrome offers installation and the
// user has not dismissed it in the last 7 days. Never blocks the app.
const InstallPrompt: React.FC = () => {
  const { lang } = useLang();
  const hi = lang === 'hi';
  const [deferred, setDeferred] = useState<any>(null);
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    try {
      const dismissedAt = Number(localStorage.getItem('mediIQ_install_dismissed') || 0);
      if (Date.now() - dismissedAt < 14 * 24 * 60 * 60 * 1000) return;
      if (!localStorage.getItem('mediScan_intro_seen')) return; // not on cold first screen
      if (window.matchMedia?.('(display-mode: standalone)').matches) return;
    } catch { /* private mode */ }
    const onPrompt = (e: Event) => { e.preventDefault(); setDeferred(e); setHidden(false); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  if (hidden || !deferred) return null;

  const install = async () => {
    try { await deferred.prompt(); await deferred.userChoice; } catch { /* ignore */ }
    setHidden(true);
  };
  const dismiss = () => {
    try { localStorage.setItem('mediIQ_install_dismissed', String(Date.now())); } catch { /* ignore */ }
    setHidden(true);
  };

  return (
    <div className="w-full max-w-xs mt-4 bg-teal-50 border border-teal-100 rounded-2xl p-4 text-center">
      <p className="text-sm font-bold text-slate-800">
        {hi ? '📲 MediIQ phone me install karo' : '📲 Install MediIQ on your phone'}
      </p>
      <p className="text-xs text-slate-500 mt-1">
        {hi ? 'Home screen se ek tap me khulega, bilkul free.' : 'Opens in one tap from your home screen, completely free.'}
      </p>
      <div className="flex gap-2 mt-3">
        <button onClick={install} className="flex-1 bg-teal-600 text-white py-2.5 rounded-xl text-sm font-bold active:scale-95 transition-all">
          {hi ? 'Install karo' : 'Install'}
        </button>
        <button onClick={dismiss} className="px-4 py-2.5 rounded-xl text-sm font-bold text-slate-500 bg-white border border-slate-200 active:scale-95 transition-all">
          {hi ? 'Baad me' : 'Later'}
        </button>
      </div>
    </div>
  );
};

export default InstallPrompt;
