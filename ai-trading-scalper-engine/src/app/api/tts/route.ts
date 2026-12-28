import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export const runtime = "nodejs";

const ELEVEN_MODEL = "eleven_flash_v2_5";
const ELEVEN_BASE = "https://api.elevenlabs.io/v1";
const OPENAI_TTS_MODEL = "gpt-4o-mini-tts";
const OPENAI_TTS_BASE = "https://api.openai.com/v1/audio/speech";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const ELEVEN_VOICES = [
  { id: "Xb7hH8MSUJpSbSDYk0k2", label: "Alice · warm, clear female" },
  { id: "EXAVITQu4vr4xnSDxMaL", label: "Bella · youthful, energetic female" },
  { id: "21m00Tcm4TlvDq8ikWAM", label: "Rachel · calm, neutral female" },
  { id: "AZnzlk1XvdvUeBnXmlld", label: "Domi · crisp, direct female" },
  { id: "pNInz6obpgDQGcFmaJgB", label: "Adam · confident male" },
  { id: "ErXwobaYiN019PkySvjV", label: "Antoni · warm, measured male" },
  { id: "MF3mGyEYCl7XYWbV9V6O", label: "Elli · neutral, professional" },
  { id: "TxGEqnHWrfWFTfGW9XjX", label: "Josh · natural, friendly male" },
] as const;

export const OPENAI_TTS_VOICES = [
  { id: "alloy", label: "Alloy · neutral, well-rounded" },
  { id: "ballad", label: "Ballad · warm, melodic male" },
  { id: "coral", label: "Coral · bright, clear female" },
  { id: "sage", label: "Sage · calm, focused" },
  { id: "ash", label: "Ash · neutral, straightforward male" },
  { id: "verse", label: "Verse · smooth, slightly deeper male" },
] as const;

function getProviderFromHeaders(req: Request): string {
  const url = new URL(req.url);
  const reqProvider = url.searchParams.get("provider") ?? "";
  if (reqProvider === "elevenlabs" || reqProvider === "openai" || reqProvider === "browser") return reqProvider;
  if (process.env.ELEVENLABS_API_KEY) return "elevenlabs";
  if (process.env.OPENAI_API_KEY) return "openai";
  return "browser";
}

async function fetchWithTimeout(url: string, init: RequestInit, ms = 10_000) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  if (url.searchParams.has("capabilities") || url.searchParams.has("providers") || url.searchParams.has("probe")) {
    const preferred = getProviderFromHeaders(req);
    const available: { provider: "elevenlabs" | "openai" | "browser"; defaultVoiceId: string; voices: { id: string; label: string }[] }[] = [];
    if (process.env.ELEVENLABS_API_KEY) {
      available.push({ provider: "elevenlabs", defaultVoiceId: ELEVEN_VOICES[0].id, voices: ELEVEN_VOICES.map((v) => ({ id: v.id, label: v.label })) });
    }
    if (process.env.OPENAI_API_KEY) {
      // Prefer coral for English clarity; fall back to alloy.
      const hasCoral = OPENAI_TTS_VOICES.some((v) => v.id === "coral");
      available.push({ provider: "openai", defaultVoiceId: hasCoral ? "coral" : "alloy", voices: OPENAI_TTS_VOICES.map((v) => ({ id: v.id, label: v.label })) });
    }
    available.push({ provider: "browser", defaultVoiceId: "", voices: [] });
    const defaultProvider =
      preferred === "elevenlabs" && process.env.ELEVENLABS_API_KEY
        ? "elevenlabs"
        : preferred === "openai" && process.env.OPENAI_API_KEY
        ? "openai"
        : preferred === "browser"
        ? "browser"
        : available[0].provider;
    const defaultVoiceId =
      available.find((p) => p.provider === defaultProvider)?.defaultVoiceId ?? "";
    return NextResponse.json({
      defaultProvider,
      neuralAvailable: defaultProvider !== "browser",
      providers: available,
      defaultVoiceId,
    });
  }
  return NextResponse.json(
    { error: "Use POST to synthesize speech. GET /api/tts?capabilities=1 returns available voices." },
    { status: 400 },
  );
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    text?: string;
    provider?: "auto" | "elevenlabs" | "openai" | "browser";
    voiceId?: string;
    speed?: number;
  };
  const raw = typeof body.text === "string" ? body.text : "";
  const text = raw.trim();
  if (!text) {
    return NextResponse.json({ error: "Provide text to synthesize." }, { status: 400 });
  }
  if (text.length > 2000) {
    return NextResponse.json({ error: "Text too long. Send chunks under 2000 characters." }, { status: 413 });
  }

  const requested = body.provider === "auto" ? undefined : body.provider;
  const voiceId = typeof body.voiceId === "string" ? body.voiceId : "";
  const speed = typeof body.speed === "number" && isFinite(body.speed) ? Math.max(0.75, Math.min(1.25, body.speed)) : 1.0;
  const elevenKey = process.env.ELEVENLABS_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;

  const wanted = requested
    ?? (elevenKey ? "elevenlabs" : openaiKey ? "openai" : "browser");

  let upstream: Response | null = null;
  let usedProvider: "elevenlabs" | "openai" | null = null;

  try {
    if (wanted === "elevenlabs" && elevenKey) {
      const vId = voiceId && ELEVEN_VOICES.some((v) => v.id === voiceId) ? voiceId : ELEVEN_VOICES[0].id;
      upstream = await fetchWithTimeout(
        `${ELEVEN_BASE}/text-to-speech/${encodeURIComponent(vId)}?output_format=mp3_44100_128`,
        {
          method: "POST",
          headers: {
            "xi-api-key": elevenKey,
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text,
            model_id: ELEVEN_MODEL,
            speed: clamp(speed, 0.7, 1.2),
            voice_settings: { stability: 0.42, similarity_boost: 0.78, style: 0.16, use_speaker_boost: true },
          }),
        },
        12_000,
      );
      usedProvider = "elevenlabs";
    } else if (wanted === "openai" && openaiKey) {
      const allowed = new Set<string>(OPENAI_TTS_VOICES.map((v) => v.id));
      const vId: "alloy" | "ballad" | "coral" | "sage" | "ash" | "verse" =
        voiceId && allowed.has(voiceId) ? (voiceId as "alloy" | "ballad" | "coral" | "sage" | "ash" | "verse") : "coral";
      upstream = await fetchWithTimeout(
        OPENAI_TTS_BASE,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${openaiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: OPENAI_TTS_MODEL,
            voice: vId,
            input: text,
            format: "mp3",
            speed,
            instructions:
              "You are TALON, a calm, composed, razor-sharp AI desk intelligence in the understated cadence of F.R.I.D.A.Y. Deliver the exact text briskly and clearly with effortless authority, zero hype, and natural pacing on prices, pips, R-multiples, and percentages. Never add extra commentary or alter any number.",
          }),
        },
        15_000,
      );
      usedProvider = "openai";
    }
  } catch {
    upstream = null;
  }

  if (!upstream || !upstream.ok || usedProvider === null) {
    return NextResponse.json(
      {
        error: "Neural TTS unavailable",
        provider: "browser",
        reason: !upstream ? "upstream timeout or network error" : `upstream HTTP ${upstream.status}`,
      },
      { status: 503 },
    );
  }

  const arrayBuffer = await upstream.arrayBuffer();
  if (!arrayBuffer || arrayBuffer.byteLength < 200) {
    return NextResponse.json({ error: "Upstream returned empty audio", provider: "browser" }, { status: 502 });
  }
  const headers = new Headers({
    "Content-Type": "audio/mpeg",
    "Cache-Control": "public, max-age=300, s-maxage=300",
    "X-TTS-Provider": usedProvider,
    "X-TTS-CharCount": String(text.length),
    "X-Accel-Buffering": "no",
  });
  return new Response(Buffer.from(arrayBuffer), { status: 200, headers });
}
