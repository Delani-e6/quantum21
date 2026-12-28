import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import "./globals.css";

// Institutional trading-desk type system.
// IBM Plex Sans — UI copy, labels, navigation and headlines (open stand-in for BinanceNova).
const jakarta = Geist({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-jakarta",
});

// IBM Plex Mono — tabular figures for live prices, PnL, R-multiples and timestamps (BinancePlex lineage).
const jetbrainsMono = Geist_Mono({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-jbmono",
});

// Instrument Serif — editorial display face, used only for landing-page headlines.
const serifDisplay = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  display: "swap",
  variable: "--font-serif-display",
});

export const metadata: Metadata = {
  title: "TALON — AI Scalper & Trading Analyst Engine",
  description:
    "Live charts, a seven-engine confluence score, pullback trade plans with stops and targets, risk sizing, backtesting and a paper journal. It also knows how to say no trade.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${jakarta.variable} ${jetbrainsMono.variable} ${serifDisplay.variable}`}>
      <body className="cyber-canvas-bg font-sans text-zinc-200 antialiased">{children}</body>
    </html>
  );
}
