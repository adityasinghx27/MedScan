import React, { useState, useEffect, useCallback, useRef, Suspense, lazy } from 'react';
const Scanner = lazy(() => import('./components/Scanner.tsx'));
const MedicineResult = lazy(() => import('./components/MedicineResult.tsx'));
const Reminders = lazy(() => import('./components/Reminders.tsx'));
const History = lazy(() => import('./components/History.tsx'));
const DoctorAI = lazy(() => import('./components/DoctorAI.tsx'));
const Profile = lazy(() => import('./components/Profile.tsx'));
const LegalAndHelp = lazy(() => import('./components/LegalAndHelp.tsx'));
import AlarmRingingModal from './components/AlarmRingingModal.tsx';
import IntroFlow from './components/IntroFlow.tsx';
import LoginScreen from './components/LoginScreen.tsx';
const ExpiryCabinet = lazy(() => import('./components/ExpiryCabinet.tsx'));
const EmergencyWallpaper = lazy(() => import('./components/EmergencyWallpaper.tsx'));
const DermaScanner = lazy(() => import('./components/DermaScanner.tsx'));
const MedicineSearch = lazy(() => import('./components/MedicineSearch.tsx'));
const MedicalStoreLocator = lazy(() => import('./components/MedicalStoreLocator.tsx'));
const NewFeatures = lazy(() => import('./components/NewFeatures.tsx'));
import {
  MedicineData,
  AppView,
  Reminder,
  PatientProfile,
  ScanHistoryItem,
  FamilyMember,
  User,
  CabinetItem,
  ChatMessage,
} from './types.ts';
import { getHealthTip } from './services/geminiService.ts';
import { logDose, takenThisWeek } from './services/doseLog.ts';
import { useLang, LangToggle, Brand } from './services/i18n.tsx';
import {
  subscribeToAuthChanges,
  loginWithGoogle,
  logout,
  handleRedirectResult,
} from './services/firebaseLazy.ts';
import {
  addCabinetItemDoc,
  addChatMessageDoc,
  addScanHistoryDoc,
  clearChatMessagesDocs,
  clearExpiredCabinetDocs,
  clearScanHistoryDocs,
  deleteCabinetItemDoc,
  deleteFamilyMemberDoc,
  deleteReminderDoc,
  ensureUserProfile,
  subscribeCabinet,
  subscribeChatMessages,
  subscribeFamilyMembers,
  subscribeReminders,
  subscribeScanHistory,
  testFirestoreConnection,
  upsertFamilyMember,
  upsertReminder,
} from './services/firebaseLazy.ts';

const WELCOME_MESSAGE: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Namaste! Main MediIQ Doctor AI hu. Sehat se juda sawal Hindi ya English me poochho — main aasan bhasha me jaankari dunga. Ye doctor ki salaah ka badal nahi hai.',
  timestamp: Date.now(),
};

const VIEW_SLUGS: Record<string, AppView> = {
  home: AppView.HOME, scanner: AppView.SCANNER, stores: AppView.PHARMACIES,
  pharmacies: AppView.PHARMACIES, reminders: AppView.REMINDERS, alarms: AppView.REMINDERS,
  history: AppView.HISTORY, doctor_ai: AppView.DOCTOR_AI, doctor: AppView.DOCTOR_AI,
  profile: AppView.PROFILE, info: AppView.INFO, cabinet: AppView.CABINET,
  emergency: AppView.EMERGENCY, derma: AppView.DERMA, search: AppView.SEARCH, tools: AppView.TOOLS,
};
const slugForView = (v: AppView) => v === AppView.PHARMACIES ? 'stores' : v.toLowerCase();
const viewForHash = () => VIEW_SLUGS[window.location.hash.replace('#','').toLowerCase()] || AppView.HOME;

const App: React.FC = () => {
  const { t, lang } = useLang();
  // -- Auth State --
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  // Guest mode is deliberately NOT persisted: anyone who is not signed in
  // sees the welcome/login screen first on every fresh open (the old
  // persisted flag made the app skip straight to the homepage).
  const [isGuest, setIsGuest] = useState<boolean>(() => { try { return localStorage.getItem('mediIQ_guest') === '1'; } catch { return false; } });
  const [authChecked, setAuthChecked] = useState(false);
  const [showIntro, setShowIntro] = useState<boolean>(() => { try { return !localStorage.getItem('mediScan_intro_seen'); } catch { return true; } });

  // -- Data State --
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [scanHistory, setScanHistory] = useState<ScanHistoryItem[]>([]);
  const [familyMembers, setFamilyMembers] = useState<FamilyMember[]>([]);
  const [cabinetItems, setCabinetItems] = useState<CabinetItem[]>([]);
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([WELCOME_MESSAGE]);

  // -- UI State --
  const [currentView, setCurrentView] = useState<AppView>(() => viewForHash());
  const mainRef = useRef<HTMLElement>(null);

  // Back button + deep links: every section is a history entry, so
  // Android/browser back returns to the previous section (not exit),
  // and refresh on #stores etc. reopens that section.
  const fromPopState = useRef(false);
  useEffect(() => {
    const slug = slugForView(currentView);
    if (fromPopState.current) { fromPopState.current = false; }
    else if (window.location.hash !== `#${slug}`) {
      window.history.pushState(null, '', `#${slug}`);
    }
    mainRef.current?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [currentView]);
  useEffect(() => {
    const onPop = () => {
      fromPopState.current = true;
      setScannedData(null);
      setCurrentView(viewForHash());
      setTimeout(() => { fromPopState.current = false; }, 0);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const [scannedData, setScannedData] = useState<MedicineData | null>(null);
  const prevScanned = useRef(false);
  useEffect(() => {
    if (scannedData && !prevScanned.current) window.history.pushState(null, '', '#result');
    prevScanned.current = !!scannedData;
  }, [scannedData]);
  const [patientProfile, setPatientProfile] = useState<PatientProfile | undefined>(undefined);
  const [selectedPharmacyMedicine, setSelectedPharmacyMedicine] = useState<string | null>(null);
  const [toolsInit, setToolsInit] = useState<{tab?:any;medicine?:string}>({});
  const [healthTip, setHealthTip] = useState<string>('');
  const [isPreviouslyScanned, setIsPreviouslyScanned] = useState(false);
  const [overdoseWarning, setOverdoseWarning] = useState(false);
  const [activeAlarm, setActiveAlarm] = useState<Reminder | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(
    () => (typeof Notification !== 'undefined' ? Notification.permission : 'default')
  );
  const [isLoadingData, setIsLoadingData] = useState(true);
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((curr) => (curr === msg ? null : curr));
    }, 5000);
  }, []);

  const getGuestStorageKey = useCallback((baseKey: string) => {
    return `mediScan_guest_${baseKey}`;
  }, []);

  // -- Network Status & Google Maps Quota Listener --
  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    const handleQuota = () => setMapsQuotaExceeded(true);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('gmp-quota-exceeded', handleQuota);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('gmp-quota-exceeded', handleQuota);
    };
  }, []);

  // -- Initialization & Auth --
  useEffect(() => {
    localStorage.removeItem('mediScan_is_guest');
    try {
      const ref = new URLSearchParams(window.location.search).get('ref');
      if (ref && !localStorage.getItem('mediIQ_ref')) localStorage.setItem('mediIQ_ref', ref.slice(0, 40));
    } catch { /* ignore */ }
    const introSeen = localStorage.getItem('mediScan_intro_seen');
    if (introSeen) setShowIntro(false);

    void testFirestoreConnection();
    handleRedirectResult().catch((error: any) => {
        console.error('Redirect Error:', error);
        const code = error?.code || '';
        if (code) showToast(`Google sign-in fail ho gaya. Dobara try karo. (${code})`);
      });

    const unsubscribe = subscribeToAuthChanges((user) => {
      setCurrentUser(user);
      setAuthChecked(true);
      if (user) {
        setIsGuest(false);
        localStorage.removeItem('mediScan_is_guest');
      }
    });

    if (!localStorage.getItem('mediScan_deviceId')) {
      localStorage.setItem('mediScan_deviceId', crypto.randomUUID());
    }
    getHealthTip()
      .then(setHealthTip)
      .catch(() => setHealthTip('Always verify medicine with a doctor.'));

    return () => unsubscribe();
  }, []);

  // -- Sync Data: Firestore for Authenticated Users, LocalStorage for Guests --
  useEffect(() => {
    if (!authChecked) return;
    if (!currentUser && !isGuest) return;

    if (currentUser) {
      setIsLoadingData(true);
      let active = true;
      let seededDefaultMe = false;

      void ensureUserProfile(currentUser).catch((err) => {
        console.error('Failed to sync profile:', err);
      });

      // Guest -> login merge: data banaya guest me, login ke baad gayab
      // nahi hona chahiye. Upload everything (same IDs = no duplicates),
      // then clear guest storage so logout->guest starts clean and clear.
      void (async () => {
        const readGuest = <T,>(key: string): T[] => {
          try { const v = localStorage.getItem(getGuestStorageKey(key)); const a = v ? JSON.parse(v) : []; return Array.isArray(a) ? a : []; }
          catch { return []; }
        };
        const gReminders = readGuest<Reminder>('reminders');
        const gHistory = readGuest<ScanHistoryItem>('history');
        const gCabinet = readGuest<CabinetItem>('cabinet');
        const gFamily = readGuest<FamilyMember>('family').filter((m) => !(m.id === 'me' && m.name === 'Me'));
        const gChat = readGuest<ChatMessage>('chat_history').filter((m) => m.id !== 'welcome');
        const total = gReminders.length + gHistory.length + gCabinet.length + gFamily.length + gChat.length;
        if (!total) return;
        try {
          await Promise.all([
            ...gReminders.map((r) => upsertReminder(currentUser.uid, r)),
            ...gHistory.map((h) => addScanHistoryDoc(currentUser.uid, h)),
            ...gCabinet.map((c) => addCabinetItemDoc(currentUser.uid, c)),
            ...gFamily.map((f) => upsertFamilyMember(currentUser.uid, f)),
            ...gChat.map((m) => addChatMessageDoc(currentUser.uid, m)),
          ]);
          ['reminders','history','cabinet','family','chat_history'].forEach((k) =>
            localStorage.removeItem(getGuestStorageKey(k)));
          if (active) showToast('Guest wala data tumhare account me jud gaya ✓');
        } catch (err) { console.error('Guest merge failed:', err); }
      })();

      const unsubReminders = subscribeReminders(currentUser.uid, (items) => {
        if (active) setReminders(items);
      });

      const unsubHistory = subscribeScanHistory(currentUser.uid, (items) => {
        if (active) setScanHistory(items);
      });

      const unsubFamily = subscribeFamilyMembers(currentUser.uid, (items) => {
        if (!active) return;
        if (items.length === 0 && !seededDefaultMe) {
          seededDefaultMe = true;
          const defaultMe: FamilyMember = {
            id: 'me',
            name: currentUser.displayName || 'Me',
            ageGroup: 'adult',
            gender: 'male',
            isPregnant: false,
            isBreastfeeding: false,
            language: 'english',
            avatar: currentUser.photoURL ? '📸' : '🧑‍💻',
          };
          setFamilyMembers([defaultMe]);
          void upsertFamilyMember(currentUser.uid, defaultMe);
        } else {
          setFamilyMembers(items);
        }
      });

      const unsubCabinet = subscribeCabinet(currentUser.uid, (items) => {
        if (active) setCabinetItems(items);
      });

      const unsubChat = subscribeChatMessages(currentUser.uid, (items) => {
        if (!active) return;
        setChatHistory(items.length > 0 ? items : [WELCOME_MESSAGE]);
      });

      setIsLoadingData(false);

      return () => {
        active = false;
        unsubReminders();
        unsubHistory();
        unsubFamily();
        unsubCabinet();
        unsubChat();
      };
    }

    // Guest fallback using localStorage
    setIsLoadingData(true);
    const loadGuest = <T,>(key: string, setter: (d: T) => void, def: T) => {
      try {
        const saved = localStorage.getItem(getGuestStorageKey(key));
        setter(saved ? JSON.parse(saved) : def);
      } catch {
        setter(def);
      }
    };

    loadGuest('reminders', setReminders, []);
    loadGuest('history', setScanHistory, []);
    loadGuest('cabinet', setCabinetItems, []);
    loadGuest('chat_history', setChatHistory, [WELCOME_MESSAGE]);

    try {
      const savedFamily = localStorage.getItem(getGuestStorageKey('family'));
      if (savedFamily) {
        setFamilyMembers(JSON.parse(savedFamily));
      } else {
        setFamilyMembers([
          {
            id: 'me',
            name: 'Me',
            ageGroup: 'adult',
            gender: 'male',
            isPregnant: false,
            isBreastfeeding: false,
            language: 'english',
            avatar: '🧑‍💻',
          },
        ]);
      }
    } catch {
      setFamilyMembers([]);
    }

    setIsLoadingData(false);
  }, [currentUser, isGuest, authChecked, getGuestStorageKey]);

  // Persist Guest Data in localStorage
  useEffect(() => {
    if (isLoadingData || currentUser || !isGuest) return;
    localStorage.setItem(getGuestStorageKey('reminders'), JSON.stringify(reminders));
  }, [reminders, currentUser, isGuest, isLoadingData, getGuestStorageKey]);

  useEffect(() => {
    if (isLoadingData || currentUser || !isGuest) return;
    localStorage.setItem(getGuestStorageKey('history'), JSON.stringify(scanHistory));
  }, [scanHistory, currentUser, isGuest, isLoadingData, getGuestStorageKey]);

  useEffect(() => {
    if (isLoadingData || currentUser || !isGuest) return;
    localStorage.setItem(getGuestStorageKey('family'), JSON.stringify(familyMembers));
  }, [familyMembers, currentUser, isGuest, isLoadingData, getGuestStorageKey]);

  useEffect(() => {
    if (isLoadingData || currentUser || !isGuest) return;
    localStorage.setItem(getGuestStorageKey('cabinet'), JSON.stringify(cabinetItems));
  }, [cabinetItems, currentUser, isGuest, isLoadingData, getGuestStorageKey]);

  useEffect(() => {
    if (isLoadingData || currentUser || !isGuest) return;
    localStorage.setItem(getGuestStorageKey('chat_history'), JSON.stringify(chatHistory));
  }, [chatHistory, currentUser, isGuest, isLoadingData, getGuestStorageKey]);

  // -- Alarm Checker & Expiry Notification --
  useEffect(() => {
    const interval = setInterval(() => {
      const now = new Date();
      const currentTime = `${now.getHours().toString().padStart(2, '0')}:${now
        .getMinutes()
        .toString()
        .padStart(2, '0')}`;

      const isDueToday = (r: Reminder) => {
        if (r.repeat === 'alternate') {
          const start = new Date(r.createdAt); start.setHours(0,0,0,0);
          const today = new Date(now); today.setHours(0,0,0,0);
          return Math.round((today.getTime()-start.getTime())/86400000) % 2 === 0;
        }
        if (r.repeat === 'custom' && r.customDays?.length) return r.customDays.includes(now.getDay());
        return true;
      };
      const triggered = reminders.find((r) => {
        if (!r.active || !isDueToday(r)) return false;
        const snoozeDue = !!r.snoozedUntil && Date.now() >= r.snoozedUntil && Date.now() - r.snoozedUntil < 12*60*60*1000;
        const timeDue = r.time === currentTime && (!r.snoozedUntil || Date.now() >= r.snoozedUntil);
        return snoozeDue || timeDue;
      });
      if (triggered && !activeAlarm) {
        setActiveAlarm(triggered);
        // Background/tab-hidden alert via service worker notification
        if (document.hidden && notificationPermission === 'granted' && 'serviceWorker' in navigator) {
          navigator.serviceWorker.ready.then((reg) => reg.showNotification(`💊 Dawaai ka time: ${triggered.medicineName}`, {
            body: `${triggered.dose} — app kholkar Taken ya Snooze dabao.`,
            icon: '/icon-192.png', tag: `mediIQ-alarm-${triggered.id}`,
          })).catch(() => {});
        }
      }
    }, 20000);

    if (cabinetItems.length > 0 && notificationPermission === 'granted') {
      const now = new Date();
      cabinetItems.forEach((item) => {
        const expiry = new Date(item.expiryDate);
        const diffTime = expiry.getTime() - now.getTime();
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

        if (diffDays <= 7 && diffDays >= -1) {
          const noteTitle =
            diffDays < 0
              ? `⚠️ EXPIRED: ${item.medicineName}`
              : `⚠️ Expiry Alert: ${item.medicineName}`;
          const noteBody =
            diffDays < 0
              ? 'Throw it away! This medicine has become unsafe.'
              : `Expires in ${diffDays} days. Plan to dispose of it soon.`;

          const key = `expiry_alert_${item.id}_${now.toDateString()}`;
          if (!sessionStorage.getItem(key)) {
            new Notification(noteTitle, { body: noteBody, icon: '/favicon.png' });
            sessionStorage.setItem(key, 'sent');
          }
        }
      });
    }

    return () => clearInterval(interval);
  }, [reminders, activeAlarm, cabinetItems, notificationPermission]);

  // -- Handlers --
  const requestNotificationPermission = async () => {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      const permission = await Notification.requestPermission();
      setNotificationPermission(permission);
    }
  };

  const handleLogin = async () => {
    try {
      await loginWithGoogle();
    } catch (error: any) {
      const code = error?.code || '';
      console.error('Login failed:', code, error?.message);
      if (code === 'auth/popup-closed-by-user') {
        showToast('Sign-in band kar diya gaya. Dobara try karo.');
      } else if (code === 'auth/unauthorized-domain') {
        showToast('Ye domain Firebase me authorized nahi hai. (auth/unauthorized-domain)');
      } else if (code === 'auth/network-request-failed') {
        showToast('Internet connection check karke dobara try karo.');
      } else {
        showToast(`Google sign-in fail ho gaya. Dobara try karo.${code ? ` (${code})` : ''}`);
      }
    }
  };

  const handleGuestContinue = () => {
    setIsGuest(true);
    // Persist guest choice so reminders/alarms are reachable on reopen
    // without a login wall in between (guest data is local to this phone).
    try { localStorage.setItem('mediIQ_guest', '1'); } catch { /* ignore */ }
    localStorage.removeItem('mediScan_is_guest');
  };

  const handleLogout = async () => {
    try {
      await logout();
      // Account data guest me nahi dikhega — saaf state se shuru karo.
      setReminders([]); setScanHistory([]); setCabinetItems([]);
      setFamilyMembers([]); setChatHistory([{ ...WELCOME_MESSAGE, timestamp: Date.now() }]);
      setIsGuest(false);
      try { localStorage.removeItem('mediIQ_guest'); } catch { /* ignore */ }
      showToast('Logout ho gaya. Guest mode me account wala data nahi dikhega.');
      setScannedData(null);
      setCurrentView(AppView.HOME);
      localStorage.removeItem('mediScan_is_guest');
    } catch (error) {
      console.error('Logout failed', error);
    }
  };

  const nextRingTime = (r: Reminder): number => {
    const [h,m] = r.time.split(':').map(Number);
    const d = new Date(); d.setHours(h||9, m||0, 0, 0);
    // Always move to a future occurrence so today's dose never re-rings
    do { d.setDate(d.getDate() + (r.repeat === 'alternate' ? 2 : 1)); }
    while (r.repeat === 'custom' && r.customDays?.length && !r.customDays.includes(d.getDay()));
    return d.getTime();
  };

  const addReminder = (r: Reminder) => {
    if (currentUser) {
      void upsertReminder(currentUser.uid, r);
    } else {
      setReminders((prev) => [...prev, r]);
    }
  };

  const deleteReminder = (id: string) => {
    if (currentUser) {
      void deleteReminderDoc(currentUser.uid, id);
    } else {
      setReminders((prev) => prev.filter((r) => r.id !== id));
    }
  };

  const toggleReminder = (id: string) => {
    const existing = reminders.find((r) => r.id === id);
    if (!existing) return;
    const toggled = { ...existing, active: !existing.active };
    if (currentUser) {
      void upsertReminder(currentUser.uid, toggled);
    } else {
      setReminders((prev) => prev.map((r) => (r.id === id ? toggled : r)));
    }
  };

  const updateReminder = (updated: Reminder) => {
    if (currentUser) {
      void upsertReminder(currentUser.uid, updated);
    } else {
      setReminders((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    }
  };

  const addCabinetItem = (item: CabinetItem) => {
    if (currentUser) {
      void addCabinetItemDoc(currentUser.uid, item);
    } else {
      setCabinetItems((prev) => [...prev, item]);
    }
  };

  const deleteCabinetItem = (id: string) => {
    if (currentUser) {
      void deleteCabinetItemDoc(currentUser.uid, id);
    } else {
      setCabinetItems((prev) => prev.filter((i) => i.id !== id));
    }
  };

  const clearExpiredCabinet = () => {
    const now = new Date();
    const expiredIds = cabinetItems
      .filter((i) => new Date(i.expiryDate) < now)
      .map((i) => i.id);

    if (currentUser) {
      void clearExpiredCabinetDocs(currentUser.uid, expiredIds);
    } else {
      setCabinetItems((prev) => prev.filter((i) => new Date(i.expiryDate) >= now));
    }
  };

  const appendChatMessages = (newMsgs: ChatMessage[]) => {
    if (currentUser) {
      newMsgs.forEach((m) => {
        void addChatMessageDoc(currentUser.uid, m);
      });
    } else {
      setChatHistory((prev) => [...prev, ...newMsgs]);
    }
  };

  const clearChatHistory = () => {
    if (currentUser) {
      void clearChatMessagesDocs(currentUser.uid);
    } else {
      setChatHistory([{ ...WELCOME_MESSAGE, timestamp: Date.now() }]);
    }
  };

  const handleSaveFamilyMember = (member: FamilyMember) => {
    if (currentUser) {
      void upsertFamilyMember(currentUser.uid, member);
    } else {
      setFamilyMembers((prev) => {
        const exists = prev.some((m) => m.id === member.id);
        return exists ? prev.map((m) => (m.id === member.id ? member : m)) : [...prev, member];
      });
    }
  };

  const handleRemoveFamilyMember = (id: string) => {
    if (currentUser) {
      void deleteFamilyMemberDoc(currentUser.uid, id);
    } else {
      setFamilyMembers((prev) => prev.filter((m) => m.id !== id));
    }
  };

  const handleScanComplete = (data: MedicineData, profile: PatientProfile) => {
    const now = Date.now();
    const fourHours = 4 * 60 * 60 * 1000;
    const recentScan = scanHistory.find(
      (item) =>
        item.medicineName.toLowerCase().trim() === data.name.toLowerCase().trim() &&
        now - item.timestamp < fourHours
    );
    setIsPreviouslyScanned(
      scanHistory.some(
        (item) => item.medicineName.toLowerCase().trim() === data.name.toLowerCase().trim()
      )
    );
    setOverdoseWarning(!!recentScan);

    const scanItem: ScanHistoryItem = {
      id: crypto.randomUUID(),
      timestamp: now,
      medicineName: data.name,
      data,
    };

    if (currentUser) {
      void addScanHistoryDoc(currentUser.uid, scanItem);
    } else {
      setScanHistory((prev) => [scanItem, ...prev].slice(0, 20));
    }

    setScannedData(data);
    setPatientProfile(profile);
  };

  const handleClearScanHistory = () => {
    if (currentUser) {
      void clearScanHistoryDocs(currentUser.uid);
    } else {
      setScanHistory([]);
    }
  };

  const openPharmaciesForMedicine = (medName?: string) => {
    setSelectedPharmacyMedicine(medName || null);
    setScannedData(null);
    setCurrentView(AppView.PHARMACIES);
  };

  const handleIntroComplete = () => {
    localStorage.setItem('mediScan_intro_seen', 'true');
    setShowIntro(false);
  };

  // -- Render Flow --
  if (showIntro) {
    return <IntroFlow onComplete={handleIntroComplete} />;
  }

  if (!authChecked && !isGuest) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center">
        <img src="/icon-192.png" alt="MediIQ" width={192} height={192} decoding="async" className="w-20 h-20 rounded-3xl mb-4 shadow-xl" />
        <Brand className="text-3xl" />
      </div>
    );
  }

  if (authChecked && !currentUser && !isGuest) {
    return (
      <>
        {toastMessage && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[200] bg-rose-600 text-white px-5 py-3 rounded-2xl shadow-xl text-xs font-bold">
            {toastMessage}
          </div>
        )}
        <LoginScreen onLogin={handleLogin} onGuest={handleGuestContinue} />
      </>
    );
  }

  const renderContent = () => {
    if (scannedData) {
      return (
        <MedicineResult
          data={scannedData}
          profile={patientProfile}
          isPreviouslyScanned={isPreviouslyScanned}
          overdoseWarning={overdoseWarning}
          onClose={() => setScannedData(null)}
          onAddReminder={(rem) => {
            addReminder(rem);
            setCurrentView(AppView.REMINDERS);
            setScannedData(null);
          }}
          onAddToCabinet={addCabinetItem}
          onFindNearby={(name) => openPharmaciesForMedicine(name)}
          onOpenTools={(tab,medicine)=>{setToolsInit({tab,medicine});setScannedData(null);setCurrentView(AppView.TOOLS);}}
        />
      );
    }

    switch (currentView) {
      case AppView.HOME:
      case AppView.SCANNER:
        return (
          <div className="bg-slate-50 min-h-screen">
            <header className="sticky top-0 z-40 bg-slate-50 px-6 pt-10 pb-4 flex justify-between items-center shadow-sm border-b border-slate-100/50">
              <div className="group cursor-default">
                <div className="flex items-center space-x-2.5">
                  <h1><Brand className="text-4xl" /></h1>
                  <div className="w-2.5 h-2.5 bg-rose-500 rounded-full animate-heartbeat shadow-[0_0_12px_rgba(244,63,94,0.6)]"></div>
                </div>
                <p className="text-[11px] font-bold uppercase tracking-[0.3em] text-slate-600 ml-0.5 mt-1.5">
                  {t('tagline')}
                </p>
              </div>
              <div className="flex items-center gap-2">
              <LangToggle />
              <button
                onClick={() => setCurrentView(AppView.INFO)}
                aria-label="Help, privacy and terms"
                className="w-11 h-11 bg-white flex items-center justify-center rounded-2xl shadow-xl shadow-slate-200/50 border border-slate-50 text-slate-600 hover:text-teal-700 transition-all active:scale-90"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2.5}
                    d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
              </button>
              </div>
            </header>

            <div className="px-6 pb-32 pt-6 max-w-lg mx-auto">
              {isOffline && (
                <div className="mb-6 bg-slate-800 text-white p-4 rounded-2xl flex items-center shadow-lg animate-fade-in">
                  <svg
                    className="w-6 h-6 mr-3 text-slate-400"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M18.364 5.636a9 9 0 010 12.728m0 0l-2.829-2.829m2.829 2.829L21 21M15.536 8.464a5 5 0 010 7.072m0 0l-2.829-2.829m-4.243 2.829a4.978 4.978 0 01-1.414-2.83m-1.414 5.658a9 9 0 01-2.167-9.238m7.824 2.167a1 1 0 111.414 1.414m-1.414-1.414L3 3m8.293 8.293l1.414 1.414"
                    />
                  </svg>
                  <div>
                    <h4 className="text-sm font-bold">{t('offlineTitle')}</h4>
                    <p className="text-[10px] text-slate-400">
                      {t('offlineText')}
                    </p>
                  </div>
                </div>
              )}

              {healthTip && !isOffline && (
                <div className="mb-8 p-6 bg-white border border-teal-50/50 rounded-[2.5rem] flex items-start shadow-xl shadow-teal-900/5 animate-slide-up hover:shadow-teal-900/10 transition-shadow">
                  <div className="w-12 h-12 bg-teal-50 rounded-2xl flex items-center justify-center mr-4 shrink-0 text-2xl shadow-inner">
                    💊
                  </div>
                  <div>
                    <h4 className="text-[10px] font-black text-teal-600/70 uppercase tracking-widest mb-1.5">
                      {t('smartTip')}
                    </h4>
                    <span className="text-sm text-slate-700 font-bold leading-relaxed">{healthTip}</span>
                  </div>
                </div>
              )}

              <Scanner
                familyMembers={familyMembers}
                onScanComplete={handleScanComplete}
                onError={(msg) => showToast(msg)}
              />

              <div className="grid grid-cols-2 gap-4 mt-4">
                <button
                  onClick={() => setCurrentView(AppView.SEARCH)}
                  className="col-span-2 bg-teal-600 text-white p-5 rounded-[2rem] shadow-xl shadow-teal-600/20 border border-teal-500 flex items-center justify-center space-x-3 group active:scale-95 transition-all"
                >
                  <div className="w-10 h-10 bg-white/20 rounded-xl flex items-center justify-center text-xl">
                    🔍
                  </div>
                  <div className="text-left">
                    <h3 className="font-bold text-sm leading-tight">{t('searchCompare')}</h3>
                    <p className="text-[10px] text-teal-100 font-black uppercase tracking-widest mt-0.5">
                      {t('searchCompareSub')}
                    </p>
                  </div>
                </button>

                <button
                  onClick={() => setCurrentView(AppView.CABINET)}
                  className="bg-white text-slate-900 p-5 rounded-[2rem] shadow-xl shadow-slate-200/50 border border-slate-100 flex flex-col items-center justify-center group active:scale-95 transition-all"
                >
                  <div className="w-10 h-10 bg-teal-50 text-teal-600 rounded-2xl flex items-center justify-center text-xl mb-3">
                    🗄️
                  </div>
                  <h3 className="font-bold text-sm leading-tight">{t('cabinet')}</h3>
                  <p className="text-[10px] text-slate-600 font-black uppercase tracking-widest mt-1">
                    {t('cabinetSub')}
                  </p>
                </button>

                <button
                  onClick={() => setCurrentView(AppView.EMERGENCY)}
                  className="bg-white text-slate-900 p-5 rounded-[2rem] shadow-xl shadow-slate-200/50 border border-slate-100 flex flex-col items-center justify-center group active:scale-95 transition-all relative overflow-hidden"
                >
                  <div className="absolute top-0 right-0 p-2 opacity-10 text-3xl">🆘</div>
                  <div className="w-10 h-10 bg-rose-500 text-white rounded-2xl flex items-center justify-center text-xl mb-3 shadow-lg shadow-rose-500/40">
                    ❤️
                  </div>
                  <h3 className="font-bold text-sm leading-tight">{t('lifeSaver')}</h3>
                  <p className="text-[10px] text-slate-600 font-black uppercase tracking-widest mt-1">
                    {t('lifeSaverSub')}
                  </p>
                </button>
              </div>

              <div className="mt-4">
                <button
                  onClick={() => setCurrentView(AppView.DERMA)}
                  className="w-full bg-white text-slate-900 border border-slate-100 p-5 rounded-[2rem] shadow-xl shadow-slate-200/50 flex items-center justify-between group active:scale-95 transition-all relative overflow-hidden"
                >
                  <div className="flex items-center space-x-4 relative z-10">
                    <div className="w-12 h-12 bg-teal-50 rounded-2xl flex items-center justify-center text-2xl">
                      🧬
                    </div>
                    <div className="text-left">
                      <h3 className="font-black text-base leading-tight">{t('derma')}</h3>
                      <p className="text-[10px] text-slate-600 font-black uppercase tracking-widest">
                        {t('dermaSub')}
                      </p>
                    </div>
                  </div>
                  <div className="w-8 h-8 bg-teal-50 text-teal-700 rounded-full flex items-center justify-center relative z-10">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M9 5l7 7-7 7" />
                    </svg>
                  </div>
                </button>
              </div>

              <button onClick={() => { setToolsInit({}); setCurrentView(AppView.TOOLS); }}
                className="w-full mt-4 bg-slate-900 text-white p-5 rounded-[2rem] shadow-xl flex items-center justify-between active:scale-95 transition-all">
                <div className="flex items-center space-x-4">
                  <div className="w-12 h-12 bg-white/15 rounded-2xl flex items-center justify-center text-2xl">🧰</div>
                  <div className="text-left">
                    <h3 className="font-black text-base leading-tight">{t('tools')}</h3>
                    <p className="text-[10px] text-slate-300 font-black uppercase tracking-widest">{t('toolsSub')}</p>
                  </div>
                </div><span className="font-black">›</span>
              </button>
              <a href={`https://wa.me/?text=${encodeURIComponent(lang === 'hi' ? 'Mummy-papa ki dawaai time par yaad dilane ke liye MediIQ try karo — dawaai scan karke Hindi me samjho, reminder lagao, bilkul free: https://www.medilq.xyz/?ref=whatsapp_home' : 'Try MediIQ for family medicine reminders — scan a medicine, understand it in simple words, completely free: https://www.medilq.xyz/?ref=whatsapp_home')}`}
                target="_blank" rel="noopener noreferrer"
                className="w-full mt-4 bg-gradient-to-r from-teal-500 to-emerald-600 text-white p-5 rounded-[2rem] shadow-xl flex items-center justify-between active:scale-95 transition-all">
                <div className="flex items-center space-x-4">
                  <div className="w-12 h-12 bg-white/20 rounded-2xl flex items-center justify-center text-2xl">❤️</div>
                  <div className="text-left">
                    <h3 className="font-black text-base leading-tight">{lang === 'hi' ? 'Parivaar ko bhejo' : 'Share with family'}</h3>
                    <p className="text-[11px] text-teal-50 font-bold">{lang === 'hi' ? 'WhatsApp par free app ka link bhejo' : 'Send the free app link on WhatsApp'}</p>
                  </div>
                </div><span className="font-black">›</span>
              </a>
            </div>
          </div>
        );
      case AppView.TOOLS:
        return <NewFeatures user={currentUser} onBack={() => setCurrentView(AppView.HOME)} initialTab={toolsInit.tab} initialMedicine={toolsInit.medicine} />;
      case AppView.PHARMACIES:
        return (
          <MedicalStoreLocator
            onBack={() => {
              setSelectedPharmacyMedicine(null);
              setCurrentView(AppView.HOME);
            }}
            initialMedicineName={selectedPharmacyMedicine}
          />
        );
      case AppView.SEARCH:
        return (
          <MedicineSearch
            onBack={() => setCurrentView(AppView.HOME)}
            onFindNearby={(name) => openPharmaciesForMedicine(name)}
          />
        );
      case AppView.REMINDERS:
        return (
          <div className="pb-24 bg-slate-50 min-h-screen">
            <Reminders
              reminders={reminders}
              addReminder={addReminder}
              updateReminder={updateReminder}
              deleteReminder={deleteReminder}
              toggleReminder={toggleReminder}
              notificationPermission={notificationPermission}
              onRequestNotificationPermission={requestNotificationPermission}
            />
          </div>
        );
      case AppView.CABINET:
        return (
          <ExpiryCabinet
            items={cabinetItems}
            onDeleteItem={deleteCabinetItem}
            onClearExpired={clearExpiredCabinet}
          />
        );
      case AppView.EMERGENCY:
        return (
          <EmergencyWallpaper
            onBack={() => setCurrentView(AppView.HOME)}
            userDisplayName={currentUser?.displayName || undefined}
          />
        );
      case AppView.DERMA:
        return <DermaScanner onBack={() => setCurrentView(AppView.HOME)} />;
      case AppView.HISTORY:
        return (
          <div className="pb-24 bg-slate-50 min-h-screen">
            <History
              history={scanHistory}
              onSelectItem={(data) => {
                setScannedData(data);
                setOverdoseWarning(false);
                setIsPreviouslyScanned(true);
              }}
              onClearHistory={handleClearScanHistory}
            />
          </div>
        );
      case AppView.DOCTOR_AI:
        return (
          <DoctorAI
            messages={chatHistory}
            onAppendMessages={appendChatMessages}
            onClearChat={clearChatHistory}
            scanHistory={scanHistory}
          />
        );
      case AppView.INFO:
        return (
          <div className="pb-24 bg-slate-50 min-h-screen">
            <LegalAndHelp />
          </div>
        );
      case AppView.PROFILE:
        return (
          <div className="pb-24 bg-slate-50 min-h-screen">
            <Profile
              familyMembers={familyMembers}
              onSaveMember={handleSaveFamilyMember}
              onRemoveMember={handleRemoveFamilyMember}
              user={currentUser}
              onLogin={handleLogin}
              onLogout={handleLogout}
            />
          </div>
        );
      default:
        return <div className="p-10 text-center">View not found</div>;
    }
  };

  return (
    <>
      {/* Desktop side panels (hidden on mobile) */}
      <aside className="hidden lg:flex fixed inset-y-0 left-0 w-[calc(50%-14rem)] flex-col justify-center px-14 text-white pointer-events-none z-0" aria-hidden="true">
        <p className="text-5xl font-extrabold"><span className="text-white">Medi</span><span className="text-teal-300">IQ</span></p>
        <p className="mt-3 text-teal-100/90 font-semibold max-w-xs leading-relaxed">
          Your AI health companion — scan medicines, set reminders, find nearby medical stores.
        </p>
        <ul className="mt-8 space-y-3 text-sm font-bold text-teal-50/90">
          <li>💊 Medicine scanning & safety checks</li>
          <li>⏰ Reminders for you and your family</li>
          <li>🏥 Nearby medical stores with directions</li>
        </ul>
      </aside>
      <aside className="hidden lg:flex fixed inset-y-0 right-0 w-[calc(50%-14rem)] flex-col justify-center px-14 text-white pointer-events-none z-0" aria-hidden="true">
        <p className="text-sm font-bold text-teal-100/90 max-w-xs leading-relaxed">
          MediIQ gives health information only. It is not a substitute for professional medical
          advice, diagnosis or treatment. In an emergency, call your local emergency number.
        </p>
      </aside>
    <div className="max-w-md mx-auto min-h-screen relative shadow-2xl overflow-hidden font-sans text-slate-800 bg-slate-50 md:my-6 md:min-h-[calc(100dvh-3rem)] md:rounded-[2.5rem] md:border md:border-white/40">
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {toastMessage && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[150] max-w-sm bg-slate-900 text-white px-5 py-3 rounded-2xl shadow-xl text-xs font-bold flex items-center space-x-3">
          <span>{toastMessage}</span>
          <button onClick={() => setToastMessage(null)} aria-label="Dismiss message" className="text-slate-300 font-black px-1">
            ✕
          </button>
        </div>
      )}

      <main ref={mainRef} className="min-h-screen relative z-10 overflow-y-auto hide-scrollbar bg-slate-50">
        <Suspense fallback={<div className="p-6 space-y-4" aria-label={t('loading')}><div className="h-8 w-2/3 bg-slate-200 rounded-xl animate-pulse"/><div className="h-32 bg-slate-100 rounded-3xl animate-pulse"/><div className="h-32 bg-slate-100 rounded-3xl animate-pulse"/><div className="h-16 bg-slate-100 rounded-3xl animate-pulse"/></div>}>{renderContent()}</Suspense>
      </main>

      {activeAlarm && (
        <AlarmRingingModal
          reminder={activeAlarm}
          onTake={() => {
            // Sirf aaj ki dose taken — alarm active rehta hai, kal phir bajega
            updateReminder({ ...activeAlarm, active: true, snoozedUntil: nextRingTime(activeAlarm) });
            setActiveAlarm(null);
            const week = takenThisWeek(logDose(activeAlarm.id, 'taken'));
            showToast(week > 1 ? `Dose taken ✓ Is hafte ${week} dose record hue.` : 'Dose taken ✓ Kal phir yaad dilayenge.');
          }}
          onSnooze={(minutes: number) => {
            updateReminder({ ...activeAlarm, active: true, snoozedUntil: Date.now() + minutes * 60000 });
            setActiveAlarm(null);
            logDose(activeAlarm.id, 'snoozed');
            showToast(`Snooze ${minutes} minute — phir bajega.`);
          }}
          onSkip={() => {
            logDose(activeAlarm.id, 'skipped');
            updateReminder({ ...activeAlarm, active: true, snoozedUntil: nextRingTime(activeAlarm) });
            setActiveAlarm(null);
          }}
          notificationPermission={notificationPermission}
        />
      )}

      {!scannedData && !activeAlarm && (
        <div className="fixed bottom-0 left-0 right-0 max-w-md mx-auto z-[100] bg-white border-t border-slate-100 shadow-[0_-5px_20px_rgba(0,0,0,0.05)] pb-safe">
          <nav className="flex justify-around items-center px-1.5 py-2.5">
            {[
              {
                view: AppView.HOME,
                icon: 'M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z M15 13a3 3 0 11-6 0 3 3 0 016 0z',
                label: t('home'),
              },
              {
                view: AppView.PHARMACIES,
                icon: 'M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z M15 11a3 3 0 11-6 0 3 3 0 016 0z',
                label: t('stores'),
              },
              {
                view: AppView.REMINDERS,
                icon: 'M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9',
                label: t('reminders'),
              },
              {
                view: AppView.DOCTOR_AI,
                icon: 'M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z',
                label: t('doctor'),
              },
              {
                view: AppView.HISTORY,
                icon: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
                label: t('history'),
              },
              {
                view: AppView.PROFILE,
                icon: 'M5.121 17.804A13.937 13.937 0 0112 16c2.5 0 4.847.655 6.879 1.804M15 10a3 3 0 11-6 0 3 3 0 016 0zm6 2a9 9 0 11-18 0 9 9 0 0118 0z',
                label: t('profile'),
              },
            ].map((item) => {
              const isActive =
                currentView === item.view ||
                (item.view === AppView.HOME &&
                  (currentView === AppView.SCANNER ||
                    currentView === AppView.DERMA ||
                    currentView === AppView.SEARCH));
              return (
                <button
                  key={item.label}
                  onClick={() => setCurrentView(item.view)}
                  aria-label={item.label}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex flex-1 flex-col items-center justify-center py-1 rounded-xl transition-all duration-300 ${
                    isActive ? 'text-teal-700' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <div
                    className={`mb-1 p-2 rounded-2xl transition-colors duration-200 ${
                      isActive ? 'bg-teal-600 text-white shadow-lg' : 'text-slate-500'
                    }`}
                  >
                    <svg
                      className={`w-5 h-5 ${isActive ? 'stroke-2' : 'stroke-[1.5]'}`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d={item.icon} />
                    </svg>
                  </div>
                  <span className={`text-[10px] tracking-wide ${isActive ? 'font-black' : 'font-bold'}`}>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      )}
    </div>
    </>
  );
};

export default App;
