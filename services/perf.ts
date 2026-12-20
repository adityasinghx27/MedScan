// Halka Web Vitals + error monitoring (koi third-party script nahi).
// Sirf numbers jaate hain, personal data nahi.
export function initPerfMonitoring() {
  try {
    let lcp = 0, cls = 0, inp = 0;
    const po = (type: string, cb: (e: any) => void) => {
      try { new PerformanceObserver((l) => l.getEntries().forEach(cb)).observe({ type, buffered: true } as any); } catch {}
    };
    po('largest-contentful-paint', (e) => { lcp = Math.round(e.startTime); });
    po('layout-shift', (e) => { if (!e.hadRecentInput) cls += e.value; });
    po('event', (e) => { if (e.duration > inp) inp = Math.round(e.duration); });
    const send = () => {
      const body = JSON.stringify({ lcp, cls: Math.round(cls * 1000) / 1000, inp, path: location.pathname });
      navigator.sendBeacon?.('/api/config', new Blob([body], { type: 'application/json' }));
    };
    addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') send(); });
    const report = (message: string) => {
      const body = JSON.stringify({ kind: 'error', message: String(message).slice(0, 200), path: location.pathname });
      navigator.sendBeacon?.('/api/config', new Blob([body], { type: 'application/json' }));
    };
    addEventListener('error', (e) => report(e.message || 'error'));
    addEventListener('unhandledrejection', (e: any) => report(e?.reason?.message || 'unhandledrejection'));
  } catch {}
}
