import React, { createContext, useContext, useEffect, useState } from 'react';

export type Lang = 'en' | 'hi';

const dict = {
  en: {
    tagline: 'AI Health Companion', home: 'Home', stores: 'Stores', reminders: 'Reminders',
    doctor: 'Doctor', history: 'History', profile: 'Profile',
    smartTip: 'Smart Tip', offlineTitle: 'You are Offline',
    offlineText: 'Scanner & Doctor AI need internet. Local history & reminders still work.',
    nearbyStores: 'Nearby Medical Stores', nearbyStoresSub: 'Map & directions',
    searchCompare: 'Search & Compare', searchCompareSub: 'Medicine information',
    cabinet: 'Medicine Cabinet', cabinetSub: 'Check expiry dates',
    lifeSaver: 'Life Saver', lifeSaverSub: 'Emergency QR wallpaper',
    derma: 'Skin Check', dermaSub: 'AI skin information',
    welcomeSub: 'Understand any medicine in simple words — scan, reminders and AI Doctor. Completely free, start without login.',
    continueGoogle: 'Continue with Google', continueGuest: 'Continue as Guest', or: 'or',
    termsNote: 'By continuing, you agree to our Terms of Service. Your health data stays private.',
    disclaimer: 'MediIQ gives health information only. It is not a substitute for a doctor. In an emergency, call your local emergency number.',
    skip: 'Skip', next: 'Next', getStarted: 'Get Started',
    intro1t: 'Welcome to MediIQ', intro1: 'MediIQ helps you understand medicines safely using AI. Scan medicines, check side effects, and get clear information instantly.',
    intro2t: 'Smart Medicine Scan', intro2: 'Scan or upload a medicine photo to see its uses, side effects, safety warnings, and general dosage information.',
    intro3t: 'AI Doctor & Reminders', intro3: 'Ask health questions, set medicine reminders, and keep track of your medicine history in one place.',
    doctorTitle: 'Doctor AI', modeNormal: 'Normal', modeNormalHint: 'Everyday health questions',
    modeDeep: 'Detail me', modeDeepHint: 'Complex questions, detailed answer',
    modeFast: 'Jaldi', modeFastHint: 'Quick short answers',
    modeSearch: 'Web Search', modeSearchHint: 'Latest guidance with sources',
    modeMaps: 'Nearby Care', modeMapsHint: 'Clinics, hospitals & chemists near you',
    askPlaceholder: 'Apna sawal likho…', clearChat: 'Clear chat',
    scanTitle: 'Scan Medicine', gallery: 'Gallery',
    language: 'Language / Bhasha', largeText: 'Large text (bade akshar)',
    settings: 'Settings', loading: 'Loading…', tools:'New tools', toolsSub:'Interaction, generic, report, diary',
  },
  hi: {
    tagline: 'AI Sehat Saathi', home: 'Home', stores: 'Dukaan', reminders: 'Reminder',
    doctor: 'Doctor', history: 'History', profile: 'Profile',
    smartTip: 'Aaj ki salah', offlineTitle: 'Internet band hai',
    offlineText: 'Scan aur Doctor AI ke liye internet chahiye. Purani history aur reminder chalte rahenge.',
    nearbyStores: 'Paas ki dawaai dukaan', nearbyStoresSub: 'Map aur rasta',
    searchCompare: 'Dawaai khojo', searchCompareSub: 'Dawaai ki jaankari',
    cabinet: 'Dawaai ki almari', cabinetSub: 'Expiry date dekho',
    lifeSaver: 'Emergency card', lifeSaverSub: 'QR wallpaper banao',
    derma: 'Skin check', dermaSub: 'AI se skin ki jaankari',
    welcomeSub: 'Koi bhi dawaai asaan shabdon me samjho — scan, reminder aur AI Doctor. Bilkul free, bina login ke shuru karo.',
    continueGoogle: 'Google se login karo', continueGuest: 'Bina login ke chalao', or: 'ya',
    termsNote: 'Aage badhne ka matlab hai tum hamari sharton se sahmat ho. Tumhari sehat ki jaankari private rehti hai.',
    disclaimer: 'MediIQ sirf jaankari deta hai, doctor ka badal nahi hai. Emergency me turant apne ilaake ke emergency number par call karo.',
    skip: 'Chhodo', next: 'Aage', getStarted: 'Shuru karo',
    intro1t: 'MediIQ me swagat hai', intro1: 'MediIQ AI se dawaai samajhne me madad karta hai. Dawaai scan karo, side effect dekho, saaf jaankari turant pao.',
    intro2t: 'Dawaai scan karo', intro2: 'Dawaai ki photo scan ya upload karo — fayda, side effect, chetaavni aur aam dose ki jaankari dekho.',
    intro3t: 'AI Doctor aur Reminder', intro3: 'Sehat ke sawal poochho, dawaai ka reminder lagao, aur apni dawaaiyon ka record ek jagah rakho.',
    doctorTitle: 'Doctor AI', modeNormal: 'Normal', modeNormalHint: 'Roz ke sehat sawal',
    modeDeep: 'Detail me', modeDeepHint: 'Mushkil sawal, vistar se jawab',
    modeFast: 'Jaldi', modeFastHint: 'Chhota, turant jawab',
    modeSearch: 'Web Search', modeSearchHint: 'Taazi jaankari, source ke saath',
    modeMaps: 'Paas ka ilaaj', modeMapsHint: 'Paas ke clinic, hospital, dukaan',
    askPlaceholder: 'Apna sawal likho…', clearChat: 'Chat saaf karo',
    scanTitle: 'Dawaai scan karo', gallery: 'Gallery',
    language: 'Bhasha / Language', largeText: 'Bade akshar (large text)',
    settings: 'Settings', loading: 'Khul raha hai…', tools:'Naye tools', toolsSub:'Saath wali dawaai, generic, report, diary',
  },
} as const;

export type TKey = keyof typeof dict.en;

interface LangCtx {
  lang: Lang; setLang: (l: Lang) => void;
  largeText: boolean; setLargeText: (v: boolean) => void;
  t: (k: TKey) => string;
}

const Ctx = createContext<LangCtx>({
  lang: 'hi', setLang: () => {}, largeText: false, setLargeText: () => {},
  t: (k) => dict.hi[k],
});

export const getStoredLang = (): Lang =>
  (typeof localStorage !== 'undefined' && localStorage.getItem('mediIQ_lang') === 'en') ? 'en' : 'hi';

export const LangProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Lang>(getStoredLang);
  const [largeText, setLargeTextState] = useState<boolean>(
    () => typeof localStorage !== 'undefined' && localStorage.getItem('mediIQ_large_text') === '1'
  );
  const setLang = (l: Lang) => { setLangState(l); localStorage.setItem('mediIQ_lang', l); };
  const setLargeText = (v: boolean) => { setLargeTextState(v); localStorage.setItem('mediIQ_large_text', v ? '1' : '0'); };
  useEffect(() => {
    document.documentElement.classList.toggle('large-text', largeText);
    document.documentElement.lang = lang === 'hi' ? 'hi' : 'en';
  }, [largeText, lang]);
  const t = (k: TKey) => dict[lang][k] || dict.en[k];
  return <Ctx.Provider value={{ lang, setLang, largeText, setLargeText, t }}>{children}</Ctx.Provider>;
};

export const useLang = () => useContext(Ctx);

/** Small EN | Hindi toggle pill */
export const LangToggle: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { lang, setLang } = useLang();
  return (
    <div className={`inline-flex bg-white border border-slate-200 rounded-full p-1 shadow-sm ${className}`} role="group" aria-label="Language">
      {(['hi', 'en'] as Lang[]).map((l) => (
        <button key={l} onClick={() => setLang(l)} aria-pressed={lang === l}
          className={`px-3 py-1.5 rounded-full text-xs font-black transition-all ${lang === l ? 'bg-teal-600 text-white shadow' : 'text-slate-600'}`}>
          {l === 'hi' ? 'Hindi' : 'English'}
        </button>
      ))}
    </div>
  );
};

/** Brand wordmark: Medi (dark) + IQ (teal) so it never reads "MedilQ" */
export const Brand: React.FC<{ className?: string }> = ({ className = 'text-4xl' }) => (
  <span className={`font-extrabold tracking-normal ${className}`} aria-label="MediIQ">
    <span className="text-slate-900">Medi</span><span className="text-teal-600">IQ</span>
  </span>
);
