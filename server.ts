import http from "http";
import express, { type NextFunction, type Request, type Response } from "express";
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
    return { status: 503, message: "AI service is not configured yet. Please try again later." };
  }
  if (msg.includes("api_key_invalid") || msg.includes("api key") || msg.includes("key not valid") || msg.includes("permission_denied") || msg.includes("403")) {
    return { status: 503, message: "AI service is unavailable right now. Please try again later." };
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

  // Never echo upstream error text to clients: it can leak configuration
  // details. Full errors stay in server logs only.
  return {
    status: 500,
    message: "Request failed. Please try again.",
  };
};

const generateContentWithFallback = async (
  contents: unknown,
  expectJson = false,
  maxOutputTokens = 1400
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
            maxOutputTokens,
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

// --- Security hardening -------------------------------------------------
// The AI endpoints are public and spend the owner's Gemini quota, so they
// get per-IP rate limits, same-origin checks for browsers, strict input
// caps, and security headers. In-memory limits are best-effort on
// serverless (per instance), but still stop casual abuse and runaway loops.

const RATE_LIMIT_WINDOW_MS = 60_000;
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

const clientIp = (req: Request): string => {
  const forwarded = req.headers["x-forwarded-for"];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return (first?.split(",")[0] || req.socket.remoteAddress || "unknown").trim();
};

// Structured log for suspicious activity (visible in Vercel runtime logs).
// Never log request bodies, tokens, or keys — only event, path, and IP.
const logSecurityEvent = (event: string, req: Request) => {
  console.warn(JSON.stringify({
    security_event: event,
    path: req.path,
    ip: clientIp(req),
    at: new Date().toISOString(),
  }));
};

const rateLimit = (bucket: string, maxPerMinute: number) =>
  (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (rateLimitBuckets.size > 5000) {
      for (const [key, value] of rateLimitBuckets) {
        if (value.resetAt <= now) rateLimitBuckets.delete(key);
      }
    }
    const key = `${bucket}:${clientIp(req)}`;
    const entry = rateLimitBuckets.get(key);
    if (!entry || entry.resetAt <= now) {
      rateLimitBuckets.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      next();
      return;
    }
    entry.count += 1;
    if (entry.count > maxPerMinute) {
      logSecurityEvent("rate_limit_exceeded", req);
      res.setHeader("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      res.status(429).json({ error: "Too many requests. Please wait a minute and try again." });
      return;
    }
    next();
  };

// Browsers always send Origin on POST; reject cross-site browser calls so
// other websites cannot spend this app's AI quota from visitors' browsers.
// Non-browser clients (no Origin) are still bounded by the rate limit.
const sameOriginOnly = (req: Request, res: Response, next: NextFunction) => {
  // CSRF defence in depth: browsers label cross-site fetches; the API is
  // only ever called same-origin by this app.
  const fetchSite = req.headers["sec-fetch-site"];
  if (fetchSite === "cross-site") {
    logSecurityEvent("cross_site_request_blocked", req);
    res.status(403).json({ error: "Cross-site requests are not allowed." });
    return;
  }
  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (originHost !== req.headers.host) {
        logSecurityEvent("cross_origin_request_blocked", req);
        res.status(403).json({ error: "Cross-site requests are not allowed." });
        return;
      }
    } catch {
      res.status(403).json({ error: "Cross-site requests are not allowed." });
      return;
    }
  }
  next();
};

const securityHeaders = (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN"); // SAMEORIGIN (not DENY): Firebase Auth loads /__/auth/iframe in a same-origin iframe
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=(self)");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  next();
};

const isCappedString = (value: unknown, maxLength: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;

const ALLOWED_IMAGE_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);
// ~6 MB of image data per photo once base64-decoded.
const MAX_IMAGE_BASE64_LENGTH = 8_000_000;

const validateBase64Image = (value: unknown): { data: string; mimeType: string } | null => {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_IMAGE_BASE64_LENGTH + 100) {
    return null;
  }
  const mimeType = getMimeType(value);
  if (!ALLOWED_IMAGE_MIME.has(mimeType)) return null;
  const data = value.includes(",") ? value.split(",")[1] : value;
  if (!data || data.length > MAX_IMAGE_BASE64_LENGTH) return null;
  if (!/^[A-Za-z0-9+/=]+$/.test(data)) return null;
  return { data, mimeType };
};

const sanitizeProfile = (profile: unknown) => {
  const p = (profile || {}) as Record<string, unknown>;
  return {
    ageGroup: ["child", "adult", "senior"].includes(p.ageGroup as string) ? (p.ageGroup as string) : "adult",
    gender: ["male", "female"].includes(p.gender as string) ? (p.gender as string) : "male",
    language: ["english", "hindi", "hinglish"].includes(p.language as string) ? (p.language as string) : "english",
    isPregnant: p.isPregnant === true,
    isBreastfeeding: p.isBreastfeeding === true,
  };
};

const sanitizeLocation = (location: unknown): { lat: number; lng: number } | null => {
  const loc = location as { lat?: unknown; lng?: unknown } | null;
  if (
    loc &&
    typeof loc.lat === "number" && loc.lat >= -90 && loc.lat <= 90 &&
    typeof loc.lng === "number" && loc.lng >= -180 && loc.lng <= 180
  ) {
    return { lat: loc.lat, lng: loc.lng };
  }
  return null;
};

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders);
  // 12 MB covers up to 3 phone photos as base64; anything bigger is abuse
  // or a mistake, and serverless platforms reject very large bodies anyway.
  app.use(express.json({ limit: "12mb" }));
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const type = (err as { type?: string })?.type;
    if (type === "entity.too.large") {
      res.status(413).json({ error: "Request is too large. Please use smaller photos." });
      return;
    }
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: "Invalid request format." });
      return;
    }
    next(err);
  });
  app.use("/api", sameOriginOnly);
  app.use("/api/gemini", rateLimit("ai", 20));
  // Daily AI cap per IP: asal user ke liye bahut zyada (150 calls/day),
  // lekin koi script quota khatm nahi kar sakta. Health-tip cached hai,
  // isliye is cap se bahar hai. In-memory = per serverless instance.
  const dailyBuckets = new Map<string, { count: number; day: string }>();
  app.use("/api/gemini", (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "POST") { next(); return; }
    const day = new Date().toISOString().slice(0, 10);
    const key = clientIp(req);
    if (dailyBuckets.size > 5000) {
      for (const [k, v] of dailyBuckets) if (v.day !== day) dailyBuckets.delete(k);
    }
    const entry = dailyBuckets.get(key);
    if (!entry || entry.day !== day) { dailyBuckets.set(key, { count: 1, day }); next(); return; }
    entry.count += 1;
    if (entry.count > 150) {
      logSecurityEvent("daily_ai_limit_exceeded", req);
      res.status(429).json({ error: "Aaj ki AI limit poori ho gayi. Kal phir try karo. (Daily AI limit reached, try tomorrow.)" });
      return;
    }
    next();
  });
  app.use("/api/config", rateLimit("config", 60));

  app.post("/api/perf", (req: Request, res: Response) => {
    const b: any = req.body || {};
    console.log(JSON.stringify({ perf: true, lcp: Number(b.lcp)||null, cls: Number(b.cls)||null, inp: Number(b.inp)||null, path: String(b.path||"/").slice(0,80) }));
    res.status(204).end();
  });
  app.post("/api/client-error", (req: Request, res: Response) => {
    const b: any = req.body || {};
    console.warn(JSON.stringify({ client_error: true, message: String(b.message||"").slice(0,200), path: String(b.path||"/").slice(0,80) }));
    res.status(204).end();
  });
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

      if (!Array.isArray(base64Images) || base64Images.length === 0 || base64Images.length > 3) {
        res.status(400).json({ error: "Please send between 1 and 3 medicine images." });
        return;
      }

      const validatedImages = base64Images.map(validateBase64Image);
      if (validatedImages.some((img) => img === null)) {
        res.status(400).json({ error: "Invalid image. Please send a clear JPG, PNG or WebP photo under 6 MB." });
        return;
      }
      const safeProfile = sanitizeProfile(profile);

      const imageParts = validatedImages.map((img) => ({
        inlineData: {
          data: img!.data,
          mimeType: img!.mimeType,
        },
      }));

      const prompt = `
      You are MediIQ AI, an expert OCR and medicine analysis system.
      Analyze the medicine in these images for a ${safeProfile.ageGroup} (${safeProfile.gender}).
      Language: ${safeProfile.language}.
      Pregnancy: ${safeProfile.isPregnant ? "Yes" : "No"}.
      Breastfeeding: ${safeProfile.isBreastfeeding ? "Yes" : "No"}.
      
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
      const validatedImage = validateBase64Image(base64Image);
      if (!validatedImage) {
        res.status(400).json({ error: "Invalid image. Please send a clear JPG, PNG or WebP photo under 6 MB." });
        return;
      }

      const cleanBase64 = validatedImage.data;
      const mimeType = validatedImage.mimeType;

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

      if (!isCappedString(query, 500)) {
        res.status(400).json({ error: "Please enter a medicine name or short question (max 500 characters)." });
        return;
      }
      const safeProfile = sanitizeProfile(profile);

      const prompt = `
      User Query: "${query}"
      
      Profile Context:
      - Age: ${safeProfile.ageGroup}
      - Gender: ${safeProfile.gender}
      - Language: ${safeProfile.language}
      - Pregnant: ${safeProfile.isPregnant}
      - Breastfeeding: ${safeProfile.isBreastfeeding}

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
              maxOutputTokens: 1400,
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
      const { medicineName, uses, profile, dietPrefs } = req.body as {
        medicineName?: string;
        uses?: string[];
        profile?: { ageGroup?: string };
        dietPrefs?: { foodType?: string; allergy?: string };
      };
      const foodType = ["veg", "non-veg", "eggetarian"].includes(String(dietPrefs?.foodType))
        ? String(dietPrefs?.foodType) : "veg";
      const allergy = isCappedString(dietPrefs?.allergy, 120) ? dietPrefs!.allergy : "";

      if (!isCappedString(medicineName, 160)) {
        res.status(400).json({ error: "Medicine name is required (max 160 characters)." });
        return;
      }
      const safeUses = Array.isArray(uses)
        ? uses.filter((u) => isCappedString(u, 100)).slice(0, 10)
        : [];
      const safeProfile = sanitizeProfile(profile);

      const prompt = `Create a 7-Day Diet Plan for a patient taking ${medicineName}.
      Issues: ${safeUses.join(", ")}. Profile: ${safeProfile.ageGroup}. Style: Indian/Desi.
      Food preference: ${foodType} (strictly respect this). Allergy/avoid: ${allergy || "none stated"} (never include these).
      Every day MUST include a snack. This is general information, not medical advice.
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

      if (!isCappedString(medicineName, 160) || !isCappedString(condition, 160)) {
        res.status(400).json({ error: "Medicine name and condition are required (max 160 characters each)." });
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


  const langOf = (v: unknown) => v === "english" ? "English" : "Hinglish (simple Hindi in Roman script, easy words)";
  app.post("/api/gemini/interaction-check", async (req: Request, res: Response) => {
    try {
      const { medicines, language } = req.body as { medicines?: string[]; language?: string };
      const meds = Array.isArray(medicines) ? medicines.filter((m) => isCappedString(m, 120)).map(m=>m.trim()).slice(0,6) : [];
      if (meds.length < 2) { res.status(400).json({ error: "Kam se kam 2 dawaaiyon ke naam likho." }); return; }
      const prompt = `Check medicine interactions between: ${meds.join(", ")}. Language: ${langOf(language)}.
Return ONLY JSON: {"severity":"Safe|Warning|Dangerous|Unknown","summary":"...","pairs":[{"medicines":"A + B","risk":"...","advice":"..."}],"advice":"...","disclaimer":"..."}
Rules: information only, never say it is definitely safe to take together, never give dose changes, advise doctor/pharmacist confirmation, mention alcohol/food only if relevant. If unsure use Unknown.`;
      const text = await generateContentWithFallback({ parts: [{ text: prompt }] }, true);
      res.json({ data: JSON.parse(cleanJsonString(text)) });
    } catch (e) { console.error("Interaction Error:", e); const {status,message}=getFriendlyErrorInfo(e); res.status(status).json({error:message}); }
  });

  app.post("/api/gemini/generic-info", async (req: Request, res: Response) => {
    try {
      const { medicineName, language } = req.body as { medicineName?: string; language?: string };
      if (!isCappedString(medicineName, 160)) { res.status(400).json({ error: "Medicine name required." }); return; }
      const prompt = `For medicine "${medicineName}" in India, give generic information. Language: ${langOf(language)}.
Return ONLY JSON: {"medicineName":"...","genericName":"salt/generic name with strength if known","strength":"...","cheaperOptions":["generic name/brand examples if confident"],"janAushadhi":"how to ask at Jan Aushadhi kendra","caution":"same salt+strength check, doctor/pharmacist se confirm","disclaimer":"..."}
Rules: NEVER invent prices. Say price varies by store/company. Do not claim exact equivalence if unsure. Advise checking salt, strength, expiry and asking pharmacist/doctor before switching.`;
      const text = await generateContentWithFallback({ parts: [{ text: prompt }] }, true);
      res.json({ data: JSON.parse(cleanJsonString(text)) });
    } catch (e) { console.error("Generic Error:", e); const {status,message}=getFriendlyErrorInfo(e); res.status(status).json({error:message}); }
  });

  app.post("/api/gemini/explain-document", async (req: Request, res: Response) => {
    try {
      const { files, docType, language } = req.body as { files?: string[]; docType?: string; language?: string };
      const type = docType === "report" ? "report" : "prescription";
      if (!Array.isArray(files) || files.length === 0 || files.length > 3) { res.status(400).json({ error: "1 se 3 photo/PDF bhejo." }); return; }
      const parts: any[] = [];
      for (const f of files) {
        if (typeof f === "string" && f.startsWith("data:application/pdf;base64,")) {
          const data = f.split(",")[1] || "";
          if (!data || data.length > MAX_IMAGE_BASE64_LENGTH || !/^[A-Za-z0-9+/=]+$/.test(data)) { res.status(400).json({ error: "PDF bahut badi ya galat hai (6 MB se chhoti bhejo)." }); return; }
          parts.push({ inlineData: { data, mimeType: "application/pdf" } });
        } else {
          const img = validateBase64Image(f);
          if (!img) { res.status(400).json({ error: "Photo saaf JPG/PNG/WebP bhejo, 6 MB se chhoti." }); return; }
          parts.push({ inlineData: { data: img.data, mimeType: img.mimeType } });
        }
      }
      const task = type === "prescription"
        ? "Explain this doctor prescription in simple words: each medicine name as written, what it is generally for, timing/dose ONLY as written (mark unclear handwriting as 'saaf nahi padh paya'), tests/advice written. Never invent a medicine or dose. Never tell user to start/stop/change medicine."
        : "Explain this lab/blood report in simple words: each test, value, reference range as printed, whether value looks within/above/below printed range (flag: 'normal'|'dhyaan do'|'saaf nahi'), what test generally means. Never diagnose a disease. Abnormal does not always mean serious — say doctor will interpret with symptoms.";
      const prompt = `${task} Language: ${langOf(language)}.
Return ONLY JSON: {"title":"...","summary":"...","items":[{"heading":"...","detail":"...","flag":"optional"}],"questionsForDoctor":["..."],"disclaimer":"strong disclaimer: information only, not diagnosis/prescription, doctor se confirm karo"}`;
      const text = await generateContentWithFallback({ parts: [...parts, { text: prompt }] }, true);
      res.json({ data: JSON.parse(cleanJsonString(text)) });
    } catch (e) { console.error("Explain Doc Error:", e); const {status,message}=getFriendlyErrorInfo(e); res.status(status).json({error:message}); }
  });

  let healthTipCache: { text: string; at: number } | null = null;
  app.get("/api/gemini/health-tip", async (_req: Request, res: Response) => {
    // 6 ghante cache: har app-open par AI call nahi kharch hogi.
    res.setHeader("Cache-Control", "public, max-age=21600");
    if (healthTipCache && Date.now() - healthTipCache.at < 6 * 60 * 60 * 1000) {
      res.json({ text: healthTipCache.text });
      return;
    }
    try {
      const responseText = await generateContentWithFallback(
        { parts: [{ text: "One short health tip about medicine safety (15 words max)." }] },
        false
      );
      healthTipCache = { text: responseText, at: Date.now() };
      res.json({ text: responseText });
    } catch (error) {
      console.error("Health Tip Error:", error);
      res.json({ text: healthTipCache?.text || "Stay hydrated and check expiry dates." });
    }
  });

  app.post("/api/gemini/doctor-chat", async (req: Request, res: Response) => {
    try {
      const { history, scanHistory, mode, location, language } = req.body as {
        history?: Array<{ role: string; content: string }>;
        scanHistory?: Array<{ medicineName: string }>;
        mode?: "standard" | "deep" | "fast" | "search" | "maps";
        location?: { lat: number; lng: number } | null;
        language?: string;
      };

      if (!Array.isArray(history) || history.length === 0 || history.length > 30) {
        res.status(400).json({ error: "Conversation history is required (max 30 messages)." });
        return;
      }
      const totalHistoryChars = history.reduce(
        (sum, m) => sum + (typeof m?.content === "string" ? m.content.length : 0),
        0
      );
      if (
        totalHistoryChars > 20000 ||
        history.some((m) => typeof m?.content === "string" && m.content.length > 4000)
      ) {
        res.status(400).json({ error: "Message is too long. Please keep messages shorter." });
        return;
      }
      const safeLocation = sanitizeLocation(location);

      let contextData = "";
      if (scanHistory && scanHistory.length > 0) {
        const recentMedNames = scanHistory
          .slice(0, 5)
          .map((item) => (isCappedString(item?.medicineName, 160) ? item.medicineName : ""))
          .filter(Boolean)
          .join(", ");
        contextData = ` User's recent scanned medicines: [${recentMedNames}]. Use this context when relevant.`;
      }

      const langInstruction = language === "english"
        ? "Reply in simple English."
        : "Reply in simple Hinglish (Hindi written in Roman letters, like 'aapko bukhaar hai to aaram karo'), easy words a common Indian user understands. Medicine names can stay in English.";
      const systemInstruction = `You are MediIQ Doctor AI, a caring, clear, and safe medical companion.${contextData} ${langInstruction} Keep answers helpful, concise, and practical. ALWAYS remind the user at the end that you are an AI assistant and serious or emergency symptoms require a licensed doctor or urgent care.`;

      const selectedMode = ["standard", "deep", "fast", "search", "maps"].includes(mode as string) ? mode! : "standard";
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
              maxOutputTokens: 1400,
              tools: [{ googleMaps: {} }],
              ...(safeLocation
                ? {
                    toolConfig: {
                      retrievalConfig: {
                        latLng: {
                          latitude: safeLocation.lat,
                          longitude: safeLocation.lng,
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
          const fallbackPlaces = await queryPlacesServerFallback(latestTurn.parts[0].text, safeLocation);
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
        maxOutputTokens: selectedMode === "deep" ? 1800 : 900,
      };

      if (selectedMode === "deep") {
        config.thinkingConfig = { thinkingLevel: ThinkingLevel.XHIGH };
      } else if (selectedMode === "search") {
        config.tools = [{ googleSearch: {} }];
      }

      const wantStream = (req.body as any)?.stream === true && selectedMode !== "search";
      if (wantStream) {
        res.setHeader("Content-Type", "text/event-stream");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("X-Accel-Buffering", "no");
        try {
          const chat = ai.chats.create({ model: modelName, history: priorTurns, config: config as any });
          const stream = await chat.sendMessageStream({ message: latestTurn.parts[0].text });
          let full = "";
          for await (const chunk of stream) {
            const t = chunk.text || "";
            if (t) { full += t; res.write(`data: ${JSON.stringify({ text: t })}\n\n`); }
            if ((res as any).writableEnded) break;
          }
          if (!full) throw new Error("Empty response from AI");
          res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
        } catch (e) {
          res.write(`data: ${JSON.stringify({ error: getFriendlyErrorInfo(e).message })}\n\n`);
        }
        res.end();
        return;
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

      if (!isCappedString(query, 500) || (medicineName !== undefined && !isCappedString(medicineName, 160))) {
        res.status(400).json({ error: "Please enter a short search (max 500 characters)." });
        return;
      }
      const safeLocation = sanitizeLocation(location);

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
              maxOutputTokens: 1400,
            tools: [{ googleMaps: {} }],
            ...(safeLocation
              ? {
                  toolConfig: {
                    retrievalConfig: {
                      latLng: {
                        latitude: safeLocation.lat,
                        longitude: safeLocation.lng,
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
        const fallbackPlaces = await queryPlacesServerFallback(searchTerm, safeLocation);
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

  // Unknown API routes: JSON 404 (never the SPA shell) + security log.
  app.use("/api", (req: Request, res: Response) => {
    logSecurityEvent("unknown_api_route", req);
    res.status(404).json({ error: "Not found." });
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
  const wss = new WebSocketServer({
    server,
    path: "/ws/live",
    maxPayload: 1024 * 1024,
    verifyClient: ({ origin, req }, done) => {
      // Same-origin browsers only: voice sessions spend AI quota.
      if (!origin) return done(true);
      try {
        done(new URL(origin).host === req.headers.host, 403, "Cross-site requests are not allowed.");
      } catch {
        done(false, 403, "Cross-site requests are not allowed.");
      }
    },
  });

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
        } else if (payload.text && payload.text.length <= 2000) {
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
