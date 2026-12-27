// Local-first dose log: records taken/skipped/snoozed by reminder id only.
// No medicine names are stored here. Guest and signed-in both work offline.
export type DoseStatus = 'taken' | 'skipped' | 'snoozed';
export interface DoseLogEntry { reminderId: string; date: string; status: DoseStatus; at: number }

const KEY = 'mediScan_dose_log';

export const localDate = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const loadDoseLog = (): DoseLogEntry[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((e) => e && e.reminderId && e.date && e.status) : [];
  } catch { return []; }
};

export const logDose = (reminderId: string, status: DoseStatus): DoseLogEntry[] => {
  const today = localDate();
  const cutoff = Date.now() - 180 * 24 * 60 * 60 * 1000;
  let log = loadDoseLog().filter((e) => e.at > cutoff);
  // Dedupe: one taken record per reminder per day.
  if (status === 'taken' && log.some((e) => e.reminderId === reminderId && e.date === today && e.status === 'taken')) return log;
  log = [...log, { reminderId, date: today, status, at: Date.now() }];
  try { localStorage.setItem(KEY, JSON.stringify(log)); } catch { /* storage full/private */ }
  return log;
};

export const takenThisWeek = (log = loadDoseLog()): number => {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  return log.filter((e) => e.status === 'taken' && e.at > cutoff).length;
};
