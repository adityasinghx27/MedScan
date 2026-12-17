import http from "http";
import express, { type Request, type Response } from "express";
import path from "path";
import { WebSocketServer, type WebSocket } from "ws";
import {
  GoogleGenAI,
  HarmCategory,
  HarmBlockThreshold,
  Modality,
  ThinkingLevel,
  type LiveServerMessage,
} from "@google/genai";

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === "production";

interface GroundingLink {
  title: string;
  uri: string;
  type: "web" | "maps";
  snippet?: string;
}

const SAFETY_SETTINGS = [
  { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE },
];

const MEDICINE_SCHEMA_STR = `
{
    "name": "Medicine Name",
    "medicationsFound": ["Chemical Name 1", "Chemical Name 2"],
    "description": "Short description",
    "simpleExplanation": "ELI5 explanation",
    "childFriendlyExplanation": "Explanation for a kid",
    "uses": ["Headache", "Fever"],
    "dosage": "Standard dosage info",
    "sideEffects": ["Nausea", "Dizziness"],
    "warnings": "General warnings",
    "keyWarning": "Most important warning",
    "riskScore": "Low" | "Medium" | "High",
    "riskReason": "Why is it risky?",
    "whoShouldAvoid": ["Pregnant women", "Children"],
    "foodGuidance": "Before food" | "After food" | "Empty stomach",
    "alternatives": ["Alt 1", "Alt 2"],
    "interactionAnalysis": { "severity": "Safe", "summary": "Safe to take", "advice": "No issues" },
    "effectTimeline": { "onset": "30 mins", "peak": "1 hour", "duration": "4 hours" },
    "lifestyleWarnings": { "alcohol": true, "driving": false, "sleep": false },
    "safetyRating": 85,
    "commonQuestions": [{ "question": "Can I take it at night?", "answer": "Yes" }],
    "expiryDate": "YYYY-MM-DD" (if visible on pack)
}
`;

const DERMA_SCHEMA_STR = `
{
  "conditionName": "Name of condition",
  "confidence": "High" | "Medium" | "Low",
  "severity": "Mild" | "Moderate" | "Severe",
  "description": "Description",
  "symptomsObserved": ["Redness", "Itching"],
  "possibleCauses": ["Allergy", "Bug bite"],
  "homeRemedies": ["Ice pack"],
  "otcSuggestions": ["Calamine"],
  "whenToSeeDoctor": "If it spreads",
  "isContagious": false,
  "disclaimer": "Consult a doctor"
}
`;

// Candidate env var names for the Gemini key, in priority order. Values are
// trimmed and unquoted because keys pasted into hosting dashboards often pick
// up stray whitespace or quotes, which Google then rejects as invalid.
const getGeminiApiKeys = (): string[] => {
  const names = [
    "GEMINI_API_KEY",
    "API_KEY",
    "GOOGLE_GENERATIVE_AI_API_KEY",
    "GOOGLE_API_KEY",
    "CLIENT_KEY",
  ];
  const keys: string[] = [];
  for (const name of names) {
    const raw = process.env[name];
    if (!raw) continue;
    const cleaned = raw.trim().replace(/^["']|["']$/g, "").trim();
    if (cleaned && !keys.includes(cleaned)) keys.push(cleaned);
  }
  return keys;
};

const getGeminiClient = (apiKey?: string) => {
  const key = apiKey || getGeminiApiKeys()[0];
  if (!key) {
    throw new Error("API Key is missing. Please check Settings > Secrets.");
  }
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      // Hard cap per HTTP call so a slow model can never eat the whole
      // serverless time budget (60s on Vercel) in a single attempt.
      timeout: 25000,
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
};

const isInvalidKeyError = (errMsg: string): boolean =>
  errMsg.includes("API_KEY_INVALID") ||
  errMsg.includes("API key not valid") ||
  errMsg.includes("PERMISSION_DENIED");

// Fast model first: the heavy model regularly returns 503 (high demand) or
// takes so long that fallback chains hit Vercel's 60s function limit.
const FAST_MODEL = "gemini-3.1-flash-lite";
const HEAVY_MODEL = "gemini-4-hydrogen";

// Quota (429) and overload (503) errors are project/model-wide: retrying the
// same request with another configured key just burns time, so callers stop
// after trying the alternate model once.
const isQuotaOrOverloadError = (errMsg: string): boolean =>
  errMsg.includes("429") ||
  errMsg.includes("RESOURCE_EXHAUSTED") ||
  errMsg.includes("quota") ||
  errMsg.includes("503") ||
  errMsg.includes("UNAVAILABLE") ||
  errMsg.includes("high demand");

// Reject if a single AI attempt runs too long, whatever the SDK does.
const withAttemptTimeout = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`503 AI attempt timed out after ${ms}ms`)),
      ms
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const cleanJsonString = (str: string): string => {
  if (!str) return "{}";
  let cleaned = str.trim();
  if (cleaned.startsWith("```json")) {
    cleaned = cleaned.replace(/^```json\s*/, "").replace(/\s*```$/, "");
  } else if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```\s*/, "").replace(/\s*```$/, "");
  }
  return cleaned;
};

const getMimeType = (dataUrl: string): string => {
  const match = dataUrl.match(/^data:(.*);base64,/);
  return match ? match[1] : "image/jpeg";
};

const extractGroundingLinks = (response: any): GroundingLink[] => {
  const chunks = response?.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) return [];

  const links: GroundingLink[] = [];
  const seen: Record<string, boolean> = {};

  for (const chunk of chunks) {
    if (chunk?.web?.uri && !seen[chunk.web.uri]) {
      seen[chunk.web.uri] = true;
      links.push({
        title: chunk.web.title || chunk.web.uri,
        uri: chunk.web.uri,
        type: "web",
      });
    }
    if (chunk?.maps?.uri && !seen[chunk.maps.uri]) {
      seen[chunk.maps.uri] = true;
      const reviewSnippets = chunk.maps.placeAnswerSources?.reviewSnippets;
      const firstSnippet =
        Array.isArray(reviewSnippets) && reviewSnippets.length > 0
          ? reviewSnippets[0]?.text || reviewSnippets[0]?.title
          : undefined;

      links.push({
        title: chunk.maps.title || "View on Google Maps",
        uri: chunk.maps.uri,
        type: "maps",
        snippet: firstSnippet,
      });

      if (Array.isArray(reviewSnippets)) {
        for (const rev of reviewSnippets) {
          if (rev?.googleMapsUri && !seen[rev.googleMapsUri]) {
            seen[rev.googleMapsUri] = true;
            links.push({
              title: rev.title || `${chunk.maps.title || "Place"} Review`,
              uri: rev.googleMapsUri,
              type: "maps",
              snippet: rev.text,
            });
          }
        }
      }
    }
  }

  return links.slice(0, 15);
};

const queryPlacesServerFallback = async (
  queryText: string,
  location?: { lat: number; lng: number } | null
): Promise<{
  summaryText: string;
  links: GroundingLink[];
}> => {
  const mapsKey = process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY;
  if (!mapsKey) {
    return { summaryText: "", links: [] };
  }

  try {
    const body: Record<string, unknown> = {
      textQuery: queryText,
      maxResultCount: 5,
    };
    if (location && typeof location.lat === "number" && typeof location.lng === "number") {
      body.locationBias = {
        circle: {
          center: { latitude: location.lat, longitude: location.lng },
          radius: 5000.0,
        },
      };
    }

    const resp = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": mapsKey,
        "X-Goog-FieldMask":
          "places.displayName,places.formattedAddress,places.googleMapsUri,places.rating,places.regularOpeningHours.openNow",
      },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      return { summaryText: "", links: [] };
    }

    const json = (await resp.json()) as {
      places?: Array<{
        displayName?: { text?: string };
        formattedAddress?: string;
        googleMapsUri?: string;
        rating?: number;
        regularOpeningHours?: { openNow?: boolean };
      }>;
    };

    const places = json.places || [];
    if (places.length === 0) {
      return { summaryText: "", links: [] };
    }

    const links: GroundingLink[] = places
      .filter((p) => p.googleMapsUri)
      .map((p) => ({
        title: p.displayName?.text || "Medical Store",
        uri: p.googleMapsUri!,
        type: "maps" as const,
        snippet: `${p.formattedAddress || ""}${
          p.regularOpeningHours?.openNow === true
            ? " • Open Now"
            : p.regularOpeningHours?.openNow === false
            ? " • Closed"
            : ""
        }${p.rating ? ` • ★ ${p.rating}` : ""}`.trim(),
      }));

    const summaryText = places
      .map(
        (p, idx) =>
          `${idx + 1}. ${p.displayName?.text || "Medical Store"} (${
            p.formattedAddress || "Address unavailable"
          })${
            p.regularOpeningHours?.openNow === true
              ? " [Open Now]"
              : p.regularOpeningHours?.openNow === false
              ? " [Closed]"
              : ""
          }${p.rating ? ` [Rating: ${p.rating}]` : ""}`
      )
      .join("\n");

    return { summaryText, links };
  } catch {
    return { summaryText: "", links: [] };
  }
};

const getFriendlyErrorInfo = (error: unknown): { status: number; message: string } => {
  const errObj = error as { message?: string; status?: number };
  const msg = (errObj?.message || String(error) || "").toLowerCase();

  if (msg.includes("api key is missing")) {
    return { status: 500, message: "API Key is missing. Please configure GEMINI_API_KEY in Settings > Secrets." };
  }
  if (msg.includes("api_key_invalid") || msg.includes("api key") || msg.includes("key not valid") || msg.includes("permission_denied") || msg.includes("403")) {
    return { status: 403, message: "Invalid or unauthorized API Key. Please check your key in Settings > Secrets." };
  }
  if (msg.includes("429") || msg.includes("resource_exhausted") || msg.includes("quota")) {
    return { status: 429, message: "Daily Scan Limit Reached (Quota). Try again later." };
  }
  if (msg.includes("500") || msg.includes("overloaded") || msg.includes("internal")) {
    return { status: 503, message: "AI Server is busy. Please try again in 5 seconds." };
  }
  if (msg.includes("404") || msg.includes("not_found")) {
    return { status: 404, message: "AI Model unavailable. Please retry." };
  }
  if (msg.includes("fetch failed") || msg.includes("network") || msg.includes("offline")) {
    return { status: 502, message: "Network Error. Please check your internet connection." };
  }
  if (msg.includes("candidate")) {
    return { status: 422, message: "The AI could not identify this image. Please ensure it's a medicine box or strip." };
  }

  return {
    status: 500,
    message: "Request failed (" + msg.substring(0, 60) + "). Please try again.",
  };
};

const generateContentWithFallback = async (
  contents: unknown,
  expectJson = false
): Promise<string> => {
  // Lite first for speed; heavy only as a single fallback attempt.
  const models = [FAST_MODEL, HEAVY_MODEL];
  let lastError: unknown = null;
  // Overall deadline: always answer (or fail friendly) well before the
  // 60s serverless limit, even if every attempt is slow.
  const deadline = Date.now() + 45000;

  // Try each configured key: if the primary key is invalid (e.g. a stale or
  // placeholder value in hosting env), a valid key under another name can
  // still serve the request instead of failing every AI feature. Quota /
  // overload errors are not retried across keys (same project limits).
  for (const apiKey of getGeminiApiKeys()) {
   const ai = getGeminiClient(apiKey);
   for (const modelName of models) {
    const remaining = deadline - Date.now();
    if (remaining < 5000) {
      throw lastError || new Error("503 AI Server is busy. Please try again in 5 seconds.");
    }
    try {
      const response = await withAttemptTimeout(
        ai.models.generateContent({
          model: modelName,
          contents: contents as any,
          config: {
            safetySettings: SAFETY_SETTINGS,
            ...(expectJson ? { responseMimeType: "application/json" } : {}),
          },
        }),
        Math.min(25000, remaining)
      );

      const text = response.text;
      if (!text) {
        throw new Error("Empty response from AI");
      }
      return text;
    } catch (error: unknown) {
      const errMsg = (error as { message?: string })?.message || "";
      console.warn(`MediIQ Server: Model ${modelName} failed:`, errMsg);
      lastError = error;
      if (isInvalidKeyError(errMsg)) {
        break; // this key is bad; try the next configured key, if any
      }
      if (isQuotaOrOverloadError(errMsg) && modelName === HEAVY_MODEL) {
        throw error; // both models limited; more keys will not help
      }
    }
   }
   // Only move to another key when this one was rejected as invalid.
   const lastMsg = (lastError as { message?: string })?.message || "";
   if (!isInvalidKeyError(lastMsg)) break;
  }

  if (!lastError) {
    throw new Error("API Key is missing. Please check Settings > Secrets.");
  }
  throw lastError;
};

export function createApp() {
  const app = express();
  app.use(express.json({ limit: "25mb" }));

  app.get("/api/config", (_req: Request, res: Response) => {
    res.json({
      mapsApiKey: process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || "",
    });
  });

  app.post("/api/gemini/analyze-medicine", async (req: Request, res: Response) => {
    try {
      const { base64Images, profile } = req.body as {
        base64Images?: string[];
        profile?: {
          ageGroup?: string;
          gender?: string;
          language?: string;
          isPregnant?: boolean;
          isBreastfeeding?: boolean;
        };
      };

      if (!Array.isArray(base64Images) || base64Images.length === 0) {
        res.status(400).json({ error: "At least one medicine image is required." });
        return;
      }

      const imageParts = base64Images.map((img) => {
        const cleanBase64 = img.includes(",") ? img.split(",")[1] : img;
        const mimeType = getMimeType(img);
        return {
          inlineData: {
            data: cleanBase64,
            mimeType,
          },
        };
      });

      const prompt = `
      You are MediIQ AI, an expert OCR and medicine analysis system.
      Analyze the medicine in these images for a ${profile?.ageGroup || "adult"} (${profile?.gender || "male"}). 
      Language: ${profile?.language || "english"}. 
      Pregnancy: ${profile?.isPregnant ? "Yes" : "No"}. 
      Breastfeeding: ${profile?.isBreastfeeding ? "Yes" : "No"}.
      
      CRITICAL RULE: Return ONLY a valid JSON object matching this structure:
      ${MEDICINE_SCHEMA_STR}

      If image is unreadable, set 'name' to 'Unreadable Image' and 'riskScore' to 'High'.
      `;

      const responseText = await generateContentWithFallback(
        { parts: [...imageParts, { text: prompt }] },
        true
      );

      const parsed = JSON.parse(cleanJsonString(responseText));
      res.json({ data: parsed });
    } catch (error) {
      console.error("Analyze Medicine Error:", error);
      const { status, message } = getFriendlyErrorInfo(error);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/gemini/analyze-skin", async (req: Request, res: Response) => {
    try {
      const { base64Image } = req.body as { base64Image?: string };
      if (!base64Image) {
        res.status(400).json({ error: "Image is required for skin analysis." });
        return;
      }

      const cleanBase64 = base64Image.includes(",") ? base64Image.split(",")[1] : base64Image;
      const mimeType = getMimeType(base64Image);

      const prompt = `
      Analyze this skin condition. Identify possible issues.
      Return ONLY JSON matching:
      ${DERMA_SCHEMA_STR}
      `;

      const responseText = await generateContentWithFallback(
        {
          parts: [
            { inlineData: { data: cleanBase64, mimeType } },
            { text: prompt },
          ],
        },
        true
      );

      const parsed = JSON.parse(cleanJsonString(responseText));
      res.json({ data: parsed });
    } catch (error) {
      console.error("Analyze Skin Error:", error);
      const { status, message } = getFriendlyErrorInfo(error);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/gemini/analyze-text", async (req: Request, res: Response) => {
    try {
      const { query, profile } = req.body as {
        query?: string;
        profile?: {
          ageGroup?: string;
          gender?: string;
          language?: string;
          isPregnant?: boolean;
          isBreastfeeding?: boolean;
        };
      };

      if (!query) {
        res.status(400).json({ error: "Query is required." });
        return;
      }

      const prompt = `
      User Query: "${query}"
      
      Profile Context:
      - Age: ${profile?.ageGroup || "adult"}
      - Gender: ${profile?.gender || "male"}
      - Language: ${profile?.language || "english"}
      - Pregnant: ${Boolean(profile?.isPregnant)}
      - Breastfeeding: ${Boolean(profile?.isBreastfeeding)}

      Task:
      1. If the query mentions TWO medicines, compare them (Differences, Uses, Side Effects, Interactions).
      2. If the query mentions ONE medicine, provide detailed info (Uses, Dosage, Side Effects, Warnings).
      3. Ground answers in up-to-date medical reference info using search when helpful.
      
      Output Style:
      - Use clear Markdown headings (###).
      - Use bullet points for readability.
      - Keep it medical but easy to understand.
      - Important: Add a "⚠️ Safety Warning" section at the end.
      `;

      const ai = getGeminiClient();
      try {
        const response = await withAttemptTimeout(
          ai.models.generateContent({
            model: FAST_MODEL,
            contents: prompt,
            config: {
              safetySettings: SAFETY_SETTINGS,
              tools: [{ googleSearch: {} }],
            },
          }),
          25000
        );
        const text = response.text;
        if (text) {
          res.json({
            text,
            groundingLinks: extractGroundingLinks(response),
          });
          return;
        }
      } catch (searchErr) {
        console.warn("Search-grounded analyze-text failed, falling back:", searchErr);
        // Search grounding has its own tight quota; a plain lite call below
        // can still answer, so fall through instead of failing outright.
      }

      const fallbackText = await generateContentWithFallback(
        { parts: [{ text: prompt }] },
        false
      );
      res.json({ text: fallbackText, groundingLinks: [] });
    } catch (error) {
      console.error("Analyze Text Error:", error);
      const { status, message } = getFriendlyErrorInfo(error);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/gemini/diet-plan", async (req: Request, res: Response) => {
    try {
      const { medicineName, uses, profile } = req.body as {
        medicineName?: string;
        uses?: string[];
        profile?: { ageGroup?: string };
      };

      if (!medicineName) {
        res.status(400).json({ error: "Medicine name is required." });
        return;
      }

      const prompt = `Create a 7-Day Diet Plan for a patient taking ${medicineName}. 
      Issues: ${(uses || []).join(", ")}. Profile: ${profile?.ageGroup || "adult"}. Style: Indian/Desi.
      Return strictly JSON with keys: title, overview, avoidList (string[]), includeList (string[]), days (array of {day, morning, breakfast, lunch, snack, dinner, tip}).`;

      const responseText = await generateContentWithFallback(
        { parts: [{ text: prompt }] },
        true
      );
      const parsed = JSON.parse(cleanJsonString(responseText));
      res.json({ data: parsed });
    } catch (error) {
      console.error("Diet Plan Error:", error);
      const { status, message } = getFriendlyErrorInfo(error);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/gemini/condition-safety", async (req: Request, res: Response) => {
    try {
      const { medicineName, condition } = req.body as {
        medicineName?: string;
        condition?: string;
      };

      if (!medicineName || !condition) {
        res.status(400).json({ error: "Medicine name and condition are required." });
        return;
      }

      const responseText = await generateContentWithFallback(
        { parts: [{ text: `Can I take ${medicineName} if I have ${condition}? Short answer.` }] },
        false
      );
      res.json({ text: responseText });
    } catch (error) {
      console.error("Condition Safety Error:", error);
      res.json({ text: "Please ask your doctor." });
    }
  });

  app.get("/api/gemini/health-tip", async (_req: Request, res: Response) => {
    try {
      const responseText = await generateContentWithFallback(
        { parts: [{ text: "One short health tip about medicine safety (15 words max)." }] },
        false
      );
      res.json({ text: responseText });
    } catch (error) {
      console.error("Health Tip Error:", error);
      res.json({ text: "Stay hydrated and check expiry dates." });
    }
  });

  app.post("/api/gemini/doctor-chat", async (req: Request, res: Response) => {
    try {
      const { history, scanHistory, mode, location } = req.body as {
        history?: Array<{ role: string; content: string }>;
        scanHistory?: Array<{ medicineName: string }>;
        mode?: "standard" | "deep" | "fast" | "search" | "maps";
        location?: { lat: number; lng: number } | null;
      };

      if (!Array.isArray(history) || history.length === 0) {
        res.status(400).json({ error: "Conversation history is required." });
        return;
      }

      let contextData = "";
      if (scanHistory && scanHistory.length > 0) {
        const recentMedNames = scanHistory
          .slice(0, 5)
          .map((item) => item.medicineName)
          .join(", ");
        contextData = ` User's recent scanned medicines: [${recentMedNames}]. Use this context when relevant.`;
      }

      const systemInstruction = `You are MediIQ Doctor AI, a caring, clear, and safe medical companion.${contextData} Keep answers helpful, concise, and practical. ALWAYS remind the user at the end that you are an AI assistant and serious or emergency symptoms require a licensed doctor or urgent care.`;

      const selectedMode = mode || "standard";
      const ai = getGeminiClient();

      // Normalize history for multi-turn Gemini chat (start with first user message)
      const cleanedTurns = history
        .filter((m) => m && typeof m.content === "string" && m.content.trim().length > 0)
        .map((m) => ({
          role: m.role === "assistant" ? ("model" as const) : ("user" as const),
          parts: [{ text: m.content }],
        }));

      const firstUserIdx = cleanedTurns.findIndex((t) => t.role === "user");
      const validTurns = firstUserIdx >= 0 ? cleanedTurns.slice(firstUserIdx) : cleanedTurns;
      const latestTurn = validTurns[validTurns.length - 1];
      const priorTurns = validTurns.slice(0, -1);

      if (!latestTurn || !latestTurn.parts[0]?.text) {
        res.status(400).json({ error: "A user message is required." });
        return;
      }

      if (selectedMode === "maps") {
        const mapsPrompt = priorTurns.length > 0
          ? `${priorTurns.map((t) => `${t.role === "user" ? "User" : "Doctor"}: ${t.parts[0].text}`).join("\n")}\nUser: ${latestTurn.parts[0].text}`
          : latestTurn.parts[0].text;

        try {
          const response = await withAttemptTimeout(ai.models.generateContent({
            model: FAST_MODEL,
            contents: mapsPrompt,
            config: {
              systemInstruction,
              safetySettings: SAFETY_SETTINGS,
              tools: [{ googleMaps: {} }],
              ...(location && typeof location.lat === "number" && typeof location.lng === "number"
                ? {
                    toolConfig: {
                      retrievalConfig: {
                        latLng: {
                          latitude: location.lat,
                          longitude: location.lng,
                        },
                      },
                    },
                  }
                : {}),
            },
          }), 25000);

          const text = response.text || "I found nearby health locations for you. Check the map links below.";
          res.json({
            text,
            groundingLinks: extractGroundingLinks(response),
          });
          return;
        } catch (mapsErr) {
          console.warn("Gemini googleMaps grounding unavailable, falling back to Places API:", mapsErr);
          const fallbackPlaces = await queryPlacesServerFallback(latestTurn.parts[0].text, location);
          const groundedPrompt = fallbackPlaces.summaryText
            ? `${mapsPrompt}\n\nVerified nearby places from Google Places API:\n${fallbackPlaces.summaryText}\n\nSummarize these real options clearly for the user without inventing any other places.`
            : `${mapsPrompt}\n\nNotice: Live location place lookup was unavailable; provide safe medical store / clinic search tips and advise the user to open the Stores tab for live map results.`;
          const summaryText = await generateContentWithFallback(
            { parts: [{ text: `${systemInstruction}\n\n${groundedPrompt}` }] },
            false
          );
          res.json({
            text: summaryText,
            groundingLinks: fallbackPlaces.links,
          });
          return;
        }
      }

      // Lite by default for speed; heavy model only for explicit deep mode.
      const modelName = selectedMode === "deep" ? HEAVY_MODEL : FAST_MODEL;

      const config: Record<string, unknown> = {
        systemInstruction,
        safetySettings: SAFETY_SETTINGS,
      };

      if (selectedMode === "deep") {
        config.thinkingConfig = { thinkingLevel: ThinkingLevel.XHIGH };
      } else if (selectedMode === "search") {
        config.tools = [{ googleSearch: {} }];
      }

      try {
        const chat = ai.chats.create({
          model: modelName,
          history: priorTurns,
          config: config as any,
        });

        const response = await withAttemptTimeout(
          chat.sendMessage({
            message: latestTurn.parts[0].text,
          }),
          30000
        );

        const text = response.text;
        if (!text) {
          throw new Error("Empty response from AI");
        }

        res.json({
          text,
          groundingLinks: extractGroundingLinks(response),
        });
        return;
      } catch (chatErr) {
        // Fall back to the multi-key generate path (e.g. primary key invalid
        // but another configured key works) before giving up.
        console.warn("Doctor chat primary path failed, falling back:", chatErr);
        const transcript = validTurns
          .map((t) => `${t.role === "user" ? "User" : "Doctor"}: ${t.parts[0].text}`)
          .join("\n");
        const fallbackText = await generateContentWithFallback(
          { parts: [{ text: `${systemInstruction}\n\n${transcript}` }] },
          false
        );
        res.json({ text: fallbackText, groundingLinks: [] });
        return;
      }
    } catch (error) {
      console.error("Doctor AI Error:", error);
      const { status, message } = getFriendlyErrorInfo(error);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/gemini/maps-assistant", async (req: Request, res: Response) => {
    try {
      const { query, location, medicineName } = req.body as {
        query?: string;
        location?: { lat: number; lng: number } | null;
        medicineName?: string;
      };

      if (!query || !query.trim()) {
        res.status(400).json({ error: "Query is required." });
        return;
      }

      const ai = getGeminiClient();
      const medContext = medicineName
        ? ` The user is also looking for or checking availability near medical stores for: ${medicineName}.`
        : "";
      const sysInst = `You are MediIQ Store & Care Finder, helping users locate nearby medical stores, pharmacies, 24/7 chemist shops, or clinics using Google Maps.${medContext} Give concise, helpful recommendations in Markdown and highlight open hours or specialties if available.`;

      try {
        const response = await withAttemptTimeout(ai.models.generateContent({
          model: FAST_MODEL,
          contents: query.trim(),
          config: {
            systemInstruction: sysInst,
            safetySettings: SAFETY_SETTINGS,
            tools: [{ googleMaps: {} }],
            ...(location && typeof location.lat === "number" && typeof location.lng === "number"
              ? {
                  toolConfig: {
                    retrievalConfig: {
                      latLng: {
                        latitude: location.lat,
                        longitude: location.lng,
                      },
                    },
                  },
                }
              : {}),
          },
        }), 25000);

        const text = response.text || "Here are nearby pharmacy details based on Google Maps.";
        res.json({
          text,
          groundingLinks: extractGroundingLinks(response),
        });
      } catch (mapsErr) {
        console.warn("Maps Assistant googleMaps tool failed, using Places API fallback:", mapsErr);
        const searchTerm = medicineName ? `pharmacy medical store near ${query.trim()}` : `${query.trim()} pharmacy medical store`;
        const fallbackPlaces = await queryPlacesServerFallback(searchTerm, location);
        const fallbackPrompt = fallbackPlaces.summaryText
          ? `${sysInst}\n\nUser request: "${query.trim()}"\nVerified Google Places nearby results:\n${fallbackPlaces.summaryText}\n\nSummarize these verified stores concisely without inventing extra places.`
          : `${sysInst}\n\nUser request: "${query.trim()}"\nProvide practical tips on finding an open pharmacy or 24/7 hospital chemist using the filters above.`;
        const fallbackText = await generateContentWithFallback(
          { parts: [{ text: fallbackPrompt }] },
          false
        );
        res.json({
          text: fallbackText,
          groundingLinks: fallbackPlaces.links,
        });
      }
    } catch (error) {
      console.error("Maps Assistant Error:", error);
      const { status, message } = getFriendlyErrorInfo(error);
      res.status(status).json({ error: message });
    }
  });

  return app;
}

async function startServer() {
  const app = createApp();

  if (isProduction) {
    const distPath = path.resolve(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: "/ws/live" });

  wss.on("connection", async (clientWs: WebSocket, req) => {
    let session: any = null;
    try {
      const url = new URL(req.url || "/ws/live", "http://localhost");
      const allowedVoices = ["Zephyr", "Kore", "Puck", "Charon", "Fenrir"];
      const requestedVoice = url.searchParams.get("voice") || "Zephyr";
      const voiceName = allowedVoices.includes(requestedVoice) ? requestedVoice : "Zephyr";
      const scans = url.searchParams.get("scans") || "";

      const scanContext = scans
        ? ` Recent scanned medicines in user's history: ${scans.slice(0, 300)}.`
        : "";

      const ai = getGeminiClient();
      session = await ai.live.connect({
        model: "gemini-3.8-live",
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: `You are MediIQ Doctor AI conducting a warm, real-time voice health consultation.${scanContext} Speak clearly, concisely, and empathetically in the user's preferred language (English, Hindi, or Hinglish as spoken by the user). Always remind users for serious symptoms to consult a licensed physician in person.`,
        },
        callbacks: {
          onopen: () => {
            if (clientWs.readyState === clientWs.OPEN) {
              clientWs.send(JSON.stringify({ ready: true }));
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (clientWs.readyState !== clientWs.OPEN) return;

            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ inputTranscript: content.inputTranscription.text })
              );
            }
            if (content?.outputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ outputTranscript: content.outputTranscription.text })
              );
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
              }
            }
            if (content?.interrupted) {
              clientWs.send(JSON.stringify({ interrupted: true }));
            }
            if (content?.turnComplete) {
              clientWs.send(JSON.stringify({ turnComplete: true }));
            }
          },
          onerror: (err: unknown) => {
            console.error("Live API session error:", err);
            if (clientWs.readyState === clientWs.OPEN) {
              clientWs.send(
                JSON.stringify({
                  error: "Voice session error occurred. Please reconnect.",
                })
              );
            }
          },
          onclose: () => {
            if (clientWs.readyState === clientWs.OPEN) {
              clientWs.send(JSON.stringify({ closed: true }));
            }
          },
        },
      });
    } catch (error) {
      console.error("Live API connection setup failed:", error);
      if (clientWs.readyState === clientWs.OPEN) {
        const { message } = getFriendlyErrorInfo(error);
        clientWs.send(JSON.stringify({ error: message }));
        clientWs.close();
      }
      return;
    }

    clientWs.on("message", (raw) => {
      if (!session) return;
      try {
        const payload = JSON.parse(raw.toString()) as {
          audio?: string;
          text?: string;
        };
        if (payload.audio) {
          session.sendRealtimeInput({
            audio: {
              data: payload.audio,
              mimeType: "audio/pcm;rate=16000",
            },
          });
        } else if (payload.text) {
          session.sendRealtimeInput({ text: payload.text });
        }
      } catch (err) {
        console.warn("Live WS message parse error:", err);
      }
    });

    clientWs.on("close", () => {
      try {
        session?.close?.();
      } catch {
        // ignore close errors
      }
    });
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`MediIQ server running on http://0.0.0.0:${PORT}`);
  });
}

// On Vercel the API runs as a serverless function (api/[...path].ts imports
// createApp); only start the long-lived HTTP/WebSocket server elsewhere.
if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}
