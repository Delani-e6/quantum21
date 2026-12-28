"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Analysis, clamp, fmtPrice, instrument } from "@/lib/engine";
import {
  AssistantAction,
  AssistantProvider,
  CitationSource,
  PendingConfirmation,
  VOICE_COMMANDS_GUIDE,
  VoiceMessageItem,
  VoiceStyle,
  splitSpeechChunks,
  stripWakeWord,
  toSpokenText,
} from "@/lib/assistant";
import VoiceOrb from "@/components/VoiceOrb";
import {
  ArrowLeft,
  AudioLines,
  BellRing,
  Check,
  ChevronDown,
  GripVertical,
  Loader2,
  Mic,
  MicOff,
  Radio,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  TriangleAlert,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";

type SpeechRecognitionAlternativeLike = { transcript: string; confidence: number };
type SpeechRecognitionResultLike = { isFinal: boolean; length: number; [index: number]: SpeechRecognitionAlternativeLike };
type SpeechRecognitionEventLike = { resultIndex: number; results: { length: number; [index: number]: SpeechRecognitionResultLike } };
type SpeechRecognitionErrorEventLike = { error: string; message?: string };
type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

type VoicePhase = "idle" | "listening" | "thinking" | "speaking";

type TtsProvider = "auto" | "elevenlabs" | "openai" | "browser";

type NeuralVoice = { id: string; label: string };

type VoicePrefs = {
  voiceURI: string;
  ttsProvider: TtsProvider;
  neuralVoiceId: string;
  rate: number;
  pitch: number;
  muted: boolean;
  autoSpeak: boolean;
  handsFree: boolean;
  alertCallouts: boolean;
  agentCallouts: boolean;
  biasCallouts: boolean;
  chimes: boolean;
  style: VoiceStyle;
};

const DEFAULT_PREFS: VoicePrefs = {
  voiceURI: "",
  ttsProvider: "auto",
  neuralVoiceId: "",
  rate: 1.05,
  pitch: 1.0,
  muted: false,
  autoSpeak: true,
  handsFree: false,
  alertCallouts: true,
  agentCallouts: true,
  biasCallouts: false,
  chimes: true,
  style: "concise",
};

const HIGH_SIGNAL_EVENTS = new Set([
  "proposal.approved",
  "proposal.auto_promoted",
  "risk_guard.stand_down",
  "risk_guard.veto",
  "job.dead_lettered",
  "regime.high_volatility",
]);

const CITATION_BADGE_STYLE: Record<CitationSource, string> = {
  Chart: "border-cyan-400/30 bg-cyan-500/10 text-cyan-200",
  MTF: "border-sky-400/30 bg-sky-500/10 text-sky-200",
  Scanner: "border-teal-400/30 bg-teal-500/10 text-teal-200",
  "Risk Guard": "border-amber-400/35 bg-amber-500/10 text-amber-200",
  "Agent Ops": "border-violet-400/35 bg-violet-500/10 text-violet-200",
  Backtest: "border-indigo-400/35 bg-indigo-500/10 text-indigo-200",
  Journal: "border-emerald-400/30 bg-emerald-500/10 text-emerald-200",
};

const PREFS_KEY = "talon-voice-prefs-v2";
const POS_KEY = "talon-voice-pos-v1";
const DEFAULT_POS = { right: 20, bottom: 20 };

export type VoiceAlertEvent = {
  id: number;
  symbol: string;
  text: string;
};

export type VoiceAssistantProps = {
  symbol: string;
  timeframe: string;
  analysis: Analysis | null;
  account: number;
  riskPct: number;
  alertEvent: VoiceAlertEvent | null;
  onExecuteAction: (action: AssistantAction) => Promise<void> | void;
};

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function isSafariOrIos(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua);
  const isSafari = /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(ua);
  return isIos || isSafari;
}

function rankVoice(v: SpeechSynthesisVoice): number {
  let score = 0;
  const lang = v.lang.toLowerCase();
  const name = v.name.toLowerCase();
  if (lang === "en-us") score += 40;
  else if (lang === "en-gb") score += 36;
  else if (lang.startsWith("en")) score += 25;
  else return -100;
  if (/natural|neural|enhanced|premium|online/.test(name)) score += 30;
  if (/google us english|google uk english|samantha|ava|daniel|aaron|aria|guy|jenny|sonia|ryan/.test(name)) score += 18;
  if (v.default) score += 6;
  if (/compact|espeak|novelty|whisper|zarvox|bad news|good news|trinoids/.test(name)) score -= 40;
  return score;
}

function playEarcon(kind: "start" | "done" | "alert", enabled: boolean) {
  if (!enabled || typeof window === "undefined") return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    const tone = (freq: number, offset: number, dur: number, gainPeak: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + offset + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
    };
    if (kind === "start") {
      tone(520, 0, 0.08, 0.032);
      tone(740, 0.055, 0.09, 0.028);
    } else if (kind === "done") {
      tone(660, 0, 0.07, 0.024);
      tone(500, 0.05, 0.08, 0.02);
    } else {
      tone(620, 0, 0.1, 0.035);
      tone(880, 0.09, 0.14, 0.035);
    }
    setTimeout(() => { ctx.close().catch(() => {}); }, 450);
  } catch {
    // Autoplay policy or missing audio device
  }
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/[.07] glass-soft px-3 py-2.5 text-left transition hover:border-white/15"
    >
      <span className="min-w-0">
        <span className="block text-[12.5px] font-semibold text-zinc-100">{label}</span>
        <span className="mt-0.5 block text-[10.5px] leading-snug text-zinc-500">{hint}</span>
      </span>
      <span
        className={`relative h-5 w-9 shrink-0 rounded-full border transition ${
          checked ? "border-lime-300 bg-lime-300" : "border-white/15 glass-soft"
        }`}
      >
        <span
          className={`absolute top-0.5 h-3.5 w-3.5 rounded-full transition-all ${
            checked ? "left-[18px] bg-black" : "left-0.5 bg-zinc-400"
          }`}
        />
      </span>
    </button>
  );
}

export default function VoiceAssistant({
  symbol,
  timeframe,
  analysis,
  account,
  riskPct,
  alertEvent,
  onExecuteAction,
}: VoiceAssistantProps) {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"chat" | "settings">("chat");
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [prefs, setPrefs] = useState<VoicePrefs>(DEFAULT_PREFS);
  const [pos, setPos] = useState(DEFAULT_POS);
  const [dragging, setDragging] = useState(false);

  const [sttSupported, setSttSupported] = useState(true);
  const [ttsSupported, setTtsSupported] = useState(true);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [provider, setProvider] = useState<AssistantProvider>("engine");

  const [neuralCapabilities, setNeuralCapabilities] = useState<{
    defaultProvider: TtsProvider;
    neuralAvailable: boolean;
    providers: { provider: TtsProvider; voices: NeuralVoice[]; defaultVoiceId: string }[];
  } | null>(null);
  const [neuralLoading, setNeuralLoading] = useState(false);
  const [neuralError, setNeuralError] = useState<string | null>(null);
  const [ttsFallbackActive, setTtsFallbackActive] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const ttsChunkIdxRef = useRef(0);
  const ttsResumeListeningRef = useRef<(() => void) | null>(null);

  const [messages, setMessages] = useState<VoiceMessageItem[]>([]);
  const [interim, setInterim] = useState("");
  const [caption, setCaption] = useState("");
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<{ kind: "warn" | "info"; text: string } | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<number | string | null>(null);
  const [collapsedBanner, setCollapsedBanner] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
  const [ambient3d, setAmbient3d] = useState(true);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const pendingConfirmRef = useRef<PendingConfirmation | null>(null);
  const lastAgentEventIdRef = useRef<number | null>(null);
  const lastAgentSquawkAtRef = useRef(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const phaseRef = useRef<VoicePhase>(phase);
  const prefsRef = useRef<VoicePrefs>(prefs);
  const voicesRef = useRef<SpeechSynthesisVoice[]>(voices);
  const messagesRef = useRef<VoiceMessageItem[]>(messages);
  const ctxPropsRef = useRef({ symbol, timeframe, account, riskPct, onExecuteAction });

  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const recManualStopRef = useRef(false);
  const recSubmittedRef = useRef(false);
  const recTranscriptRef = useRef("");
  const noSpeechCountRef = useRef(0);
  const micFallbackNoStreamRef = useRef(false);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const freqBufRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const pulseRef = useRef(0);
  const userSpeakingRef = useRef(false);

  const speakSessionRef = useRef(0);
  const speakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const relistenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortReqRef = useRef<AbortController | null>(null);
  const lastAlertIdRef = useRef<number | null>(null);
  const prevBiasRef = useRef<{ key: string; bias: string; lastSquawk: number } | null>(null);

  const dragRef = useRef<{
    startX: number;
    startY: number;
    startRight: number;
    startBottom: number;
    moved: boolean;
    width: number;
    height: number;
  } | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => { openRef.current = open; }, [open]);
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  useEffect(() => { prefsRef.current = prefs; }, [prefs]);
  useEffect(() => { voicesRef.current = voices; }, [voices]);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  useEffect(() => { pendingConfirmRef.current = pendingConfirm; }, [pendingConfirm]);
  useEffect(() => {
    ctxPropsRef.current = { symbol, timeframe, account, riskPct, onExecuteAction };
  }, [symbol, timeframe, account, riskPct, onExecuteAction]);

  const updatePrefs = useCallback((patch: Partial<VoicePrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      prefsRef.current = next;
      try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  }, []);

  const clampPos = useCallback((right: number, bottom: number, boxW?: number, boxH?: number) => {
    if (typeof window === "undefined") return { right, bottom };
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = boxW ?? containerRef.current?.offsetWidth ?? (openRef.current ? Math.min(392, vw - 24) : 170);
    const h = boxH ?? containerRef.current?.offsetHeight ?? (openRef.current ? Math.min(620, vh - 88) : 52);
    const pad = vw < 640 ? 12 : 16;
    const maxRight = Math.max(pad, vw - w - pad);
    const maxBottom = Math.max(pad, vh - h - 68);
    return {
      right: clamp(Math.round(right), pad, maxRight),
      bottom: clamp(Math.round(bottom), pad, maxBottom),
    };
  }, []);

  // ---------- Audio meter cleanup ----------
  const stopMicMeter = useCallback(() => {
    analyserRef.current = null;
    freqBufRef.current = null;
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }, []);

  const startMicMeter = useCallback(async () => {
    if (micFallbackNoStreamRef.current || isSafariOrIos()) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (!mountedRef.current || phaseRef.current !== "listening") {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const ctx = new Ctx();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.78;
      src.connect(analyser);
      micStreamRef.current = stream;
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      freqBufRef.current = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    } catch {
      // Visualizer gracefully falls back to speech-event-driven animation
    }
  }, []);

  // ---------- Audio URL cleanup ----------
  const releaseAudioUrl = useCallback(() => {
    if (audioUrlRef.current) {
      try { URL.revokeObjectURL(audioUrlRef.current); } catch { /* ignore */ }
      audioUrlRef.current = null;
    }
    if (audioRef.current) {
      try { audioRef.current.pause(); } catch { /* ignore */ }
      audioRef.current.src = "";
      audioRef.current = null;
    }
  }, []);

  const stopNeuralPlayback = useCallback((alsoAbort = true) => {
    if (alsoAbort && ttsAbortRef.current) {
      try { ttsAbortRef.current.abort(); } catch { /* ignore */ }
      ttsAbortRef.current = null;
    }
    releaseAudioUrl();
    setNeuralLoading(false);
  }, [releaseAudioUrl]);

  // ---------- TTS ----------
  const stopSpeaking = useCallback(() => {
    speakSessionRef.current += 1;
    if (speakTimerRef.current) { clearTimeout(speakTimerRef.current); speakTimerRef.current = null; }
    stopNeuralPlayback(true);
    setTtsFallbackActive(false);
    ttsResumeListeningRef.current = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
    setSpeakingMsgId(null);
    setCaption("");
    if (phaseRef.current === "speaking") {
      phaseRef.current = "idle";
      setPhase("idle");
    }
  }, [stopNeuralPlayback]);

  const startListeningRef = useRef<(opts?: { fromHandsFree?: boolean; skipMeter?: boolean }) => void>(() => {});

  // ---------- Neural TTS playback ----------
  const finalizeTts = useCallback((session: number, allowRelisten?: boolean) => {
    if (speakSessionRef.current !== session || !mountedRef.current) return;
    if (speakTimerRef.current) { clearTimeout(speakTimerRef.current); speakTimerRef.current = null; }
    stopNeuralPlayback(true);
    setSpeakingMsgId(null);
    setCaption("");
    setNeuralLoading(false);
    setNeuralError(null);
    phaseRef.current = "idle";
    setPhase("idle");
    if (allowRelisten && prefsRef.current.handsFree && getRecognitionCtor()) {
      if (relistenTimerRef.current) clearTimeout(relistenTimerRef.current);
      relistenTimerRef.current = setTimeout(() => {
        if (mountedRef.current && prefsRef.current.handsFree && phaseRef.current === "idle") {
          startListeningRef.current({ fromHandsFree: true });
        }
      }, 360);
    }
  }, [stopNeuralPlayback]);

  const playOneAudioChunk = useCallback(async (session: number, chunk: string, provider: TtsProvider, voiceId: string, speed: number) => {
    if (speakSessionRef.current !== session || !mountedRef.current) return;
    setCaption(chunk);
    pulseRef.current = 0.82;

    releaseAudioUrl();
    const ac = new AbortController();
    ttsAbortRef.current = ac;
    setNeuralLoading(true);

    let res: globalThis.Response;
    try {
      res = await fetch("/api/tts", {
        method: "POST",
        signal: ac.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: chunk, provider, voiceId, speed }),
      });
    } catch {
      throw new Error("network");
    } finally {
      setNeuralLoading(false);
    }

    if (!res.ok || speakSessionRef.current !== session) {
      const errTxt = await res.text().catch(() => "");
      if (speakSessionRef.current !== session) return;
      throw new Error(`upstream ${res.status} ${errTxt.slice(0, 120)}`);
    }

    const blob = await res.blob();
    if (!blob || blob.size < 200) throw new Error("empty");
    const url = URL.createObjectURL(blob);
    audioUrlRef.current = url;

    await new Promise<void>((resolve, reject) => {
      if (speakSessionRef.current !== session) return resolve();
      const audio = new Audio();
      audioRef.current = audio;
      audio.preload = "auto";
      audio.src = url;
      let done = false;
      const cleanup = () => {
        done = true;
        releaseAudioUrl();
      };
      audio.onended = () => { if (!done) { cleanup(); resolve(); } };
      audio.onerror = () => { if (!done) { cleanup(); reject(new Error("audio-error")); } };
      audio.onpause = () => { if (ac.signal.aborted && !done) { cleanup(); resolve(); } };
      ac.signal.addEventListener("abort", () => { if (!done) { cleanup(); resolve(); } });
      audio.play().catch((e) => { if (!done) { cleanup(); reject(e); } });
    });
  }, [releaseAudioUrl]);

  const speakBrowser = useCallback(
    (rawSpeech: string, opts: { msgId?: number | string | null; allowRelisten?: boolean; session: number }) => {
      const p = prefsRef.current;
      const chunks = splitSpeechChunks(rawSpeech, 185);
      if (!chunks.length) { finalizeTts(opts.session, opts.allowRelisten); return; }

      const avail = voicesRef.current.length ? voicesRef.current : window.speechSynthesis.getVoices();
      const chosen =
        avail.find((v) => v.voiceURI === p.voiceURI) ??
        [...avail].sort((a, b) => rankVoice(b) - rankVoice(a)).find((v) => rankVoice(v) > 0) ??
        null;

      phaseRef.current = "speaking";
      setPhase("speaking");
      setSpeakingMsgId(opts.msgId ?? null);

      const finish = () => finalizeTts(opts.session, opts.allowRelisten);

      const speakChunk = (idx: number) => {
        if (speakSessionRef.current !== opts.session || !mountedRef.current) return;
        if (idx >= chunks.length) { finish(); return; }
        const chunk = chunks[idx];
        setCaption(chunk);
        pulseRef.current = 0.85;
        const utter = new SpeechSynthesisUtterance(chunk);
        if (chosen) utter.voice = chosen;
        utter.lang = chosen?.lang || "en-US";
        utter.rate = clamp(p.rate, 0.75, 1.5);
        utter.pitch = clamp(p.pitch, 0.8, 1.2);
        utter.onboundary = () => { if (speakSessionRef.current === opts.session) pulseRef.current = 0.65 + Math.random() * 0.35; };
        let done = false;
        const next = () => {
          if (done) return;
          done = true;
          if (speakTimerRef.current) { clearTimeout(speakTimerRef.current); speakTimerRef.current = null; }
          speakChunk(idx + 1);
        };
        utter.onend = next;
        utter.onerror = (ev) => {
          if (ev.error === "canceled" || ev.error === "interrupted") {
            finish();
            return;
          }
          next();
        };
        const maxMs = Math.max(4200, Math.round((chunk.length * 95) / utter.rate) + 2800);
        speakTimerRef.current = setTimeout(next, maxMs);
        try { window.speechSynthesis.speak(utter); } catch { finish(); }
      };
      if (speakTimerRef.current) { clearTimeout(speakTimerRef.current); speakTimerRef.current = null; }
      speakTimerRef.current = setTimeout(() => speakChunk(0), 40);
    },
    [finalizeTts],
  );

  const speak = useCallback(
    (
      rawSpeech: string,
      opts?: { msgId?: number | string | null; force?: boolean; allowRelisten?: boolean; displayText?: string },
    ) => {
      const p = prefsRef.current;
      const shouldSpeak = opts?.force || (!p.muted && p.autoSpeak);
      const hasBrowserTts = typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
      const caps = neuralCapabilities;

      if (!openRef.current && (opts?.displayText || rawSpeech)) {
        setCollapsedBanner(opts?.displayText ?? rawSpeech);
        if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
        bannerTimerRef.current = setTimeout(() => {
          if (mountedRef.current) setCollapsedBanner(null);
        }, 9000);
      }

      if (!shouldSpeak) {
        if (phaseRef.current !== "listening") {
          phaseRef.current = "idle";
          setPhase("idle");
        }
        return;
      }

      // Normalize: strip markdown/artifacts that should not be read.
      const cleanedText = rawSpeech
        .replace(/\*\*(.+?)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/^\s*[-•*]\s+/gm, ", ")
        .replace(/[▸▶◀●○◦▪▫]+/g, "")
        .replace(/\s+/g, " ")
        .trim();

      const chunks = splitSpeechChunks(cleanedText, 380).filter((c) => c.trim().length > 0);
      if (!chunks.length) {
        phaseRef.current = "idle";
        setPhase("idle");
        return;
      }

      // Cancel any ongoing speech (both neural and browser) before starting new
      speakSessionRef.current += 1;
      const session = speakSessionRef.current;
      stopNeuralPlayback(true);
      setTtsFallbackActive(false);
      if (hasBrowserTts) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } }
      ttsResumeListeningRef.current = null;
      setNeuralError(null);
      setSpeakingMsgId(opts?.msgId ?? null);
      if (speakTimerRef.current) { clearTimeout(speakTimerRef.current); speakTimerRef.current = null; }

      // Determine which TTS backend to use (accounting for user preference and capabilities).
      let chosenProvider: TtsProvider = "browser";
      let chosenVoiceId = "";
      if (p.ttsProvider !== "browser" && caps?.neuralAvailable) {
        const pref = p.ttsProvider === "auto" ? caps.defaultProvider : p.ttsProvider;
        const neuralProv = caps.providers.find((pp) => pp.provider === pref && pp.provider !== "browser");
        if (neuralProv) {
          chosenProvider = neuralProv.provider;
          const voiceBelongs = !!p.neuralVoiceId && neuralProv.voices.some((v) => v.id === p.neuralVoiceId);
          chosenVoiceId = voiceBelongs ? p.neuralVoiceId : neuralProv.defaultVoiceId;
        }
      }

      const doBrowserFallback = () => {
        if (speakSessionRef.current !== session || !mountedRef.current) return;
            releaseAudioUrl();
            if (!hasBrowserTts) { finalizeTts(session, opts?.allowRelisten); return; }
            setTtsFallbackActive(true);
            speakBrowser(cleanedText, { msgId: opts?.msgId ?? null, allowRelisten: opts?.allowRelisten, session });
      };

      if (chosenProvider === "browser" || !caps) {
        if (!hasBrowserTts) {
          setNotice({ kind: "warn", text: "Voice output isn't available on this device right now." });
          phaseRef.current = "idle";
          setPhase("idle");
          return;
        }
        speakBrowser(cleanedText, { msgId: opts?.msgId ?? null, allowRelisten: opts?.allowRelisten, session });
        return;
      }

      // Neural path
      phaseRef.current = "speaking";
      setPhase("speaking");
      setSpeakingMsgId(opts?.msgId ?? null);
      ttsResumeListeningRef.current = () => {
        if (opts?.allowRelisten && prefsRef.current.handsFree && getRecognitionCtor()) {
          if (relistenTimerRef.current) clearTimeout(relistenTimerRef.current);
          relistenTimerRef.current = setTimeout(() => {
            if (mountedRef.current && prefsRef.current.handsFree && phaseRef.current === "idle") {
              startListeningRef.current({ fromHandsFree: true });
            }
          }, 360);
        }
      };

      (async () => {
        ttsChunkIdxRef.current = 0;
        for (let i = 0; i < chunks.length; i++) {
          if (speakSessionRef.current !== session) return;
          ttsChunkIdxRef.current = i;
          try {
            await playOneAudioChunk(session, chunks[i], chosenProvider, chosenVoiceId, clamp(p.rate, 0.8, 1.15));
          } catch (e) {
            if (speakSessionRef.current !== session) return;
            console.warn("[TALON] neural TTS failed, falling back to browser TTS:", (e as Error)?.message);
            ttsResumeListeningRef.current = null;
            stopNeuralPlayback(false);
            setNeuralError("Neural TTS unavailable · fell back to browser speech.");
            doBrowserFallback();
            return;
          }
        }
        if (speakSessionRef.current !== session) return;
        releaseAudioUrl();
        ttsAbortRef.current = null;
        setNeuralLoading(false);
        finalizeTts(session, opts?.allowRelisten);
      })();
    },
    [finalizeTts, neuralCapabilities, playOneAudioChunk, releaseAudioUrl, speakBrowser, stopNeuralPlayback],
  );

  // ---------- STT ----------
  const stopListening = useCallback(() => {
    if (relistenTimerRef.current) { clearTimeout(relistenTimerRef.current); relistenTimerRef.current = null; }
    recManualStopRef.current = true;
    userSpeakingRef.current = false;
    const rec = recRef.current;
    recRef.current = null;
    if (rec) {
      try { rec.stop(); } catch { try { rec.abort(); } catch { /* ignore */ } }
    }
    stopMicMeter();
    setInterim("");
    if (phaseRef.current === "listening") {
      phaseRef.current = "idle";
      setPhase("idle");
    }
  }, [stopMicMeter]);

  const clearHistory = useCallback(async () => {
    setClearing(true);
    try {
      await fetch("/api/assistant", { method: "DELETE" });
      setMessages([]);
      setNotice({ kind: "info", text: "Voice transcript cleared." });
    } catch {
      setNotice({ kind: "warn", text: "Couldn't clear history right now." });
    } finally {
      setClearing(false);
    }
  }, []);

  const submitPrompt = useCallback(
    async (raw: string, source: "voice" | "typed" | "brief") => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const cleaned = stripWakeWord(trimmed).toLowerCase().replace(/[.!?]+$/, "").trim();
      setNotice(null);
      setInterim("");

      // Instant local voice-control commands (never hit the network)
      if (/^(stop|stop talking|stop speaking|quiet|be quiet|silence|cancel|shut up|enough|pause)$/.test(cleaned)) {
        stopSpeaking();
        return;
      }
      if (/^(stop listening|pause listening|goodbye|bye|go to sleep|hands free off|turn off hands free)$/.test(cleaned)) {
        updatePrefs({ handsFree: false });
        stopListening();
        stopSpeaking();
        setNotice({ kind: "info", text: "Hands-free paused. Tap the mic anytime." });
        return;
      }
      if (/^(mute|mute voice|mute audio|sound off|turn off voice)$/.test(cleaned)) {
        updatePrefs({ muted: true });
        stopSpeaking();
        setNotice({ kind: "info", text: "Voice output muted. Replies will still appear below." });
        return;
      }
      if (/^(unmute|unmute voice|unmute audio|sound on|turn on voice)$/.test(cleaned)) {
        updatePrefs({ muted: false });
        speak("Voice unmuted.", { force: true, allowRelisten: source === "voice" });
        return;
      }
      if (/^(minimize|minimise|close|close assistant|hide assistant|collapse)$/.test(cleaned)) {
        updatePrefs({ handsFree: false });
        stopListening();
        stopSpeaking();
        setOpen(false);
        return;
      }
      if (/^(repeat|repeat that|say that again|come again|one more time)$/.test(cleaned)) {
        const lastAi = [...messagesRef.current].reverse().find((m) => m.role === "assistant");
        if (lastAi) {
          if (prefsRef.current.muted) updatePrefs({ muted: false });
          speak(lastAi.speech || toSpokenText(lastAi.text), { msgId: lastAi.id, force: true, allowRelisten: source === "voice", displayText: lastAi.text });
        } else {
          setNotice({ kind: "info", text: "Nothing to repeat yet — try “Brief me”." });
        }
        return;
      }
      if (/^(clear chat|clear history|clear transcript|clear log)$/.test(cleaned)) {
        await clearHistory();
        return;
      }

      // Voice confirmation / cancellation for guarded write actions
      if (pendingConfirmRef.current && /^(confirm|yes|execute|proceed|do it|save it|approved?|go ahead)$/.test(cleaned)) {
        const pending = pendingConfirmRef.current;
        setPendingConfirm(null);
        setConfirmBusy(true);
        stopSpeaking();
        try {
          await ctxPropsRef.current.onExecuteAction(pending.action);
          const reply = `Confirmed. ${pending.actionLabel} executed (paper only).`;
          const aiMsg: VoiceMessageItem = {
            id: `conf-${Date.now()}`,
            role: "assistant",
            text: reply,
            speech: toSpokenText(reply),
            source,
            symbol: ctxPropsRef.current.symbol,
            timeframe: ctxPropsRef.current.timeframe,
            actionLabels: [pending.actionLabel],
            citations: pending.citations,
            createdAt: new Date().toISOString(),
          };
          setMessages((prev) => [...prev.slice(-39), aiMsg]);
          speak(aiMsg.speech!, { msgId: aiMsg.id, allowRelisten: source === "voice" || prefsRef.current.handsFree, displayText: reply });
        } finally {
          setConfirmBusy(false);
        }
        return;
      }
      if (pendingConfirmRef.current && /^(no|abort|discard|never ?mind|drop it|cancel that|cancel order|cancel plan)$/.test(cleaned)) {
        setPendingConfirm(null);
        stopSpeaking();
        setNotice({ kind: "info", text: "Drafted action discarded." });
        return;
      }

      // Instant barge-in: cancel any prior speech or in-flight request
      stopSpeaking();
      setPendingConfirm(null);
      if (abortReqRef.current) abortReqRef.current.abort();
      const controller = new AbortController();
      abortReqRef.current = controller;

      const { symbol: curSym, timeframe: curTf, account: curAcc, riskPct: curRisk } = ctxPropsRef.current;
      const tempUserId = `u-${Date.now()}`;
      const optimisticUser: VoiceMessageItem = {
        id: tempUserId,
        role: "user",
        text: trimmed,
        source,
        symbol: curSym,
        timeframe: curTf,
        actionLabels: [],
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev.slice(-38), optimisticUser]);
      setTab("chat");
      phaseRef.current = "thinking";
      setPhase("thinking");

      try {
        const res = await fetch("/api/assistant", {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: trimmed,
            symbol: curSym,
            timeframe: curTf,
            account: curAcc,
            riskPct: curRisk,
            style: prefsRef.current.style,
            source,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Assistant request failed.");
        if (!mountedRef.current) return;

        if (data.configuredProvider) setProvider(data.configuredProvider);

        // Execute any returned desk actions sequentially
        const actions: AssistantAction[] = Array.isArray(data.actions) ? data.actions : [];
        for (const act of actions) {
          try {
            await ctxPropsRef.current.onExecuteAction(act);
          } catch {
            // Individual action errors are surfaced via the desk toast
          }
        }

        const citations: CitationSource[] = Array.isArray(data.citations) ? data.citations : [];
        const baseMsg: VoiceMessageItem = data.assistantMessage ?? {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: data.reply,
          speech: data.speech,
          source,
          symbol: data.symbol ?? curSym,
          timeframe: data.timeframe ?? curTf,
          actionLabels: Array.isArray(data.actionLabels) ? data.actionLabels : [],
          createdAt: new Date().toISOString(),
        };
        const aiMsg: VoiceMessageItem = {
          ...baseMsg,
          citations: citations.length ? citations : baseMsg.citations,
        };

        if (data.pendingConfirmation) {
          setPendingConfirm(data.pendingConfirmation as PendingConfirmation);
        }

        setMessages((prev) => {
          const next = prev.map((m) => (m.id === tempUserId && data.userMessage ? data.userMessage : m));
          return [...next, aiMsg].slice(-40);
        });

        const speechText = String(data.speech || toSpokenText(data.reply || ""));
        speak(speechText, {
          msgId: aiMsg.id,
          allowRelisten: source === "voice" || prefsRef.current.handsFree,
          displayText: aiMsg.text,
        });
      } catch (e) {
        if ((e as Error)?.name === "AbortError" || !mountedRef.current) return;
        const msg = e instanceof Error ? e.message : "Couldn't reach the assistant.";
        setNotice({ kind: "warn", text: msg });
        phaseRef.current = "idle";
        setPhase("idle");
      }
    },
    [clearHistory, speak, stopListening, stopSpeaking, updatePrefs],
  );

  const startListening = useCallback(
    (opts?: { fromHandsFree?: boolean; skipMeter?: boolean }) => {
      const Ctor = getRecognitionCtor();
      if (!Ctor) {
        setSttSupported(false);
        setOpen(true);
        setNotice({
          kind: "warn",
          text: "Voice recognition isn't supported in this browser (try Chrome, Edge, or Safari). Type a command or tap a chip — spoken replies still work.",
        });
        setTimeout(() => inputRef.current?.focus(), 80);
        return;
      }

      if (relistenTimerRef.current) { clearTimeout(relistenTimerRef.current); relistenTimerRef.current = null; }
      stopSpeaking();
      if (recRef.current) {
        recManualStopRef.current = true;
        try { recRef.current.abort(); } catch { /* ignore */ }
        recRef.current = null;
      }

      setNotice(null);
      setInterim("");
      recManualStopRef.current = false;
      recSubmittedRef.current = false;
      recTranscriptRef.current = "";
      userSpeakingRef.current = false;

      const rec = new Ctor();
      rec.lang = "en-US";
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        if (!mountedRef.current) return;
        phaseRef.current = "listening";
        setPhase("listening");
        if (!opts?.fromHandsFree) {
          playEarcon("start", prefsRef.current.chimes && !prefsRef.current.muted);
        }
        if (!opts?.skipMeter) {
          void startMicMeter();
        }
      };

      rec.onspeechstart = () => {
        userSpeakingRef.current = true;
        pulseRef.current = 0.9;
      };
      rec.onspeechend = () => {
        userSpeakingRef.current = false;
      };

      rec.onresult = (ev) => {
        let finalText = "";
        let interimText = "";
        for (let i = 0; i < ev.results.length; i++) {
          const r = ev.results[i];
          const t = r[0]?.transcript ?? "";
          if (r.isFinal) finalText += t;
          else interimText += t;
        }
        const combined = (finalText || interimText).trim();
        recTranscriptRef.current = combined;
        pulseRef.current = 0.7 + Math.random() * 0.3;
        setInterim(combined);
        if (finalText.trim() && !recSubmittedRef.current) {
          recSubmittedRef.current = true;
          noSpeechCountRef.current = 0;
          stopMicMeter();
          playEarcon("done", prefsRef.current.chimes && !prefsRef.current.muted);
          try { rec.stop(); } catch { /* ignore */ }
          void submitPrompt(finalText.trim(), "voice");
        }
      };

      rec.onerror = (ev) => {
        if (!mountedRef.current) return;
        const err = ev.error;
        if (err === "aborted" || recManualStopRef.current) return;
        if (err === "audio-capture" && micStreamRef.current && !opts?.skipMeter) {
          // Some OS/browser combos reject sharing the mic between getUserMedia and SpeechRecognition
          micFallbackNoStreamRef.current = true;
          stopMicMeter();
          recRef.current = null;
          setTimeout(() => startListeningRef.current({ fromHandsFree: opts?.fromHandsFree, skipMeter: true }), 120);
          return;
        }
        stopMicMeter();
        userSpeakingRef.current = false;
        if (err === "not-allowed" || err === "service-not-allowed") {
          updatePrefs({ handsFree: false });
          setNotice({ kind: "warn", text: "Microphone permission is blocked. Allow mic access in your browser, or type below." });
        } else if (err === "audio-capture") {
          updatePrefs({ handsFree: false });
          setNotice({ kind: "warn", text: "No microphone found. Connect a mic or use the quick chips and text box below." });
        } else if (err === "network") {
          updatePrefs({ handsFree: false });
          setNotice({ kind: "warn", text: "Speech recognition couldn't reach the browser voice service. Type below or tap Brief me." });
        } else if (err === "no-speech") {
          if (prefsRef.current.handsFree && noSpeechCountRef.current < 1) {
            noSpeechCountRef.current += 1;
            relistenTimerRef.current = setTimeout(() => {
              if (mountedRef.current && prefsRef.current.handsFree && phaseRef.current === "idle") {
                startListeningRef.current({ fromHandsFree: true });
              }
            }, 300);
          } else if (prefsRef.current.handsFree) {
            noSpeechCountRef.current = 0;
            updatePrefs({ handsFree: false });
            setNotice({ kind: "info", text: "Hands-free paused after silence. Tap the mic to resume." });
          } else {
            setNotice({ kind: "info", text: "Didn't catch that — tap the mic and speak again." });
          }
        }
      };

      rec.onend = () => {
        if (recRef.current === rec) recRef.current = null;
        stopMicMeter();
        userSpeakingRef.current = false;
        if (!mountedRef.current) return;
        const leftover = recTranscriptRef.current.trim();
        if (!recManualStopRef.current && !recSubmittedRef.current && leftover) {
          recSubmittedRef.current = true;
          noSpeechCountRef.current = 0;
          playEarcon("done", prefsRef.current.chimes && !prefsRef.current.muted);
          void submitPrompt(leftover, "voice");
          return;
        }
        setInterim("");
        if (phaseRef.current === "listening") {
          phaseRef.current = "idle";
          setPhase("idle");
        }
      };

      recRef.current = rec;
      try {
        phaseRef.current = "listening";
        setPhase("listening");
        rec.start();
      } catch {
        recRef.current = null;
        phaseRef.current = "idle";
        setPhase("idle");
        setNotice({ kind: "warn", text: "Couldn't start the microphone. Try again or type a command below." });
      }
    },
    [startMicMeter, stopMicMeter, stopSpeaking, submitPrompt, updatePrefs],
  );

  useEffect(() => { startListeningRef.current = startListening; }, [startListening]);

  const toggleMic = useCallback(() => {
    if (phaseRef.current === "listening") {
      updatePrefs({ handsFree: false });
      stopListening();
    } else {
      noSpeechCountRef.current = 0;
      startListening();
    }
  }, [startListening, stopListening, updatePrefs]);

  // ---------- Mount: hydrate prefs, position, voices, history ----------
  useEffect(() => {
    mountedRef.current = true;
    const hasTts = typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

    const loadVoices = () => {
      if (!hasTts || !mountedRef.current) return;
      const list = window.speechSynthesis.getVoices();
      if (!list.length) return;
      const sorted = [...list].sort((a, b) => rankVoice(b) - rankVoice(a));
      setVoices(sorted);
      voicesRef.current = sorted;
    };

    const initFrame = requestAnimationFrame(() => {
      if (!mountedRef.current) return;
      setMounted(true);
      setSttSupported(!!getRecognitionCtor());
      setTtsSupported(hasTts);

      try {
        const v1 = JSON.parse(localStorage.getItem("talon-voice-prefs-v1") ?? "null");
        const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") ?? (v1 ? { ...v1, ttsProvider: "auto", neuralVoiceId: "" } : null);
        if (saved && typeof saved === "object") {
          // Always start a fresh session with hands-free off so the mic never opens unprompted
          const merged: VoicePrefs = { ...DEFAULT_PREFS, ...saved, handsFree: false, ttsProvider: saved.ttsProvider ?? "auto", neuralVoiceId: saved.neuralVoiceId ?? "" };
          setPrefs(merged);
          prefsRef.current = merged;
        }
      } catch { /* ignore */ }

      fetch("/api/tts?capabilities=1", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((caps) => {
          if (!mountedRef.current || !caps) return;
          setNeuralCapabilities(caps);
          setPrefs((prev) => {
            if (!caps.neuralAvailable) return prev;
            const existingProvider = prev.ttsProvider as TtsProvider;
            if (existingProvider === "browser") return prev;
            const next: VoicePrefs = { ...prev, ttsProvider: existingProvider && existingProvider !== "auto" ? existingProvider : "auto", neuralVoiceId: prev.neuralVoiceId || caps.defaultVoiceId || "" };
            prefsRef.current = next;
            return next;
          });
        })
        .catch(() => { /* server can't do neural yet; browser fallback handles it */ });

      try {
        const savedPos = JSON.parse(localStorage.getItem(POS_KEY) ?? "null");
        if (savedPos && typeof savedPos.right === "number" && typeof savedPos.bottom === "number") {
          setPos(clampPos(savedPos.right, savedPos.bottom, 175, 52));
        } else if (window.innerWidth < 640) {
          setPos({ right: 12, bottom: 14 });
        }
      } catch { /* ignore */ }

      loadVoices();
      try {
        setAmbient3d(localStorage.getItem("talon-ambient-3d-bg") !== "0");
      } catch {
        /* ignore */
      }
    });

    if (hasTts) {
      window.speechSynthesis.addEventListener?.("voiceschanged", loadVoices);
    }

    fetch("/api/assistant")
      .then((r) => r.json())
      .then((d) => {
        if (!mountedRef.current) return;
        if (Array.isArray(d.messages)) setMessages(d.messages);
        if (d.provider === "openai" || d.provider === "gemini" || d.provider === "engine") setProvider(d.provider);
      })
      .catch(() => {});

    return () => {
      mountedRef.current = false;
      cancelAnimationFrame(initFrame);
      if (hasTts) window.speechSynthesis.removeEventListener?.("voiceschanged", loadVoices);
      if (abortReqRef.current) abortReqRef.current.abort();
      if (ttsAbortRef.current) ttsAbortRef.current.abort();
      if (relistenTimerRef.current) clearTimeout(relistenTimerRef.current);
      if (speakTimerRef.current) clearTimeout(speakTimerRef.current);
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      recManualStopRef.current = true;
      try { recRef.current?.abort(); } catch { /* ignore */ }
      stopMicMeter();
      releaseAudioUrl();
      setNeuralLoading(false);
      if (hasTts) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } }
    };
  }, [clampPos, releaseAudioUrl, stopMicMeter]);

  // Keep widget inside viewport when toggling open/closed, switching tabs, growing, or resizing
  useEffect(() => {
    if (!mounted) return;
    const adjust = () => {
      setPos((prev) => {
        const next = clampPos(prev.right, prev.bottom);
        return next.right === prev.right && next.bottom === prev.bottom ? prev : next;
      });
    };
    const id = requestAnimationFrame(adjust);
    window.addEventListener("resize", adjust);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("resize", adjust);
    };
  }, [mounted, open, tab, messages.length, clampPos]);

  // Auto-scroll transcript to newest message
  useEffect(() => {
    if (!open || tab !== "chat") return;
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages, open, tab, phase]);

  // Keyboard shortcut: Alt+V opens & toggles mic; Escape stops active voice or collapses panel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyV") {
        e.preventDefault();
        if (!openRef.current) setOpen(true);
        setTab("chat");
        toggleMic();
      } else if (e.key === "Escape") {
        if (phaseRef.current === "listening") {
          updatePrefs({ handsFree: false });
          stopListening();
        } else if (phaseRef.current === "speaking") {
          stopSpeaking();
        } else if (openRef.current) {
          setOpen(false);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stopListening, stopSpeaking, toggleMic, updatePrefs]);

  // ---------- Proactive squawk: triggered price alerts ----------
  useEffect(() => {
    if (!alertEvent || alertEvent.id === lastAlertIdRef.current) return;
    lastAlertIdRef.current = alertEvent.id;
    if (!prefsRef.current.alertCallouts) return;
    const speech = toSpokenText(alertEvent.text);
    const msg: VoiceMessageItem = {
      id: `callout-${alertEvent.id}`,
      role: "assistant",
      text: alertEvent.text,
      speech,
      source: "callout",
      symbol: alertEvent.symbol,
      timeframe,
      actionLabels: ["Price alert triggered"],
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev.slice(-39), msg]);
    if (phaseRef.current !== "listening") {
      playEarcon("alert", prefsRef.current.chimes && !prefsRef.current.muted);
      speak(speech, { msgId: msg.id, displayText: alertEvent.text });
    }
  }, [alertEvent, speak, timeframe]);

  // ---------- Proactive squawk: optional bias flip on same chart ----------
  useEffect(() => {
    if (!analysis) return;
    const key = `${analysis.symbol}:${analysis.timeframe}`;
    const prev = prevBiasRef.current;
    if (!prev || prev.key !== key) {
      prevBiasRef.current = { key, bias: analysis.bias, lastSquawk: 0 };
      return;
    }
    if (prev.bias === analysis.bias) return;
    const oldBias = prev.bias;
    const now = Date.now();
    const canSquawk = prefsRef.current.biasCallouts && now - prev.lastSquawk > 30_000 && phaseRef.current === "idle";
    prevBiasRef.current = { key, bias: analysis.bias, lastSquawk: canSquawk ? now : prev.lastSquawk };
    if (!canSquawk) return;

    const label = instrument(analysis.symbol).label;
    const gradeTxt = analysis.grade !== "—" ? `, grade ${analysis.grade}` : "";
    const text = `Bias flip on ${label} ${analysis.timeframe}: moved from ${oldBias.toLowerCase()} to ${analysis.bias.toLowerCase()}${gradeTxt}, ${analysis.confidence}% agreement at ${fmtPrice(analysis.price, analysis.symbol)}.`;
    const speech = toSpokenText(text);
    const msg: VoiceMessageItem = {
      id: `flip-${now}`,
      role: "assistant",
      text,
      speech,
      source: "callout",
      symbol: analysis.symbol,
      timeframe: analysis.timeframe,
      actionLabels: [`${oldBias} → ${analysis.bias}`],
      createdAt: new Date().toISOString(),
    };
    setMessages((m) => [...m.slice(-39), msg]);
    playEarcon("alert", prefsRef.current.chimes && !prefsRef.current.muted);
    speak(speech, { msgId: msg.id, displayText: text });
  }, [analysis?.symbol, analysis?.timeframe, analysis?.bias]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- Proactive high-signal coordinator telemetry (strictly throttled) ----------
  useEffect(() => {
    let dead = false;
    const poll = async () => {
      if (dead) return;
      try {
        const res = await fetch("/api/agents/status", { cache: "no-store" });
        if (!res.ok || dead) return;
        const data = (await res.json()) as {
          events?: { id: number; agentRole: string; eventType: string; message: string; createdAt: string }[];
        };
        const events = Array.isArray(data.events) ? data.events : [];
        if (!events.length) return;
        const newestId = events[0].id;
        // Baseline on first load so historical events are never re-spoken on refresh
        if (lastAgentEventIdRef.current === null) {
          lastAgentEventIdRef.current = newestId;
          return;
        }
        const fresh = events.filter((e) => e.id > lastAgentEventIdRef.current! && HIGH_SIGNAL_EVENTS.has(e.eventType));
        lastAgentEventIdRef.current = newestId;
        if (!fresh.length || !prefsRef.current.agentCallouts) return;
        const now = Date.now();
        // Throttle to at most one proactive squawk per 45 seconds and never interrupt listening/speaking
        if (now - lastAgentSquawkAtRef.current < 45_000 || phaseRef.current !== "idle") return;
        lastAgentSquawkAtRef.current = now;
        const top = fresh[0];
        const citation: CitationSource = top.agentRole === "risk_guard" ? "Risk Guard" : "Agent Ops";
        const tag = top.eventType.replace(/[._]/g, " ");
        const text = `Desk alert — ${top.message}`;
        const speech = toSpokenText(text);
        const msg: VoiceMessageItem = {
          id: `ops-${top.id}`,
          role: "assistant",
          text,
          speech,
          source: "callout",
          symbol: ctxPropsRef.current.symbol,
          timeframe: ctxPropsRef.current.timeframe,
          actionLabels: [tag],
          citations: [citation],
          createdAt: new Date().toISOString(),
        };
        setMessages((prev) => [...prev.slice(-39), msg]);
        playEarcon("alert", prefsRef.current.chimes && !prefsRef.current.muted);
        speak(speech, { msgId: msg.id, displayText: text });
      } catch {
        /* stay quiet if agent poll fails */
      }
    };
    const boot = setTimeout(poll, 6000);
    const iv = setInterval(() => { if (!document.hidden) void poll(); }, 25_000);
    return () => {
      dead = true;
      clearTimeout(boot);
      clearInterval(iv);
    };
  }, [speak]);

  // ---------- Reactive canvas waveform ----------
  useEffect(() => {
    if (!open || tab !== "chat") return;
    const cv = canvasRef.current;
    if (!cv) return;
    let raf = 0;
    let t = 0;
    const bars = 34;
    const levels = new Float32Array(bars).fill(0.1);

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = cv.getBoundingClientRect();
      const w = Math.max(200, Math.round(rect.width));
      const h = Math.max(56, Math.round(rect.height));
      if (cv.width !== w * dpr || cv.height !== h * dpr) {
        cv.width = w * dpr;
        cv.height = h * dpr;
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);

    const draw = () => {
      t += 0.055;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = cv.width / dpr;
      const h = cv.height / dpr;
      const ctx = cv.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);

        const cur = phaseRef.current;
        pulseRef.current *= 0.9;

        // Read live mic spectrum if active
        let micEnergy = 0;
        const analyser = analyserRef.current;
        const buf = freqBufRef.current;
        if (cur === "listening" && analyser && buf) {
          analyser.getByteFrequencyData(buf);
          let sum = 0;
          for (let i = 1; i < Math.min(18, buf.length); i++) sum += buf[i];
          micEnergy = clamp(sum / (17 * 135), 0, 1);
        }

        // Ambient radial glow behind the waveform
        const glow = ctx.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w * 0.44);
        if (cur === "listening") {
          const a = 0.16 + Math.max(micEnergy, pulseRef.current) * 0.22;
          glow.addColorStop(0, `rgba(0, 240, 255, ${a})`);
          glow.addColorStop(0.6, "rgba(46, 230, 168, 0.08)");
        } else if (cur === "speaking") {
          const a = 0.16 + pulseRef.current * 0.2;
          glow.addColorStop(0, `rgba(46, 230, 168, ${a})`);
          glow.addColorStop(0.6, "rgba(0, 240, 255, 0.08)");
        } else if (cur === "thinking") {
          glow.addColorStop(0, "rgba(245, 158, 11, 0.2)");
          glow.addColorStop(0.6, "rgba(0, 240, 255, 0.06)");
        } else {
          glow.addColorStop(0, `rgba(0, 240, 255, ${0.06 + Math.sin(t * 0.5) * 0.02})`);
        }
        glow.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, w, h);

        // Subtle center baseline
        ctx.strokeStyle = "rgba(0, 240, 255, 0.15)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(16, h / 2);
        ctx.lineTo(w - 16, h / 2);
        ctx.stroke();

        const span = w - 48;
        const step = span / bars;
        const barW = Math.max(2.5, Math.min(4.5, step * 0.52));
        const maxH = h - 14;

        for (let i = 0; i < bars; i++) {
          const norm = (i / (bars - 1)) * 2 - 1; // -1..1
          const env = Math.pow(Math.max(0, 1 - norm * norm), 1.35);
          let target = 0.08;

          if (cur === "listening") {
            if (analyser && buf && micEnergy > 0.03) {
              const bin = Math.min(buf.length - 1, Math.floor(Math.abs(norm) * 14) + 1);
              target = 0.1 + (buf[bin] / 255) * 0.92 * (0.45 + env * 0.65);
            } else {
              const boost = userSpeakingRef.current ? 0.55 : 0.18 + pulseRef.current * 0.45;
              const wave = Math.abs(Math.sin(t * 2.2 + i * 0.45)) * 0.65 + Math.abs(Math.cos(t * 1.4 - i * 0.28)) * 0.35;
              target = 0.09 + wave * boost * (0.35 + env * 0.75);
            }
          } else if (cur === "speaking") {
            const wave =
              Math.abs(Math.sin(t * 2.7 + i * 0.38)) * 0.55 +
              Math.abs(Math.sin(t * 1.6 - i * 0.62)) * 0.45;
            const amp = 0.42 + pulseRef.current * 0.48;
            target = 0.09 + wave * amp * (0.3 + env * 0.8);
          } else if (cur === "thinking") {
            const sweep = Math.exp(-Math.pow((norm - Math.sin(t * 1.35) * 0.82) * 3.6, 2));
            target = 0.08 + sweep * 0.62;
          } else {
            target = 0.07 + (Math.sin(t * 0.65 + i * 0.32) * 0.5 + 0.5) * 0.14 * (0.25 + env * 0.75);
          }

          levels[i] += (target - levels[i]) * (cur === "idle" ? 0.12 : 0.28);
          const bh = Math.max(3, levels[i] * maxH);
          const x = 24 + i * step + (step - barW) / 2;
          const y = (h - bh) / 2;

          const grad = ctx.createLinearGradient(0, y, 0, y + bh);
          if (cur === "listening") {
            grad.addColorStop(0, "#00f0ff");
            grad.addColorStop(1, "#2ee6a8");
          } else if (cur === "speaking") {
            grad.addColorStop(0, "#2ee6a8");
            grad.addColorStop(1, "#00f0ff");
          } else if (cur === "thinking") {
            grad.addColorStop(0, "#fbbf24");
            grad.addColorStop(1, "#00f0ff");
          } else {
            const alpha = (0.2 + env * 0.35).toFixed(2);
            grad.addColorStop(0, `rgba(0, 240, 255, ${alpha})`);
            grad.addColorStop(1, `rgba(46, 230, 168, ${(0.14 + env * 0.22).toFixed(2)})`);
          }
          ctx.fillStyle = grad;
          ctx.beginPath();
          if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, barW, bh, barW / 2);
          else ctx.rect(x, y, barW, bh);
          ctx.fill();
        }
      }
      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [open, tab]);

  // ---------- Dragging ----------
  const beginDrag = (e: React.PointerEvent, allowButtonTarget = false) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const target = e.target as HTMLElement;
    if (!allowButtonTarget && target.closest("button, input, select, textarea, a")) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startRight: pos.right,
      startBottom: pos.bottom,
      moved: false,
      width: rect.width,
      height: rect.height,
    };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const moveDrag = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 6) return;
    if (!d.moved) {
      d.moved = true;
      setDragging(true);
    }
    setPos(clampPos(d.startRight - dx, d.startBottom - dy, d.width, d.height));
  };

  const endDrag = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    try { (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId); } catch { /* ignore */ }
    if (d.moved) {
      suppressClickRef.current = true;
      setDragging(false);
      setPos((cur) => {
        try { localStorage.setItem(POS_KEY, JSON.stringify(cur)); } catch { /* ignore */ }
        return cur;
      });
      setTimeout(() => { suppressClickRef.current = false; }, 120);
    }
  };

  const resetPosition = () => {
    const next = typeof window !== "undefined" && window.innerWidth < 640 ? { right: 12, bottom: 14 } : DEFAULT_POS;
    setPos(next);
    try { localStorage.removeItem(POS_KEY); } catch { /* ignore */ }
  };

  const isCustomPos = Math.abs(pos.right - DEFAULT_POS.right) > 10 || Math.abs(pos.bottom - DEFAULT_POS.bottom) > 10;

  const quickChips = useMemo(() => {
    const comparePrompt = symbol === "R_75" ? "Compare V75 and BTC" : "Compare BTC and Volatility 75";
    return [
      { label: "Brief me", prompt: "Brief me", source: "brief" as const },
      { label: "Compare", prompt: comparePrompt, source: "typed" as const },
      { label: "Best setup", prompt: "What's the best setup right now?", source: "typed" as const },
      { label: "Scan Deriv", prompt: "Scan Deriv markets", source: "typed" as const },
      { label: "Size @ 0.5%", prompt: "Size this trade at 0.5% risk", source: "typed" as const },
      { label: "Risk Guard", prompt: "Check Risk Guard status", source: "typed" as const },
      { label: "Agent ops", prompt: "How are the agents doing?", source: "typed" as const },
      { label: "Gate audit", prompt: "Why did the latest proposal fail?", source: "typed" as const },
      { label: "Alert @ entry", prompt: "Alert me at entry", source: "typed" as const },
      { label: "HTF check", prompt: "Do higher timeframes agree?", source: "typed" as const },
      { label: "Order flow", prompt: "What does order flow say?", source: "typed" as const },
      { label: "Save plan", prompt: "Save this plan", source: "typed" as const },
    ];
  }, [symbol]);

  const englishVoices = useMemo(() => {
    const en = voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
    return en.length ? en : voices;
  }, [voices]);

  const lastAssistant = useMemo(
    () => [...messages].reverse().find((m) => m.role === "assistant") ?? null,
    [messages],
  );

  const inst = instrument(symbol);
  const biasDot =
    !analysis ? "bg-zinc-500"
    : analysis.bias === "LONG" ? "bg-emerald-400"
    : analysis.bias === "SHORT" ? "bg-red-400"
    : "bg-amber-300";

  const statusLabel =
    phase === "listening" ? (prefs.handsFree ? "Listening · hands-free" : "Listening — speak now")
    : phase === "thinking" ? "Reading live tape…"
    : phase === "speaking" ? "Speaking · tap mic to interrupt"
    : prefs.handsFree ? "Hands-free armed"
    : sttSupported ? "Ready · tap mic or Alt+V"
    : "Ready · type or tap Brief me";

  const providerLabel =
    provider === "openai" ? "OPENAI" : provider === "gemini" ? "GEMINI" : "LIVE ENGINE";

  return (
    <div
      ref={containerRef}
      data-testid="voice-assistant-root"
      style={{ right: pos.right, bottom: pos.bottom }}
      className={`fixed z-[45] flex flex-col items-end ${dragging ? "select-none" : ""}`}
    >
      {/* ---------- Collapsed live caption / squawk pill ---------- */}
      {!open && (collapsedBanner || phase === "speaking" || phase === "listening") && (
        <div className="voice-pop mb-2.5 flex max-w-[min(320px,calc(100vw-2rem))] items-start gap-2.5 rounded-xl border border-cyan-400/35 glass px-3 py-2 shadow-[0_14px_40px_rgba(0,0,0,.8),0_0_20px_rgba(0,240,255,0.1)] backdrop-blur-xl">
          <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${phase === "listening" ? "cyan-dot bg-cyan-400" : "bg-emerald-400"}`} />
          <button
            type="button"
            onClick={() => { setCollapsedBanner(null); setOpen(true); }}
            className="min-w-0 flex-1 text-left"
          >
            <span className="block font-mono text-[8.5px] font-bold uppercase tracking-[.1em] text-cyan-300">
              {phase === "listening" ? "Telemetry Listening…" : phase === "speaking" ? "TALON Audio Comms" : "TALON Voice"}
            </span>
            <span className="mt-0.5 line-clamp-2 block font-sans text-[11.5px] leading-snug text-zinc-200">
              {phase === "listening" ? (interim || "Say “Brief me” or a desk command…") : (caption || collapsedBanner)}
            </span>
          </button>
          <button
            type="button"
            aria-label="Dismiss voice caption"
            onClick={() => {
              setCollapsedBanner(null);
              if (phase === "speaking") stopSpeaking();
            }}
            className="mt-0.5 text-zinc-500 hover:text-white"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* ---------- Expanded Floating Panel ---------- */}
      {open ? (
        <section
          aria-label="TALON AI Voice Assistant"
          data-testid="voice-assistant-panel"
          className="voice-pop flex max-h-[min(630px,calc(100vh-5.25rem))] w-[min(392px,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl border border-cyan-500/25 glass shadow-[0_26px_80px_rgba(0,0,0,.85),0_0_0_1px_rgba(0,240,255,.15),0_0_36px_rgba(0,240,255,.08)] backdrop-blur-2xl"
        >
          {/* Header (drag handle) */}
          <header
            onPointerDown={(e) => beginDrag(e, false)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className={`flex shrink-0 touch-none items-center gap-2 border-b border-white/[.08] bg-gradient-to-r from-cyan-500/[.08] via-transparent to-transparent px-3 py-2 ${
              dragging ? "cursor-grabbing" : "cursor-grab"
            }`}
          >
            {tab === "settings" ? (
              <button
                type="button"
                aria-label="Back to voice assistant"
                onClick={() => setTab("chat")}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-white/10 text-zinc-300 hover:border-cyan-400/50 hover:text-cyan-200"
              >
                <ArrowLeft size={13} />
              </button>
            ) : (
              <span className="flex items-center text-zinc-500" title="Drag to move">
                <GripVertical size={13} />
              </span>
            )}

            <VoiceOrb phase={phase} size={30} className="shrink-0">
              <span className="relative z-10 grid place-items-center text-slate-950">
                <AudioLines size={12} />
              </span>
            </VoiceOrb>

            <div className="min-w-0 flex-1 leading-none">
              <div className="flex items-center gap-1.5">
                <span className="font-display text-[13px] font-bold tracking-[.04em] text-zinc-100">
                  {tab === "settings" ? "Voice & Telemetry" : "TALON VOICE"}
                </span>
                <span className="rounded border border-cyan-400/30 bg-cyan-500/10 px-1.5 py-0.2 font-mono text-[8px] font-bold tracking-[.08em] text-cyan-300">
                  {providerLabel}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-1.5 font-mono text-[9px] text-zinc-400 tabular-nums">
                <span className={`h-1.5 w-1.5 rounded-full ${biasDot}`} />
                <span className="truncate">
                  {inst.short} · {timeframe}
                  {analysis ? ` · ${analysis.bias}${analysis.grade !== "—" ? ` ${analysis.grade}` : ""}` : ""}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label={prefs.muted ? "Unmute voice" : "Mute voice"}
                title={prefs.muted ? "Unmute voice" : "Mute voice"}
                onClick={() => {
                  const next = !prefs.muted;
                  updatePrefs({ muted: next });
                  if (next) stopSpeaking();
                }}
                className={`grid h-7 w-7 place-items-center rounded-md border transition ${
                  prefs.muted
                    ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                    : "border-white/10 text-zinc-400 hover:border-white/25 hover:text-white"
                }`}
              >
                {prefs.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>
              <button
                type="button"
                aria-label="Voice settings and commands"
                title="Voice settings & commands"
                onClick={() => setTab((t) => (t === "settings" ? "chat" : "settings"))}
                className={`grid h-7 w-7 place-items-center rounded-md border transition ${
                  tab === "settings"
                    ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200 shadow-[0_0_8px_rgba(0,240,255,0.2)]"
                    : "border-white/10 text-zinc-400 hover:border-white/25 hover:text-white"
                }`}
              >
                <SlidersHorizontal size={13} />
              </button>
              <button
                type="button"
                aria-label="Minimize voice assistant"
                title="Minimize (Esc)"
                onClick={() => setOpen(false)}
                className="grid h-7 w-7 place-items-center rounded-md border border-white/10 text-zinc-400 transition hover:border-white/25 hover:text-white"
              >
                <ChevronDown size={14} />
              </button>
            </div>
          </header>

          {tab === "settings" ? (
            /* ---------- Settings & Commands Drawer ---------- */
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3.5">
              <div>
                <p className="mb-1.5 font-mono text-[9.5px] font-bold uppercase tracking-[.1em] text-zinc-500">Reply style</p>
                <div className="grid grid-cols-2 gap-1 rounded-xl glass-soft p-1">
                  {(["concise", "detailed"] as VoiceStyle[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => updatePrefs({ style: s })}
                      className={`rounded-lg py-1.5 font-mono text-[10.5px] font-bold uppercase tracking-wider transition ${
                        prefs.style === s ? "bg-lime-300 text-black" : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      {s === "concise" ? "Concise · scalper" : "Detailed · analyst"}
                    </button>
                  ))}
                </div>
              </div>

              {/* TTS provider */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-mono text-[9.5px] font-bold uppercase tracking-[.1em] text-zinc-500">Speech engine</span>
                  <span className="rounded-full border border-white/10 glass-soft px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-wider text-zinc-400">
                    {neuralCapabilities?.neuralAvailable ? "Neural available" : "Browser only"}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-xl glass-soft p-1 sm:grid-cols-4">
                  {([
                    { id: "auto", label: "Auto", hint: "best available" },
                    { id: "elevenlabs", label: "ElevenLabs", hint: "neural flash" },
                    { id: "openai", label: "OpenAI", labelShort: "OpenAI", hint: "natural TTS" },
                    { id: "browser", label: "Browser", hint: "fallback" },
                  ] as const).filter((p) => {
                    if (p.id === "elevenlabs" && !neuralCapabilities?.providers.some((pp) => pp.provider === "elevenlabs")) return false;
                    if (p.id === "openai" && !neuralCapabilities?.providers.some((pp) => pp.provider === "openai")) return false;
                    return true;
                  }).map((p) => {
                    const isActive = prefs.ttsProvider === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          updatePrefs({ ttsProvider: p.id as TtsProvider });
                          if (p.id !== "browser" && p.id !== "auto" && !prefs.neuralVoiceId) {
                            const defaultId = neuralCapabilities?.providers.find((pp) => pp.provider === p.id)?.defaultVoiceId;
                            if (defaultId) updatePrefs({ neuralVoiceId: defaultId });
                          }
                        }}
                        className={`rounded-lg px-2 py-1.5 text-left transition ${
                          isActive ? "bg-lime-300 text-black" : "glass-soft text-zinc-300 hover:bg-white/[.075]"
                        }`}
                      >
                        <span className="block text-[11px] font-bold leading-tight">{p.label}</span>
                        <span className="block text-[8.5px] font-mono opacity-75">{p.hint}</span>
                      </button>
                    );
                  })}
                </div>
                {neuralError && <p className="mt-1.5 flex items-center gap-1.5 rounded-md border border-amber-300/25 bg-amber-300/[.06] px-2 py-1 text-[10px] leading-snug text-amber-200"><span className="h-1.5 w-1.5 rounded-full bg-amber-300" />{neuralError}</p>}
              </div>

              {prefs.ttsProvider !== "browser" && neuralCapabilities && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label htmlFor="talon-neural-voice" className="font-mono text-[9.5px] font-bold uppercase tracking-[.1em] text-zinc-500">Neural voice</label>
                    <span className="font-mono text-[9px] text-zinc-600">mp3 · flash model</span>
                  </div>
                  <select
                    id="talon-neural-voice"
                    value={prefs.neuralVoiceId}
                    onChange={(e) => updatePrefs({ neuralVoiceId: e.target.value })}
                    className="w-full rounded-xl border border-white/10 glass-soft px-3 py-2 text-xs text-zinc-100 outline-none focus:border-lime-300/60"
                  >
                    {(prefs.ttsProvider as TtsProvider) === "auto" ? (
                      <optgroup label="Auto: picks default for each neural engine">
                        {neuralCapabilities.providers.filter((pp) => pp.provider !== "browser").map((pp) => pp.voices.map((v) => <option key={`${pp.provider}-${v.id}`} value={v.id}>{v.label} · {pp.provider}</option>))}
                      </optgroup>
                    ) : (
                      (() => {
                        const prov = neuralCapabilities.providers.find((pp) => pp.provider === prefs.ttsProvider);
                        return prov ? prov.voices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>) : null;
                      })()
                    )}
                  </select>
                </div>
              )}

              {prefs.ttsProvider === "browser" && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label htmlFor="talon-voice-select" className="font-mono text-[9.5px] font-bold uppercase tracking-[.1em] text-zinc-500">
                      Browser voice ({ttsSupported ? `${englishVoices.length} available` : "unsupported"})
                    </label>
                  </div>
                  <select
                    id="talon-voice-select"
                    value={prefs.voiceURI}
                    disabled={!ttsSupported || !englishVoices.length}
                    onChange={(e) => updatePrefs({ voiceURI: e.target.value })}
                    className="w-full rounded-xl border border-white/10 glass-soft px-3 py-2 text-xs text-zinc-100 outline-none focus:border-lime-300/60 disabled:opacity-50"
                  >
                    <option value="">Auto (best available English voice)</option>
                    {englishVoices.map((v) => (
                      <option key={v.voiceURI} value={v.voiceURI}>
                        {v.name} ({v.lang})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1.5 flex justify-between font-mono text-[9.5px] font-bold uppercase tracking-[.08em] text-zinc-500">
                    <span>Speed</span>
                    <span className="text-lime-200">{prefs.rate.toFixed(2)}×</span>
                  </label>
                  <input
                    type="range"
                    min={0.8}
                    max={prefs.ttsProvider !== "browser" ? 1.15 : 1.4}
                    step={0.05}
                    value={prefs.rate}
                    onChange={(e) => updatePrefs({ rate: Number(e.target.value) })}
                    className="w-full"
                  />
                  <p className="mt-0.5 text-[9px] text-zinc-600">
                    {prefs.ttsProvider !== "browser" ? "Neural engines clip extreme speeds." : "Browser rate slider"}
                  </p>
                </div>
                <div>
                  <label className="mb-1.5 flex justify-between font-mono text-[9.5px] font-bold uppercase tracking-[.08em] text-zinc-500">
                    <span>{prefs.ttsProvider !== "browser" ? "Pitch" : "Pitch"}</span>
                    <span className="text-lime-200">{prefs.pitch.toFixed(2)}</span>
                  </label>
                  <input
                    type="range"
                    min={0.85}
                    max={1.15}
                    step={0.05}
                    value={prefs.pitch}
                    onChange={(e) => updatePrefs({ pitch: Number(e.target.value) })}
                    disabled={prefs.ttsProvider !== "browser"}
                    className="w-full disabled:opacity-40"
                  />
                  <p className="mt-0.5 text-[9px] text-zinc-600">
                    {prefs.ttsProvider !== "browser" ? "Neural voices use their natural pitch." : "Browser pitch slider"}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={neuralLoading && !ttsFallbackActive}
                  onClick={() => {
                    if (prefs.muted) updatePrefs({ muted: false });
                    speak(
                      toSpokenText(`TALON voice ready. Watching ${inst.label} on the ${timeframe}. Levels are clear. I have your plan and stops ready.`),
                      { force: true },
                    );
                  }}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-lime-300/40 bg-lime-300/10 py-2 text-[11px] font-bold text-lime-200 transition hover:bg-lime-300/20 disabled:opacity-50"
                >
                  <Volume2 size={12} /> {neuralLoading && !ttsFallbackActive ? "Synthesising…" : "Preview selected engine"}
                </button>
              </div>

              <div className="space-y-2">
                <ToggleRow
                  label="Auto-speak replies"
                  hint={
                    neuralCapabilities?.neuralAvailable
                      ? "Speak answers using neural TTS, falling back to browser speech if unavailable."
                      : "Read answers aloud using browser speech."
                  }
                  checked={prefs.autoSpeak}
                  onChange={(v) => updatePrefs({ autoSpeak: v })}
                />
                <ToggleRow
                  label="Hands-free loop"
                  hint="Re-open the mic right after TALON finishes speaking."
                  checked={prefs.handsFree}
                  onChange={(v) => {
                    updatePrefs({ handsFree: v });
                    if (!v && phaseRef.current === "listening") stopListening();
                  }}
                />
                <ToggleRow
                  label="Price alert callouts"
                  hint="Announce triggered desk alerts aloud like a squawk box."
                  checked={prefs.alertCallouts}
                  onChange={(v) => updatePrefs({ alertCallouts: v })}
                />
                <ToggleRow
                  label="High-signal Ops squawk"
                  hint="Throttled callouts for approved strategies, Risk Guard vetoes, dead-letter jobs, and volatility spikes."
                  checked={prefs.agentCallouts}
                  onChange={(v) => updatePrefs({ agentCallouts: v })}
                />
                <ToggleRow
                  label="Bias-flip squawk"
                  hint="Speak up when the active chart flips LONG, SHORT, or NO TRADE."
                  checked={prefs.biasCallouts}
                  onChange={(v) => updatePrefs({ biasCallouts: v })}
                />
                <ToggleRow
                  label="Subtle audio chimes"
                  hint="Soft tone when the mic opens, finishes, or an alert fires."
                  checked={prefs.chimes}
                  onChange={(v) => updatePrefs({ chimes: v })}
                />
                <ToggleRow
                  label="Ambient 3D BG"
                  hint="Recessed wireframe engine behind the panels. Auto-disabled on reduced-motion and touch screens."
                  checked={ambient3d}
                  onChange={(v) => {
                    setAmbient3d(v);
                    try {
                      localStorage.setItem("talon-ambient-3d-bg", v ? "1" : "0");
                    } catch {
                      /* ignore */
                    }
                    window.dispatchEvent(new CustomEvent("talon:ambient3d", { detail: { enabled: v } }));
                  }}
                />
              </div>

              <div className="rounded-xl border border-white/[.08] glass-soft p-3">
                <p className="mb-2 flex items-center justify-between font-mono text-[9.5px] font-bold uppercase tracking-[.1em] text-zinc-400">
                  <span>Voice commands</span>
                  <span className="text-zinc-600">Tap to run</span>
                </p>
                <div className="space-y-2.5">
                  {VOICE_COMMANDS_GUIDE.map((g) => (
                    <div key={g.group}>
                      <p className="mb-1 font-mono text-[8.5px] font-bold uppercase tracking-[.08em] text-lime-300/80">{g.group}</p>
                      <div className="flex flex-wrap gap-1">
                        {g.items.map((item) => {
                          const runnable = item.replace(/[“”]/g, "").split(" / ")[0];
                          return (
                            <button
                              key={item}
                              type="button"
                              onClick={() => void submitPrompt(runnable, "typed")}
                              className="rounded-md border border-white/[.08] glass-soft px-2 py-0.5 text-[10.5px] text-zinc-300 transition hover:border-lime-300/50 hover:text-lime-200"
                            >
                              {item}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={!isCustomPos}
                  onClick={resetPosition}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/10 py-2 text-xs font-semibold text-zinc-300 hover:border-white/25 disabled:opacity-40"
                >
                  <RotateCcw size={12} /> Reset position
                </button>
                <button
                  type="button"
                  disabled={clearing || !messages.length}
                  onClick={() => void clearHistory()}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-red-400/25 py-2 text-xs font-semibold text-red-300 hover:bg-red-400/10 disabled:opacity-40"
                >
                  <Trash2 size={12} /> Clear log
                </button>
              </div>
              <p className="text-[10.5px] leading-relaxed text-zinc-600">
                Shortcut: <kbd className="rounded border border-white/10 glass-soft px-1 font-mono text-[9.5px] text-zinc-400">Alt+V</kbd> to talk,{" "}
                <kbd className="rounded border border-white/10 glass-soft px-1 font-mono text-[9.5px] text-zinc-400">Esc</kbd> to stop or minimize.
                {provider === "engine"
                  ? " Answers run on TALON's live deterministic engine (set OPENAI_API_KEY or GEMINI_API_KEY to enable LLM phrasing)."
                  : ` Grounded in TALON's live numbers with ${providerLabel} phrasing.`}
              </p>
            </div>
          ) : (
            /* ---------- Main Voice Stage + Transcript ---------- */
            <>
              <div className="shrink-0 border-b border-white/[.07] glass-soft px-3.5 pb-3 pt-2.5">
                <div className="relative h-[68px] w-full overflow-hidden rounded-xl border border-white/[.06] glass">
                  <canvas ref={canvasRef} className="block h-full w-full" />
                  <span className="pointer-events-none absolute left-2.5 top-1.5 flex items-center gap-1.5 font-mono text-[8.5px] font-bold uppercase tracking-[.08em] text-zinc-400">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        phase === "listening" ? "live-dot bg-lime-300"
                        : phase === "speaking" ? "live-dot bg-emerald-400"
                        : phase === "thinking" ? "animate-pulse bg-amber-300"
                        : "bg-zinc-600"
                      }`}
                    />
                    {statusLabel}
                  </span>
                  {analysis && (
                    <span className="pointer-events-none absolute right-2.5 top-1.5 font-mono text-[8.5px] tabular-nums text-zinc-500">
                      {fmtPrice(analysis.price, symbol)}
                    </span>
                  )}
                </div>

                {(interim || (phase === "speaking" && caption)) && (
                  <p className="mt-2 line-clamp-2 min-h-[18px] text-center text-[12px] italic leading-snug text-zinc-300">
                    {phase === "listening" ? `“${interim}”` : caption}
                  </p>
                )}

                {/* Primary voice controls */}
                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={phase === "thinking"}
                    onClick={() => void submitPrompt("Brief me", "brief")}
                    className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/[.06] px-2.5 font-mono text-[11px] font-bold text-cyan-200 transition hover:border-cyan-400 hover:bg-cyan-500/15 disabled:opacity-50"
                  >
                    <Sparkles size={12} className="text-cyan-300" />
                    Brief Me
                  </button>

                  <div className="relative flex shrink-0 items-center justify-center">
                    {phase === "listening" && (
                      <>
                        <span className="voice-ring pointer-events-none absolute h-12 w-12 rounded-full border border-cyan-400/80" />
                        <span className="voice-ring-delay pointer-events-none absolute h-12 w-12 rounded-full border border-emerald-400/60" />
                      </>
                    )}
                    <button
                      type="button"
                      data-testid="voice-mic-btn"
                      aria-label={phase === "listening" ? "Stop listening" : "Start voice input"}
                      onClick={toggleMic}
                      className={`relative z-10 grid h-11 w-11 place-items-center rounded-full font-bold transition active:scale-95 ${
                        phase === "listening"
                          ? "bg-rose-500 text-black shadow-[0_0_24px_rgba(255,80,101,.6)] hover:bg-rose-400"
                          : phase === "thinking"
                          ? "bg-amber-400 text-black shadow-[0_0_20px_rgba(245,158,11,.4)]"
                          : !sttSupported
                          ? "border border-white/15 glass-soft text-zinc-400 hover:text-white"
                          : "bg-gradient-to-r from-cyan-400 to-teal-300 text-slate-950 shadow-[0_0_20px_rgba(0,240,255,.35)] hover:brightness-110"
                      }`}
                    >
                      {phase === "listening" ? (
                        <Square size={14} fill="currentColor" />
                      ) : phase === "thinking" ? (
                        <Loader2 size={17} className="animate-spin" />
                      ) : !sttSupported ? (
                        <MicOff size={16} />
                      ) : (
                        <Mic size={17} />
                      )}
                    </button>
                  </div>

                  {phase === "speaking" ? (
                    <button
                      type="button"
                      onClick={stopSpeaking}
                      className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 font-mono text-[11px] font-bold text-rose-300 transition hover:bg-rose-500/20"
                    >
                      <Square size={11} fill="currentColor" />
                      Stop
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!sttSupported}
                      title="Keep listening after each reply"
                      onClick={() => {
                        const next = !prefs.handsFree;
                        updatePrefs({ handsFree: next });
                        if (next && phaseRef.current === "idle") {
                          noSpeechCountRef.current = 0;
                          startListening();
                        } else if (!next && phaseRef.current === "listening") {
                          stopListening();
                        }
                      }}
                      className={`flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 font-mono text-[11px] font-semibold transition disabled:opacity-40 ${
                        prefs.handsFree
                          ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200 shadow-[0_0_8px_rgba(0,240,255,0.2)]"
                          : "border-white/10 glass-soft text-zinc-400 hover:border-white/25 hover:text-white"
                      }`}
                    >
                      <Radio size={12} className={prefs.handsFree ? "text-cyan-300" : "text-zinc-500"} />
                      Hands-free
                    </button>
                  )}
                </div>

                {notice && (
                  <div
                    className={`mt-2 flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug ${
                      notice.kind === "warn"
                        ? "border-amber-400/30 bg-amber-400/[.07] text-amber-200"
                        : "border-cyan-500/30 bg-cyan-500/[.06] text-cyan-200"
                    }`}
                  >
                    <TriangleAlert size={12} className={`mt-0.5 shrink-0 ${notice.kind === "warn" ? "text-amber-400" : "text-cyan-400"}`} />
                    <span className="flex-1">{notice.text}</span>
                    <button type="button" aria-label="Dismiss notice" onClick={() => setNotice(null)} className="text-zinc-500 hover:text-white">
                      <X size={11} />
                    </button>
                  </div>
                )}

                {phase === "speaking" && (
                  <div className="mt-2 flex items-center justify-center gap-2 font-mono text-[8.5px] uppercase tracking-[.1em] text-zinc-500">
                    <span className={`h-1.5 w-1.5 rounded-full ${neuralLoading ? "bg-amber-300" : ttsFallbackActive ? "bg-cyan-300" : neuralCapabilities?.neuralAvailable && (prefs.ttsProvider === "auto" || prefs.ttsProvider !== "browser") ? "bg-emerald-400" : "bg-zinc-400"} live-dot`} />
                    {neuralLoading ? "FETCHING NEURAL AUDIO" : ttsFallbackActive ? "NEURAL FAILED · BROWSER TTS" : neuralCapabilities?.neuralAvailable && (prefs.ttsProvider === "auto" || prefs.ttsProvider !== "browser") ? `NEURAL TTS · ${prefs.ttsProvider === "auto" ? (neuralCapabilities.defaultProvider).toUpperCase() : prefs.ttsProvider.toUpperCase()}` : "BROWSER SPEECH SYNTHESIS"}
                  </div>
                )}
              </div>

              {/* Quick prompt chips */}
              <div className="no-scrollbar flex shrink-0 gap-1.5 overflow-x-auto border-b border-white/[.06] px-3 py-1.5">
                {quickChips.map((c) => (
                  <button
                    key={c.label}
                    type="button"
                    onClick={() => void submitPrompt(c.prompt, c.source)}
                    className="shrink-0 rounded-md border border-white/[.08] glass-soft px-2.5 py-0.5 font-mono text-[10px] text-zinc-300 transition hover:border-cyan-400/50 hover:bg-cyan-500/10 hover:text-cyan-200"
                  >
                    {c.label}
                  </button>
                ))}
              </div>

              {/* Transcript */}
              <div ref={listRef} className="cv-list min-h-[120px] flex-1 space-y-2.5 overflow-y-auto px-3 py-3">
                {!messages.length ? (
                  <div className="flex h-full flex-col items-center justify-center px-3 py-5 text-center">
                    <p className="font-display text-sm font-semibold text-zinc-100">Hands-free scalping co-pilot</p>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
                      Ask about {inst.label} {timeframe}, switch to Volatility 75 or EUR/USD, scan Deriv markets, arm alerts, or save a plan — by voice or text.
                    </p>
                    <div className="mt-3 flex flex-wrap justify-center gap-1.5">
                      {["“Brief me”", "“Switch to Volatility 75”", "“Scan Deriv markets”", "“Open EUR/USD 5m”"].map((ex) => (
                        <button
                          key={ex}
                          type="button"
                          onClick={() => void submitPrompt(ex.replace(/[“”]/g, ""), "typed")}
                          className="rounded-lg border border-white/[.08] glass-soft px-2.5 py-1 font-mono text-[10px] text-zinc-400 hover:border-lime-300/45 hover:text-lime-200"
                        >
                          {ex}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  messages.map((m) =>
                    m.role === "user" ? (
                      <div key={m.id} className="flex justify-end">
                        <div className="max-w-[84%] rounded-2xl rounded-br-md bg-white px-3 py-2 text-[12.5px] font-medium leading-snug text-black">
                          <p>{m.text}</p>
                        </div>
                      </div>
                    ) : (
                      <div key={m.id} className="flex items-start gap-2">
                        <span
                          className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded border text-[10px] font-bold ${
                            m.source === "callout"
                              ? "border-amber-400/40 bg-amber-400/15 text-amber-300"
                              : "border-cyan-400/40 bg-cyan-500/15 text-cyan-300 font-display"
                          }`}
                        >
                          {m.source === "callout" ? <BellRing size={11} /> : "T"}
                        </span>
                        <div className="min-w-0 max-w-[86%] rounded-lg rounded-tl-none border border-white/[.08] glass px-3 py-2">
                          {((m.citations && m.citations.length > 0) || m.actionLabels.length > 0) && (
                            <div className="mb-1.5 flex flex-wrap gap-1">
                              {(m.citations ?? []).map((cite) => (
                                <span
                                  key={cite}
                                  className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[8px] font-bold uppercase tracking-[.08em] ${CITATION_BADGE_STYLE[cite] ?? "border-white/15 glass-soft text-zinc-300"}`}
                                >
                                  {cite}
                                </span>
                              ))}
                              {m.actionLabels.map((lbl, idx) => (
                                <span
                                  key={idx}
                                  className="inline-flex items-center gap-1 rounded border border-cyan-400/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[8.5px] font-bold text-cyan-200"
                                >
                                  <Check size={9} /> {lbl}
                                </span>
                              ))}
                            </div>
                          )}
                          <p className="verdict-text text-[12px] text-zinc-200">{m.text}</p>
                          <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[8px] uppercase tracking-wider text-zinc-500">
                            <span>
                              {instrument(m.symbol).short} {m.timeframe}
                              {m.source === "callout" ? " · SQUAWK" : m.source === "brief" ? " · BRIEF" : ""}
                            </span>
                            {ttsSupported && (
                              <button
                                type="button"
                                aria-label={speakingMsgId === m.id ? "Stop reading message" : "Read message aloud"}
                                onClick={() => {
                                  if (speakingMsgId === m.id) {
                                    stopSpeaking();
                                  } else {
                                    if (prefs.muted) updatePrefs({ muted: false });
                                    speak(m.speech || toSpokenText(m.text), { msgId: m.id, force: true, displayText: m.text });
                                  }
                                }}
                                className={`flex items-center gap-1 rounded px-1 py-0.5 transition ${
                                  speakingMsgId === m.id ? "text-cyan-300" : "text-zinc-500 hover:text-cyan-300"
                                }`}
                              >
                                {speakingMsgId === m.id ? <Square size={9} fill="currentColor" /> : <Volume2 size={10} />}
                                {speakingMsgId === m.id ? "Stop" : "Listen"}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ),
                  )
                )}
                {phase === "thinking" && (
                  <div className="flex items-center gap-2 pl-8">
                    <span className="thinking font-mono text-[10.5px] text-cyan-400">
                      processing telemetry stream<span>.</span><span>.</span><span>.</span>
                    </span>
                  </div>
                )}
              </div>

              {/* Guarded confirmation bar for high-impact write actions */}
              {pendingConfirm && (
                <div className="shrink-0 border-t border-amber-400/30 glass px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[9.5px] font-bold uppercase tracking-[.1em] text-amber-200">
                      {pendingConfirm.title}
                    </span>
                    <span className="rounded border border-cyan-400/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[8px] font-bold tracking-[.08em] text-cyan-200">
                      PAPER ONLY
                    </span>
                  </div>
                  <p className="mt-0.5 font-mono text-[9.5px] text-zinc-400">{pendingConfirm.summary}</p>
                  <div className="mt-2 grid grid-cols-3 gap-1">
                    {pendingConfirm.params.map((item) => (
                      <div key={item.label} className="rounded border border-white/[.06] glass-soft px-1.5 py-1 font-mono">
                        <span className="block text-[7.5px] uppercase tracking-[.08em] text-zinc-500">{item.label}</span>
                        <span className="block truncate text-[10px] font-bold tabular-nums text-zinc-100">{item.value}</span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 flex gap-1.5">
                    <button
                      type="button"
                      disabled={confirmBusy}
                      onClick={() => void submitPrompt("confirm", "typed")}
                      className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-gradient-to-r from-emerald-400 to-teal-300 py-1.5 font-mono text-[10.5px] font-bold text-slate-950 transition hover:brightness-110 disabled:opacity-50"
                    >
                      {confirmBusy ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                      Confirm Paper Action
                    </button>
                    <button
                      type="button"
                      disabled={confirmBusy}
                      onClick={() => {
                        setPendingConfirm(null);
                        setNotice({ kind: "info", text: "Drafted action discarded." });
                      }}
                      className="rounded-lg border border-white/15 px-3 py-1.5 font-mono text-[10.5px] font-semibold text-zinc-300 hover:border-rose-400/40 hover:text-rose-200"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {/* Text fallback input */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!draft.trim()) return;
                  stopSpeaking();
                  const q = draft;
                  setDraft("");
                  void submitPrompt(q, "typed");
                }}
                className="flex shrink-0 items-center gap-1.5 border-t border-white/[.08] glass p-2"
              >
                <input
                  ref={inputRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Speak or type a command…"
                  aria-label="Message TALON voice assistant"
                  className="min-w-0 flex-1 rounded-lg border border-white/10 glass px-3 py-1.5 font-mono text-xs text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-cyan-400/60"
                />
                {!draft.trim() && lastAssistant && phase === "idle" && ttsSupported ? (
                  <button
                    type="button"
                    title="Replay last reply"
                    aria-label="Replay last reply"
                    onClick={() => {
                      if (prefs.muted) updatePrefs({ muted: false });
                      speak(lastAssistant.speech || toSpokenText(lastAssistant.text), {
                        msgId: lastAssistant.id,
                        force: true,
                        displayText: lastAssistant.text,
                      });
                    }}
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/10 text-zinc-400 transition hover:border-cyan-400/50 hover:text-cyan-300"
                  >
                    <Volume2 size={13} />
                  </button>
                ) : null}
                <button
                  type="submit"
                  disabled={!draft.trim() || phase === "thinking"}
                  aria-label="Send command"
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-gradient-to-r from-cyan-400 to-teal-400 text-slate-950 font-bold transition hover:brightness-110 disabled:opacity-40"
                >
                  <Send size={13} />
                </button>
              </form>
            </>
          )}
        </section>
      ) : (
        /* ---------- Collapsed Floating Orb / Pill ---------- */
        <div
          className={`relative flex items-center rounded-full border glass p-1 backdrop-blur-xl transition ${
            phase === "listening"
              ? "border-cyan-400 shadow-[0_12px_36px_rgba(0,0,0,.8),0_0_24px_rgba(0,240,255,.45)]"
              : phase === "speaking"
              ? "border-emerald-400/80 shadow-[0_12px_36px_rgba(0,0,0,.8),0_0_24px_rgba(46,230,168,.35)]"
              : "voice-breathe border-cyan-500/30 hover:border-cyan-400/70"
          }`}
        >
          <button
            type="button"
            data-testid="voice-assistant-launcher"
            aria-label="Open TALON AI voice assistant"
            onPointerDown={(e) => beginDrag(e, true)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onClick={() => {
              if (suppressClickRef.current) return;
              setCollapsedBanner(null);
              setOpen(true);
            }}
            className={`flex touch-none items-center gap-2.5 rounded-full py-1.5 pl-1.5 pr-1.5 sm:pr-3 ${
              dragging ? "cursor-grabbing" : "cursor-pointer"
            }`}
          >
            <VoiceOrb phase={phase} size={38} className="shrink-0">
              <span className="relative z-10 grid place-items-center text-slate-950">
                {phase === "listening" || phase === "speaking" ? (
                  <span className="flex h-3.5 items-center gap-[2px]">
                    {[0, 0.16, 0.32, 0.12].map((d, i) => (
                      <span
                        key={i}
                        className="voice-eq h-full w-[2px] rounded-full bg-black"
                        style={{ animationDelay: `${d}s` }}
                      />
                    ))}
                  </span>
                ) : phase === "thinking" ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <AudioLines size={14} />
                )}
              </span>
            </VoiceOrb>
            <span className="hidden text-left leading-none sm:block">
              <span className="block font-display text-[12px] font-bold tracking-[.04em] text-zinc-100">
                {phase === "listening"
                  ? "Listening…"
                  : phase === "speaking"
                  ? "Speaking…"
                  : phase === "thinking"
                  ? "Analyzing…"
                  : "AI Voice"}
              </span>
              <span className="mt-0.5 block font-mono text-[8px] uppercase tracking-[.1em] text-zinc-400">
                {phase === "idle" ? "Alt+V · co-pilot" : `${inst.short} · ${timeframe}`}
              </span>
            </span>
          </button>

          <span className="h-4 w-px bg-white/10" />

          <button
            type="button"
            aria-label={
              phase === "listening" ? "Stop listening"
              : phase === "speaking" ? "Stop speaking"
              : "Quick talk to TALON"
            }
            title={
              phase === "listening" ? "Stop listening"
              : phase === "speaking" ? "Stop speaking"
              : "Tap to talk (Alt+V)"
            }
            onClick={() => {
              if (phase === "speaking") {
                stopSpeaking();
              } else if (phase === "listening") {
                updatePrefs({ handsFree: false });
                stopListening();
              } else {
                setCollapsedBanner(null);
                setOpen(true);
                setTab("chat");
                noSpeechCountRef.current = 0;
                startListening();
              }
            }}
            className={`ml-0.5 grid h-8 w-8 place-items-center rounded-full transition ${
              phase === "listening" || phase === "speaking"
                ? "bg-rose-500/20 text-rose-300 hover:bg-rose-500/30"
                : "text-cyan-300 hover:bg-cyan-500/15"
            }`}
          >
            {phase === "listening" || phase === "speaking" ? (
              <Square size={11} fill="currentColor" />
            ) : sttSupported ? (
              <Mic size={15} />
            ) : (
              <MicOff size={14} className="text-zinc-500" />
            )}
          </button>
        </div>
      )}
    </div>
  );
}
