import {
  MedicineData,
  PatientProfile,
  ChatMessage,
  DermaData,
  ScanHistoryItem,
  DietPlan,
  DoctorChatMode,
  TextAnalysisResult,
} from "../types.ts";

const ensureOnline = () => {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new Error("You are currently offline. Internet is required for AI analysis.");
  }
};

const postJson = async <T>(url: string, body: unknown): Promise<T> => {
  ensureOnline();

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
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
  profile: PatientProfile
): Promise<MedicineData> => {
  const result = await postJson<{ data: MedicineData }>("/api/gemini/analyze-medicine", {
    base64Images,
    profile,
  });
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
    profile,
  });
  return {
    text: result.text,
    groundingLinks: result.groundingLinks || [],
  };
};

export const generateDietPlan = async (
  medicineName: string,
  uses: string[],
  profile: PatientProfile
): Promise<DietPlan> => {
  const result = await postJson<{ data: DietPlan }>("/api/gemini/diet-plan", {
    medicineName,
    uses,
    profile,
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
    ensureOnline();
    const response = await fetch("/api/gemini/health-tip");
    if (!response.ok) {
      return "Stay hydrated and check expiry dates.";
    }
    const result = (await response.json()) as { text?: string };
    return result.text || "Stay hydrated and check expiry dates.";
  } catch {
    return "Stay hydrated and check expiry dates.";
  }
};

export const getDoctorAIResponse = async (
  history: ChatMessage[],
  scanHistory?: ScanHistoryItem[],
  mode: DoctorChatMode = "standard",
  location?: { lat: number; lng: number } | null
): Promise<TextAnalysisResult> => {
  try {
    const result = await postJson<TextAnalysisResult>("/api/gemini/doctor-chat", {
      history,
      scanHistory,
      mode,
      location,
    });
    return {
      text: result.text,
      groundingLinks: result.groundingLinks || [],
    };
  } catch (error: any) {
    console.error("Doctor AI Error:", error);
    if (error.message?.includes("API Key is missing")) {
      return { text: error.message, groundingLinks: [] };
    }
    if (error.message?.includes("API Key") || error.message?.includes("403")) {
      return { text: "Invalid API Key. Please check the server key configuration.", groundingLinks: [] };
    }
    if (error.message?.includes("offline")) {
      return { text: "I cannot check online resources right now. Please connect to the internet.", groundingLinks: [] };
    }
    if (error.message?.includes("429") || error.message?.includes("Quota")) {
      return { text: "I am busy right now. Please try again later (Quota Exceeded).", groundingLinks: [] };
    }
    return { text: "I cannot answer right now due to a connection issue.", groundingLinks: [] };
  }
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
