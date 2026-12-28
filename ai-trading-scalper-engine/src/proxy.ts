import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

/**
 * TALON access gate + rate limiter.
 *
 * - TALON_ACCESS_TOKEN set  -> whole app (pages + /api) sits behind HTTP Basic auth.
 *   Username: anything. Password: the token. Browsers prompt once and then attach the
 *   credentials to every same-origin fetch automatically.
 * - The agent worker authenticates with x-talon-worker-token on /api/agents/tick only
 *   (the route re-checks it). /api/health stays open for platform probes.
 * - Credit-spending routes (assistant, tts, research) get tight per-IP limits.
 *
 * In-memory counters: correct for a single server instance. Use a shared store
 * (Redis/Upstash) if you scale horizontally.
 */

const LIMITS: { prefix: string; max: number }[] = [
  { prefix: "/api/assistant", max: 20 },
  { prefix: "/api/tts", max: 20 },
  { prefix: "/api/agents", max: 60 },
  { prefix: "/api/trades", max: 120 },
  { prefix: "/api/alerts", max: 120 },
  { prefix: "/api/market", max: 600 },
  { prefix: "/api/calibration", max: 30 },
  { prefix: "/api/notify", max: 6 },
  { prefix: "/api/feeds", max: 60 },
  { prefix: "/api/behavior", max: 60 },
];
const WINDOW_MS = 60_000;
const hits = new Map<string, { n: number; reset: number }>();
let lastSweep = 0;

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "local";
}

function authorised(req: NextRequest, token: string): boolean {
  const h = req.headers.get("authorization") ?? "";
  if (h.startsWith("Basic ")) {
    try {
      const decoded = atob(h.slice(6));
      const pass = decoded.slice(decoded.indexOf(":") + 1);
      if (safeEqual(pass, token)) return true;
    } catch {
      /* fall through */
    }
  }
  if (h.startsWith("Bearer ") && safeEqual(h.slice(7), token)) return true;
  return false;
}

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname === "/api/health") return NextResponse.next();

  const token = process.env.TALON_ACCESS_TOKEN;
  if (token) {
    const workerToken = process.env.TALON_WORKER_TOKEN;
    const isWorker =
      pathname === "/api/agents/tick" &&
      !!workerToken &&
      safeEqual(req.headers.get("x-talon-worker-token") ?? "", workerToken);
    if (!isWorker && !authorised(req, token)) {
      return new NextResponse("Authentication required", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="TALON", charset="UTF-8"' },
      });
    }
  }

  const rule = LIMITS.find((l) => pathname.startsWith(l.prefix));
  if (rule) {
    const now = Date.now();
    if (now - lastSweep > WINDOW_MS) {
      lastSweep = now;
      for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    }
    const key = `${clientIp(req)}|${rule.prefix}`;
    const cur = hits.get(key);
    if (!cur || cur.reset <= now) {
      hits.set(key, { n: 1, reset: now + WINDOW_MS });
    } else if (++cur.n > rule.max) {
      return NextResponse.json(
        { error: "Too many requests — slow down." },
        { status: 429, headers: { "Retry-After": String(Math.ceil((cur.reset - now) / 1000)) } },
      );
    }
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
