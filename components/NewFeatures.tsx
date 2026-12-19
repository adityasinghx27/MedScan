import React, { useEffect, useMemo, useState } from 'react';
import { useLang } from '../services/i18n.tsx';
import { checkInteractions, getGenericInfo, explainDocument } from '../services/geminiService.ts';
import type { InteractionCheckResult, GenericInfo, DocumentExplanation, DiaryEntry, User } from '../types.ts';
import { subscribeDiary, upsertDiaryDoc, deleteDiaryDoc } from '../services/firestoreService.ts';

type Tab = 'interaction' | 'generic' | 'prescription' | 'report' | 'diary';
const DISCLAIMER_HI = '⚠️ Ye sirf jaankari hai, doctor ki salah nahi. Dawaai shuru/band/badlane se pehle doctor ya pharmacist se zaroor poochho.';
const DISCLAIMER_EN = '⚠️ Information only, not medical advice. Ask your doctor or pharmacist before starting, stopping or changing any medicine.';

const compress = (file: File): Promise<string> => new Promise((resolve, reject) => {
  if (file.type === 'application/pdf') {
    if (file.size > 4_500_000) { reject(new Error('PDF 4.5 MB se chhoti bhejo.')); return; }
    const r = new FileReader(); r.onloadend = () => resolve(r.result as string); r.onerror = reject; r.readAsDataURL(file); return;
  }
  const url = URL.createObjectURL(file); const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', 0.82));
  };
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Photo padh nahi paye, dusri photo bhejo.')); };
  img.src = url;
});

const Card: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="bg-white rounded-[2rem] shadow-xl shadow-slate-200/50 border border-slate-100 p-5 space-y-4">{children}</div>
);
const Disclaimer: React.FC<{ hi: boolean; extra?: string }> = ({ hi, extra }) => (
  <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-sm font-bold text-amber-900">
    {extra || (hi ? DISCLAIMER_HI : DISCLAIMER_EN)}
  </div>
);

export default function NewFeatures({ user, onBack, initialTab, initialMedicine }: {
  user: User | null; onBack: () => void; initialTab?: Tab; initialMedicine?: string;
}) {
  const { lang } = useLang(); const hi = lang === 'hi';
  const [tab, setTab] = useState<Tab>(initialTab || 'interaction');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [meds, setMeds] = useState<string[]>([initialMedicine || '', '']);
  const [interaction, setInteraction] = useState<InteractionCheckResult | null>(null);
  const [genericName, setGenericName] = useState(initialMedicine || '');
  const [generic, setGeneric] = useState<GenericInfo | null>(null);
  const [doc, setDoc] = useState<DocumentExplanation | null>(null);
  const [files, setFiles] = useState<string[]>([]);

  // Diary (local hamesha; signed-in par Firestore try, rules publish na ho to local)
  const localKey = 'mediScan_diary';
  const [diary, setDiary] = useState<DiaryEntry[]>(() => {
    try { return JSON.parse(localStorage.getItem(localKey) || '[]'); } catch { return []; }
  });
  const [diaryCloud, setDiaryCloud] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ date: today, water: '', sys: '', dia: '', sugar: '', note: '' });

  useEffect(() => { try { localStorage.setItem(localKey, JSON.stringify(diary)); } catch {} }, [diary]);
  useEffect(() => {
    if (!user) return;
    const unsub = subscribeDiary(user.uid, (items) => {
      setDiaryCloud(true);
      setDiary((prev) => {
        const ids = new Set(items.map((i) => i.id));
        return [...items, ...prev.filter((i) => !ids.has(i.id))].sort((a, b) => b.date.localeCompare(a.date));
      });
    }, () => setDiaryCloud(false));
    return unsub;
  }, [user]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e: any) { setError(e?.message || 'Kuch gadbad ho gayi, dobara try karo.'); }
    finally { setBusy(false); }
  };

  const saveDiary = () => {
    const entry: DiaryEntry = {
      id: `diary-${form.date}`, date: form.date, createdAt: Date.now(),
      waterGlasses: form.water ? Number(form.water) : undefined,
      bpSystolic: form.sys ? Number(form.sys) : undefined,
      bpDiastolic: form.dia ? Number(form.dia) : undefined,
      sugarMgDl: form.sugar ? Number(form.sugar) : undefined,
      note: form.note || undefined,
    };
    setDiary((prev) => [entry, ...prev.filter((d) => d.id !== entry.id)].sort((a, b) => b.date.localeCompare(a.date)));
    if (user) upsertDiaryDoc(user.uid, entry).then(() => setDiaryCloud(true)).catch(() => setDiaryCloud(false));
  };
  const removeDiary = (id: string) => {
    setDiary((prev) => prev.filter((d) => d.id !== id));
    if (user) deleteDiaryDoc(user.uid, id).catch(() => {});
  };
  const graph = useMemo(() => [...diary].slice(0, 14).reverse(), [diary]);
  const maxSugar = Math.max(100, ...graph.map((d) => d.sugarMgDl || 0));
  const maxWater = Math.max(8, ...graph.map((d) => d.waterGlasses || 0));

  const tabs: { id: Tab; icon: string; label: string }[] = [
    { id: 'interaction', icon: '⚖️', label: hi ? 'Saath le sakte?' : 'Interaction' },
    { id: 'generic', icon: '💸', label: hi ? 'Sasti generic' : 'Generic' },
    { id: 'prescription', icon: '📝', label: hi ? 'Parchi samjho' : 'Prescription' },
    { id: 'report', icon: '🩸', label: hi ? 'Report samjho' : 'Report' },
    { id: 'diary', icon: '📔', label: hi ? 'Sehat diary' : 'Diary' },
  ];
  const sevColor = interaction?.severity === 'Dangerous' ? 'bg-rose-600' : interaction?.severity === 'Warning' ? 'bg-amber-500' : interaction?.severity === 'Safe' ? 'bg-emerald-600' : 'bg-slate-500';

  return (
    <div className="p-6 pb-32 max-w-lg mx-auto bg-slate-50 min-h-screen">
      <button onClick={onBack} className="font-black text-teal-700 mb-4">← {hi ? 'Wapas' : 'Back'}</button>
      <h2 className="text-3xl font-extrabold text-slate-900">{hi ? 'Naye tools' : 'New tools'}</h2>
      <p className="text-sm text-slate-600 font-bold mt-1 mb-5">{hi ? 'Dawaai saath lene, sasti generic, parchi/report samajhne aur sehat diary ke liye.' : 'Interaction check, cheaper generics, prescription/report explainer and health diary.'}</p>

      <div className="flex gap-2 overflow-x-auto pb-2 mb-4">
        {tabs.map((tb) => (
          <button key={tb.id} onClick={() => { setTab(tb.id); setError(''); setDoc(null); setFiles([]); }}
            className={`shrink-0 px-4 py-2.5 rounded-full text-xs font-black ${tab === tb.id ? 'bg-teal-600 text-white shadow' : 'bg-white text-slate-600 border border-slate-200'}`}>
            {tb.icon} {tb.label}
          </button>
        ))}
      </div>

      {error && <div className="bg-rose-50 border border-rose-200 text-rose-700 font-bold text-sm rounded-2xl p-4 mb-4">{error}</div>}

      {tab === 'interaction' && (
        <Card>
          <h3 className="font-black text-lg">{hi ? 'Do ya zyada dawaaiyan saath le sakte hain?' : 'Can these medicines be taken together?'}</h3>
          {meds.map((m, i) => (
            <div key={i} className="flex gap-2">
              <input value={m} onChange={(e) => setMeds(meds.map((x, j) => j === i ? e.target.value : x))}
                placeholder={`${hi ? 'Dawaai' : 'Medicine'} ${i + 1}`} className="flex-1 border border-slate-200 rounded-xl px-4 py-3 font-bold" />
              {meds.length > 2 && <button aria-label="Remove" onClick={() => setMeds(meds.filter((_, j) => j !== i))} className="font-black text-rose-500 px-2">✕</button>}
            </div>
          ))}
          {meds.length < 6 && <button onClick={() => setMeds([...meds, ''])} className="font-black text-teal-700 text-sm">+ {hi ? 'Ek aur dawaai' : 'Add medicine'}</button>}
          <button disabled={busy} onClick={() => run(async () => setInteraction(await checkInteractions(meds.filter((m) => m.trim()))))}
            className="w-full bg-teal-600 text-white font-black py-3.5 rounded-2xl disabled:opacity-50">
            {busy ? (hi ? 'Check ho raha hai…' : 'Checking…') : (hi ? 'Check karo' : 'Check')}
          </button>
          {interaction && (
            <div className="space-y-3">
              <span className={`${sevColor} text-white font-black px-3 py-1 rounded-full text-xs`}>{interaction.severity}</span>
              <p className="font-bold text-slate-800">{interaction.summary}</p>
              {interaction.pairs?.map((pr, i) => (
                <div key={i} className="bg-slate-50 rounded-2xl p-4"><p className="font-black">{pr.medicines}</p><p className="text-sm font-bold text-slate-700 mt-1">{pr.risk}</p><p className="text-sm font-bold text-teal-800 mt-1">{pr.advice}</p></div>
              ))}
              <p className="font-bold text-slate-800">{interaction.advice}</p>
              <Disclaimer hi={hi} extra={interaction.disclaimer} />
            </div>
          )}
          {!interaction && <Disclaimer hi={hi} />}
        </Card>
      )}

      {tab === 'generic' && (
        <Card>
          <h3 className="font-black text-lg">{hi ? 'Wahi dawaai saste generic naam se' : 'Same medicine, cheaper generic'}</h3>
          <input value={genericName} onChange={(e) => setGenericName(e.target.value)} placeholder={hi ? 'Dawaai ka naam likho' : 'Medicine name'}
            className="w-full border border-slate-200 rounded-xl px-4 py-3 font-bold" />
          <button disabled={busy || !genericName.trim()} onClick={() => run(async () => setGeneric(await getGenericInfo(genericName.trim())))}
            className="w-full bg-teal-600 text-white font-black py-3.5 rounded-2xl disabled:opacity-50">
            {busy ? (hi ? 'Dhundh raha hai…' : 'Finding…') : (hi ? 'Generic batao' : 'Show generic')}
          </button>
          {generic && (
            <div className="space-y-3">
              <div className="bg-teal-50 rounded-2xl p-4"><p className="text-xs font-black text-teal-700 uppercase">{hi ? 'Generic (salt) naam' : 'Generic (salt) name'}</p>
                <p className="font-black text-lg mt-1">{generic.genericName} {generic.strength}</p></div>
              {generic.cheaperOptions?.length > 0 && <div><p className="font-black">{hi ? 'Saste vikalp (naam)' : 'Cheaper options'}</p>
                <ul className="list-disc ml-5 font-bold text-slate-700">{generic.cheaperOptions.map((o, i) => <li key={i}>{o}</li>)}</ul></div>}
              <p className="font-bold text-slate-700">🏥 {generic.janAushadhi}</p>
              <p className="font-bold text-slate-700">{hi ? 'Keemat har dukaan/company par alag hoti hai — dukaan par poochhkar compare karo.' : 'Price varies by store/company — compare at the store.'}</p>
              <p className="font-bold text-amber-800">{generic.caution}</p>
              <Disclaimer hi={hi} extra={generic.disclaimer} />
            </div>
          )}
          {!generic && <Disclaimer hi={hi} />}
        </Card>
      )}

      {(tab === 'prescription' || tab === 'report') && (
        <Card>
          <h3 className="font-black text-lg">{tab === 'prescription' ? (hi ? 'Doctor ki parchi asaan bhasha me' : 'Prescription in simple words') : (hi ? 'Khoon/lab report asaan bhasha me' : 'Lab report in simple words')}</h3>
          <label className="block border-2 border-dashed border-teal-300 rounded-2xl p-6 text-center font-black text-teal-700 cursor-pointer">
            📷 {hi ? 'Photo ya PDF chuno (3 tak)' : 'Choose photo or PDF (up to 3)'}
            <input type="file" accept="image/*,application/pdf" multiple className="sr-only"
              onChange={(e) => run(async () => {
                const sel = Array.from(e.target.files || []).slice(0, 3);
                setFiles(await Promise.all(sel.map(compress)));
              })} />
          </label>
          {files.length > 0 && <p className="font-bold text-slate-600 text-sm">{files.length} {hi ? 'file taiyaar hai' : 'file(s) ready'}</p>}
          <button disabled={busy || files.length === 0} onClick={() => run(async () => setDoc(await explainDocument(files, tab)))}
            className="w-full bg-teal-600 text-white font-black py-3.5 rounded-2xl disabled:opacity-50">
            {busy ? (hi ? 'Samjha raha hai…' : 'Explaining…') : (hi ? 'Samjhao' : 'Explain')}
          </button>
          {doc && (
            <div className="space-y-3">
              <h4 className="font-black text-lg">{doc.title}</h4>
              <p className="font-bold text-slate-800">{doc.summary}</p>
              {doc.items?.map((it, i) => (
                <div key={i} className={`rounded-2xl p-4 ${it.flag && /dhyaan|above|below|high|low/i.test(it.flag) ? 'bg-amber-50 border border-amber-200' : 'bg-slate-50'}`}>
                  <p className="font-black">{it.heading} {it.flag ? <span className="text-xs text-amber-700">({it.flag})</span> : null}</p>
                  <p className="text-sm font-bold text-slate-700 mt-1">{it.detail}</p>
                </div>
              ))}
              {doc.questionsForDoctor?.length > 0 && <div><p className="font-black">{hi ? 'Doctor se ye poochho' : 'Ask your doctor'}</p>
                <ul className="list-disc ml-5 font-bold text-slate-700">{doc.questionsForDoctor.map((q, i) => <li key={i}>{q}</li>)}</ul></div>}
              <Disclaimer hi={hi} extra={doc.disclaimer} />
            </div>
          )}
          {!doc && <Disclaimer hi={hi} extra={tab === 'report' ? (hi ? '⚠️ Ye report ki jaankari hai, bimari ka pakka pata (diagnosis) nahi. Report doctor ko zaroor dikhao.' : '⚠️ This explains the report only — it is not a diagnosis. Always show the report to your doctor.') : undefined} />}
        </Card>
      )}

      {tab === 'diary' && (
        <div className="space-y-4">
          <Card>
            <h3 className="font-black text-lg">📔 {hi ? 'Paani / BP / Sugar diary' : 'Water / BP / Sugar diary'}</h3>
            <p className="text-xs font-bold text-slate-500">{user ? (diaryCloud ? (hi ? 'Account me save ho raha hai ✓' : 'Saving to your account ✓') : (hi ? 'Abhi phone me save hai (cloud jald)' : 'Saved on this phone for now')) : (hi ? 'Guest mode: sirf is phone me save hoga' : 'Guest mode: saved on this phone only')}</p>
            <label className="block font-black text-sm">{hi ? 'Tareekh' : 'Date'}
              <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className="mt-1 w-full border border-slate-200 rounded-xl px-4 py-3 font-bold" /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="font-black text-sm">💧 {hi ? 'Paani (glass)' : 'Water (glasses)'}
                <input type="number" min="0" max="50" value={form.water} onChange={(e) => setForm({ ...form, water: e.target.value })} className="mt-1 w-full border border-slate-200 rounded-xl px-4 py-3 font-bold" /></label>
              <label className="font-black text-sm">🩸 Sugar (mg/dL)
                <input type="number" min="20" max="1000" value={form.sugar} onChange={(e) => setForm({ ...form, sugar: e.target.value })} className="mt-1 w-full border border-slate-200 rounded-xl px-4 py-3 font-bold" /></label>
              <label className="font-black text-sm">BP upar (systolic)
                <input type="number" min="40" max="300" value={form.sys} onChange={(e) => setForm({ ...form, sys: e.target.value })} className="mt-1 w-full border border-slate-200 rounded-xl px-4 py-3 font-bold" /></label>
              <label className="font-black text-sm">BP neeche (diastolic)
                <input type="number" min="20" max="200" value={form.dia} onChange={(e) => setForm({ ...form, dia: e.target.value })} className="mt-1 w-full border border-slate-200 rounded-xl px-4 py-3 font-bold" /></label>
            </div>
            <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder={hi ? 'Note (jaise: khana khane ke baad)' : 'Note (e.g. after food)'}
              className="w-full border border-slate-200 rounded-xl px-4 py-3 font-bold" />
            <button onClick={saveDiary} className="w-full bg-teal-600 text-white font-black py-3.5 rounded-2xl">{hi ? 'Save karo' : 'Save'}</button>
            <Disclaimer hi={hi} extra={hi ? '⚠️ Diary sirf record hai. BP/Sugar baar-baar zyada aaye to doctor ko dikhao, khud dawaai mat badlo.' : '⚠️ Diary is only a record. If BP/sugar is repeatedly high, see a doctor; do not change medicine yourself.'} />
          </Card>

          {graph.length > 0 && (
            <Card>
              <h4 className="font-black">{hi ? 'Pichhle dinon ka graph' : 'Recent days graph'}</h4>
              <p className="text-xs font-bold text-slate-500">🩸 Sugar</p>
              <div className="flex items-end gap-1 h-24">{graph.map((d) => (
                <div key={d.id} title={`${d.date}: ${d.sugarMgDl ?? '-'}`} className="flex-1 bg-rose-400 rounded-t" style={{ height: `${Math.max(4, ((d.sugarMgDl || 0) / maxSugar) * 100)}%` }} />))}</div>
              <p className="text-xs font-bold text-slate-500">💧 {hi ? 'Paani' : 'Water'}</p>
              <div className="flex items-end gap-1 h-16">{graph.map((d) => (
                <div key={d.id} title={`${d.date}: ${d.waterGlasses ?? '-'}`} className="flex-1 bg-sky-400 rounded-t" style={{ height: `${Math.max(4, ((d.waterGlasses || 0) / maxWater) * 100)}%` }} />))}</div>
            </Card>
          )}

          {diary.map((d) => (
            <div key={d.id} className="bg-white rounded-2xl border border-slate-100 shadow p-4 flex justify-between">
              <div className="font-bold text-slate-700 text-sm">
                <p className="font-black text-slate-900">{d.date}</p>
                <p>{[d.waterGlasses != null && `💧 ${d.waterGlasses}`, (d.bpSystolic || d.bpDiastolic) && `BP ${d.bpSystolic ?? '-'}/${d.bpDiastolic ?? '-'}`, d.sugarMgDl != null && `🩸 ${d.sugarMgDl}`, d.note].filter(Boolean).join('  ·  ')}</p>
              </div>
              <button aria-label="Delete" onClick={() => removeDiary(d.id)} className="text-rose-500 font-black px-2">✕</button>
            </div>
          ))}
          {diary.length === 0 && <p className="text-center font-bold text-slate-500">{hi ? 'Abhi koi record nahi. Aaj ka pehla record likho.' : 'No records yet. Add today’s first entry.'}</p>}
        </div>
      )}
    </div>
  );
}
