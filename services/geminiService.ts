import {
  MedicineData,
  PatientProfile,
  ChatMessage,
  DermaData,
  ScanHistoryItem,
  DietPlan,
  DoctorChatMode,
  TextAnalysisResult, InteractionCheckResult, GenericInfo, DocumentExplanation,
} from "../types.ts";

const prefLang = () => (typeof localStorage !== 'undefined' && localStorage.getItem('mediIQ_lang') === 'en') ? 'english' : 'hinglish';
const withLang = <T extends object>(profile: T) => ({ ...profile, language: prefLang() });

const ensureOnline = () => {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new Error("You are currently offline. Internet is required for AI analysis.");
  }
};

const postJson = async <T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> => {
  ensureOnline();

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e: any) {
    if (e?.name === "AbortError") throw e;
    throw new Error("Network Error. Please check your internet connection.");
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload?.error || `Request failed with status ${response.status}`);
  }

  return payload as T;
};

export const analyzeMedicineImage = async (
  base64Images: string[],
  profile: PatientProfile,
  signal?: AbortSignal
): Promise<MedicineData> => {
  const result = await postJson<{ data: MedicineData }>("/api/gemini/analyze-medicine", {
    base64Images,
    profile: withLang(profile),
  }, signal);
  return result.data;
};

export const analyzeSkinCondition = async (base64Image: string): Promise<DermaData> => {
  const result = await postJson<{ data: DermaData }>("/api/gemini/analyze-skin", {
    base64Image,
  });
  return result.data;
};

export const analyzeTextQuery = async (
  query: string,
  profile: PatientProfile
): Promise<TextAnalysisResult> => {
  const result = await postJson<TextAnalysisResult>("/api/gemini/analyze-text", {
    query,
    profile: withLang(profile),
  });
  return {
    text: result.text,
    groundingLinks: result.groundingLinks || [],
  };
};

export interface DietPrefs { foodType?: string; allergy?: string }
export const generateDietPlan = async (
  medicineName: string,
  uses: string[],
  profile: PatientProfile,
  dietPrefs?: DietPrefs
): Promise<DietPlan> => {
  const result = await postJson<{ data: DietPlan }>("/api/gemini/diet-plan", {
    medicineName,
    uses,
    profile: withLang(profile),
    dietPrefs,
  });
  return result.data;
};

export const checkConditionSafety = async (
  medicineName: string,
  condition: string
): Promise<string> => {
  try {
    const result = await postJson<{ text: string }>("/api/gemini/condition-safety", {
      medicineName,
      condition,
    });
    return result.text;
  } catch {
    return "Please ask your doctor.";
  }
};

export const getHealthTip = async (): Promise<string> => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const cached = localStorage.getItem('mediScan_health_tip');
    if (cached) {
      const { day, text } = JSON.parse(cached);
      if (day === today && text) return text;
    }
    ensureOnline();
    const response = await fetch("/api/gemini/health-tip");
    if (!response.ok) {
      return "Stay hydrated and check expiry dates.";
    }
    const result = (await response.json()) as { text?: string };
    const text = result.text || "Stay hydrated and check expiry dates.";
    try { localStorage.setItem('mediScan_health_tip', JSON.stringify({ day: today, text })); } catch {}
    return text;
  } catch {
    return "Stay hydrated and check expiry dates.";
  }
};

export const getDoctorAIResponse = async (
  history: ChatMessage[],
  scanHistory?: ScanHistoryItem[],
  mode: DoctorChatMode = "standard",
  location?: { lat: number; lng: number } | null,
  opts?: { signal?: AbortSignal; onChunk?: (text: string) => void }
): Promise<TextAnalysisResult> => {
  // Trim history so long chats never hit server limits (30 msgs / 20k chars):
  // keep last 20 real messages, cap each, cap total. Old error texts dropped.
  const clean = history.filter(
    (m) => m.content && !/connection issue|encountered an error/i.test(m.content)
  );
  let trimmed = clean.slice(-20).map((m) => ({
    ...m,
    content: m.content.slice(0, 2000),
  }));
  let total = trimmed.reduce((a, m) => a + m.content.length, 0);
  while (trimmed.length > 2 && total > 16000) {
    total -= trimmed[0].content.length;
    trimmed = trimmed.slice(1);
  }
  if (opts?.onChunk && mode !== "maps" && mode !== "search") {
    ensureOnline();
    const response = await fetch("/api/gemini/doctor-chat", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ history: trimmed, scanHistory: scanHistory?.slice(-5), mode, location, language: prefLang(), stream: true }),
      signal: opts.signal,
    });
    if (!response.ok || !response.body) throw new Error("Jawab nahi aa paya. Dobara try karo.");
    const reader = response.body.getReader(); const dec = new TextDecoder();
    let buf = "", full = "";
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n"); buf = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        try { const j = JSON.parse(line.slice(6));
          if (j.error) throw new Error(j.error);
          if (j.text) { full += j.text; opts.onChunk(full); }
        } catch (e:any) { if (e?.message && !/JSON/.test(e.message)) throw e; }
      }
    }
    if (!full) throw new Error("Empty response. Please try again.");
    return { text: full, groundingLinks: [] };
  }
  const result = await postJson<TextAnalysisResult>("/api/gemini/doctor-chat", {
    history: trimmed,
    scanHistory: scanHistory?.slice(-5),
    mode,
    location,
    language: prefLang(),
  }, opts?.signal);
  if (!result.text) throw new Error("Empty response. Please try again.");
  return { text: result.text, groundingLinks: result.groundingLinks || [] };
};

export const askMapsPharmacyAssistant = async (
  query: string,
  location?: { lat: number; lng: number } | null,
  medicineName?: string
): Promise<TextAnalysisResult> => {
  const result = await postJson<TextAnalysisResult>("/api/gemini/maps-assistant", {
    query,
    location,
    medicineName,
  });
  return {
    text: result.text,
    groundingLinks: result.groundingLinks || [],
  };
};

export const checkInteractions = async (medicines: string[]): Promise<InteractionCheckResult> =>
  (await postJson<{data:InteractionCheckResult}>("/api/gemini/interaction-check",{medicines,language:prefLang()})).data;
export const getGenericInfo = async (medicineName: string): Promise<GenericInfo> =>
  (await postJson<{data:GenericInfo}>("/api/gemini/generic-info",{medicineName,language:prefLang()})).data;
export const explainDocument = async (files: string[], docType:'prescription'|'report'): Promise<DocumentExplanation> =>
  (await postJson<{data:DocumentExplanation}>("/api/gemini/explain-document",{files,docType,language:prefLang()})).data;
