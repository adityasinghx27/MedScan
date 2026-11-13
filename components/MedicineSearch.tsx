import React, { useState } from 'react';
import { analyzeTextQuery } from '../services/geminiService.ts';
import { GroundingLink, PatientProfile } from '../types.ts';

interface MedicineSearchProps {
  onBack: () => void;
  onFindNearby?: (medicineName: string) => void;
}

const MedicineSearch: React.FC<MedicineSearchProps> = ({ onBack, onFindNearby }) => {
  const [med1, setMed1] = useState('');
  const [med2, setMed2] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [groundingLinks, setGroundingLinks] = useState<GroundingLink[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const defaultProfile: PatientProfile = {
    ageGroup: 'adult',
    gender: 'male',
    isPregnant: false,
    isBreastfeeding: false,
    language: 'english',
  };

  const handleSearch = async () => {
    if (!med1.trim()) return;

    const query = med2.trim() ? `Compare ${med1.trim()} and ${med2.trim()}` : `Tell me about ${med1.trim()}`;

    setLoading(true);
    setResult(null);
    setGroundingLinks([]);
    setErrorMsg(null);

    try {
      const response = await analyzeTextQuery(query, defaultProfile);
      setResult(response.text);
      setGroundingLinks(response.groundingLinks || []);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Search failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const renderMarkdown = (text: string) => {
    return text.split('\n').map((line, i) => {
      if (line.startsWith('###')) {
        return (
          <h3 key={i} className="text-lg font-black text-slate-800 mt-4 mb-2">
            {line.replace(/###/g, '').trim()}
          </h3>
        );
      }
      if (line.startsWith('**')) {
        return (
          <p key={i} className="font-bold text-slate-900 mt-2">
            {line.replace(/\*\*/g, '')}
          </p>
        );
      }
      if (line.startsWith('- ') || line.startsWith('* ')) {
        return (
          <li key={i} className="ml-4 text-slate-700 mb-1">
            {line.slice(2).replace(/\*\*/g, '').trim()}
          </li>
        );
      }
      return (
        <p key={i} className="text-slate-600 mb-2 leading-relaxed">
          {line}
        </p>
      );
    });
  };

  return (
    <div className="min-h-screen bg-slate-50 pb-24 animate-fade-in relative z-50">
      <div className="sticky top-0 z-40 bg-white/80 backdrop-blur-md px-6 py-4 flex items-center justify-between border-b border-slate-100">
        <button onClick={onBack} className="flex items-center text-slate-500 font-bold">
          <svg className="w-5 h-5 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" />
          </svg>
          Home
        </button>
        <h2 className="text-lg font-black text-blue-600 tracking-tight">Search & Compare</h2>
      </div>

      <div className="p-6 space-y-6">
        <div className="bg-white p-6 rounded-[2.5rem] shadow-xl border border-blue-50">
          <div className="w-16 h-16 bg-blue-50 rounded-2xl flex items-center justify-center text-3xl mb-6 mx-auto shadow-inner">
            💊
          </div>

          <h3 className="text-center font-black text-slate-900 text-xl mb-6">
            Enter Medicine Names
          </h3>

          <div className="space-y-4">
            <div className="space-y-2">
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">
                Medicine 1 (Required)
              </label>
              <input
                type="text"
                value={med1}
                onChange={(e) => setMed1(e.target.value)}
                placeholder="e.g. Paracetamol"
                className="w-full bg-slate-50 p-4 rounded-xl border border-slate-200 font-bold text-slate-900 focus:ring-2 focus:ring-blue-500 outline-none transition-all"
              />
            </div>

            <div className="relative flex py-2 items-center justify-center">
              <div className="h-px bg-slate-100 w-full"></div>
              <span className="px-3 text-[10px] text-slate-400 font-bold uppercase tracking-widest bg-white">
                VS (Optional)
              </span>
              <div className="h-px bg-slate-100 w-full"></div>
            </div>

            <div className="space-y-2">
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">
                Medicine 2 (Compare)
              </label>
              <input
                type="text"
                value={med2}
                onChange={(e) => setMed2(e.target.value)}
                placeholder="e.g. Ibuprofen"
                className="w-full bg-slate-50 p-4 rounded-xl border border-slate-200 font-bold text-slate-900 focus:ring-2 focus:ring-blue-500 outline-none transition-all"
              />
            </div>

            {errorMsg && (
              <div className="bg-rose-50 border border-rose-200 text-rose-700 p-3 rounded-xl text-xs font-bold">
                {errorMsg}
              </div>
            )}

            <button
              onClick={handleSearch}
              disabled={loading || !med1.trim()}
              className={`w-full py-5 rounded-2xl font-black text-sm uppercase tracking-widest shadow-lg transition-all flex items-center justify-center space-x-2 mt-4 ${
                loading || !med1.trim()
                  ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
                  : 'bg-blue-600 text-white hover:scale-[1.02] active:scale-95 shadow-blue-500/30'
              }`}
            >
              {loading ? 'Searching & Analyzing...' : med2.trim() ? 'Compare Medicines' : 'Get Info'}
            </button>
          </div>
        </div>

        {result && (
          <div className="bg-white p-7 rounded-[2.5rem] shadow-sm border border-slate-100 animate-slide-up space-y-5">
            <div className="prose prose-sm max-w-none text-slate-600">{renderMarkdown(result)}</div>

            {groundingLinks.length > 0 && (
              <div className="pt-4 border-t border-slate-100 space-y-2">
                <span className="block text-[10px] font-black text-slate-400 uppercase tracking-widest">
                  Grounded Medical Web Sources
                </span>
                <div className="space-y-1.5">
                  {groundingLinks.map((link, idx) => (
                    <a
                      key={`${link.uri}_${idx}`}
                      href={link.uri}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between p-3 rounded-xl bg-slate-50 hover:bg-blue-50 border border-slate-200/70 text-xs font-bold text-blue-700 transition-colors"
                    >
                      <span className="truncate pr-2">🔗 {link.title}</span>
                      <span className="shrink-0">↗</span>
                    </a>
                  ))}
                </div>
              </div>
            )}

            {onFindNearby && med1.trim() && (
              <button
                onClick={() => onFindNearby(med1.trim())}
                className="w-full py-4 rounded-2xl bg-teal-600 text-white font-black text-xs uppercase tracking-widest shadow-md shadow-teal-600/20 active:scale-95 transition-all"
              >
                Find Nearby Medical Stores for {med1.trim()} 🏥
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default MedicineSearch;
