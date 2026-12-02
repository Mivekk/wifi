"use client"

import * as React from "react"
import Link from "next/link"

import { beep } from "@/components/dashboard/beep"
import {
  CalibrateButton,
  CalibrationBanner,
} from "@/components/dashboard/calibration"
import type { LinkState, ViewState } from "@/components/dashboard-3d/state"
import type { SceneStats } from "@/components/dashboard-3d/world"
import { Button, buttonVariants } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import type { ActivityKind } from "@/lib/csi/activity"
import type { Tick } from "@/lib/csi/engine"
import { cn } from "@/lib/utils"
import { describePosition, MIN_CONFIDENCE } from "@/lib/csi/zone"

// Nakładka na scenę 3D: stan systemu, wyniki detektorów i te same akcje co w klasycznym widoku (kalibracja,
// nauka mapy), przełącznik sylwetki i alert, gdy ktoś jest między rogatkami (linia łącza czerwona).
// Reszta ekranu przepuszcza kliknięcia do sceny (obrót kamery).

const KINDS: Record<ActivityKind, string> = {
  still: "bezruch",
  slow: "ruch powolny",
  fast: "ruch szybki",
  periodic: "źródło okresowe",
}

export function Hud({
  tick,
  state,
  link,
  sim,
  scene,
  showFigure,
  onShowFigure,
}: {
  tick: Tick | null
  state: ViewState
  /** stan łącza = kolor linii w scenie; `intrusion` pokazuje alert */
  link: LinkState
  sim: boolean
  /** płynność sceny (co sekundę) */
  scene: SceneStats | null
  showFigure: boolean
  onShowFigure: (show: boolean) => void
}) {
  const status = tick?.status
  const stats = tick?.stats
  const presence = tick?.presence
  const estimate = presence?.estimate ?? null
  const occupied = state.alarm || state.present
  const head = headline(tick, state)
  const audio = React.useRef<AudioContext | null>(null)
  const phase = presence?.learning?.phase ?? null
  const lastPhase = React.useRef<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    // jak na mapie 2D: wysoki ton = stań nieruchomo, niski = koniec pomiaru punktu
    if (audio.current && phase !== lastPhase.current) {
      if (phase === "hold") beep(audio.current, 880)
      if (phase === null && lastPhase.current === "hold")
        beep(audio.current, 440)
    }
    lastPhase.current = phase
  }, [phase])

  const anchors = async (body: unknown) => {
    // AudioContext musi powstać w obsłudze kliknięcia (polityka autoodtwarzania)
    audio.current ??= new AudioContext()
    const res = await fetch("/api/anchors", {
      method: "POST",
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    setError(res.ok ? null : (data.error ?? `błąd ${res.status}`))
  }

  const route = presence?.route ?? null
  const learning = presence?.learning ?? null
  const busy = !!status?.calibrating || state.noData

  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col justify-between gap-4 p-4 font-mono text-[11px] text-white/55 md:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-3">
            <span className="text-xs tracking-[0.35em] text-white uppercase">
              CSI Sensing
            </span>
            {sim && (
              <span className="rounded-sm border border-amber-400/50 px-1.5 py-px text-[10px] tracking-[0.2em] text-amber-300 uppercase">
                symulacja
              </span>
            )}
          </div>
          <span>
            widok 3D · kanał {stats?.channel ?? "—"} · {stats?.rate ?? "—"}{" "}
            pkt/s · RSSI {stats?.rssi ?? "—"} dBm
            {stats && stats.foreignRate + stats.foreignDroppedRate > 0
              ? ` · obce ${stats.foreignRate + stats.foreignDroppedRate}/s`
              : ""}
            {scene
              ? ` · ${scene.fps} fps${scene.quality > 0 ? ` (jakość obniżona ${scene.quality}/${scene.levels - 1})` : ""}`
              : ""}
          </span>
          {scene?.software && (
            <span className="text-amber-300">
              przeglądarka rysuje bez GPU ({scene.gpu}): włącz akcelerację
              sprzętową, inaczej scena będzie się cięła
            </span>
          )}
        </div>
        <div className="pointer-events-auto flex flex-wrap items-center gap-2">
          <label className="mr-2 flex cursor-pointer items-center gap-2 select-none">
            <Switch
              checked={showFigure}
              onCheckedChange={(checked) => onShowFigure(checked)}
            />
            sylwetka
          </label>
          <span className="mr-1 flex items-center gap-1.5">
            <span
              className={cn(
                "size-1.5 rounded-full",
                state.connected ? "bg-emerald-400" : "bg-rose-500"
              )}
            />
            {state.connected
              ? sim
                ? "dane syntetyczne"
                : "połączono"
              : (status?.error ?? "brak połączenia")}
          </span>
          {!sim && (
            <>
              <CalibrateButton
                status={status}
                connected={state.connected && !state.noData}
              />
              {route ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => anchors({ action: "route_stop" })}
                >
                  Przerwij naukę
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!state.calibrated || busy || !!learning}
                  onClick={() => anchors({ action: "route" })}
                  title="Prowadzi przez 5 miejsc: przy odbiorniku, na środku, przy nadajniku, z lewej i z prawej"
                >
                  Naucz mapę
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={!presence?.anchors.length && !route}
                onClick={() => anchors({ action: "clear" })}
              >
                Wyczyść punkty
              </Button>
            </>
          )}
          <Link
            href={sim ? "/3d" : "/"}
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            {sim ? "Dane na żywo" : "Widok 2D"}
          </Link>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-xl flex-col gap-2 font-sans text-sm">
        {!sim && (
          <CalibrationBanner status={status} connected={state.connected} />
        )}
        {route && (
          <div className="rounded-lg border border-sky-500/40 bg-sky-950/80 px-3 py-2 text-sky-100">
            <span className="font-medium text-sky-300">
              Nauka mapy {route.step}/{route.total}: {route.label}.
            </span>{" "}
            {learning?.phase === "hold"
              ? `Stój nieruchomo… ${learning.remainingS} s`
              : `Stań ${route.hint}${learning ? ` (pomiar za ${learning.remainingS} s)` : ""}.`}
          </div>
        )}
        {error && <p className="text-center text-xs text-amber-400">{error}</p>}
      </div>

      {link === "intrusion" && <IntrusionAlert tick={tick} />}

      <footer className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-end">
        <section className="flex w-full max-w-sm flex-col gap-3 pb-10">
          <div>
            <div
              className={cn(
                "font-sans text-3xl font-light tracking-tight transition-colors",
                head.tone
              )}
            >
              {head.text}
            </div>
            {head.detail && <div className="mt-1">{head.detail}</div>}
            {occupied && estimate && (
              <div className="mt-1 text-blue-300/90">
                {estimate.confidence >= MIN_CONFIDENCE
                  ? `${describePosition(estimate, estimate.ambiguous)} · pewność ${pct(estimate.confidence)}`
                  : `miejsce niepewne (pewność ${pct(estimate.confidence)})`}
              </div>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <Meter
              label="ruch"
              value={state.calibrated ? (tick?.motion.score ?? null) : null}
              hot={state.alarm}
              color="bg-rose-500"
            />
            <Meter
              label="obecność"
              value={state.calibrated ? (presence?.score ?? null) : null}
              hot={state.present}
              color="bg-blue-500"
            />
            <div className="flex justify-between">
              <span className="tracking-[0.2em] uppercase">tempo</span>
              <span className="text-white/80">
                {tick?.activity.kind && state.calibrated && !state.noData
                  ? `${KINDS[tick.activity.kind]}${tick.activity.speedMs != null && tick.activity.kind !== "still" ? ` · ${tick.activity.speedMs.toFixed(2)} m/s` : ""}`
                  : "—"}
              </span>
            </div>
          </div>
        </section>

        <section className="hidden max-w-xs flex-col gap-1.5 text-[10px] leading-relaxed md:flex">
          <Legend
            swatch="bg-white"
            text="TX / RX — płytki ESP32 na słupkach półrogatek"
          />
          <Legend
            swatch="bg-red-600"
            text="rogatki opuszczone — alert pociągu (uzbrojony)"
          />
          <span className="flex flex-col gap-1">
            linia łącza TX–RX:
            <span className="flex flex-wrap gap-x-3 gap-y-1">
              <Chip swatch="bg-emerald-400" text="wolne" />
              <Chip swatch="bg-amber-400" text="wykrywanie" />
              <Chip swatch="bg-red-500" text="ktoś między rogatkami" />
              <Chip swatch="bg-zinc-300" text="bez alertu pociągu" />
              <Chip swatch="bg-zinc-600" text="brak danych" />
            </span>
          </span>
          {showFigure && (
            <>
              <Legend
                swatch="bg-blue-500"
                text="sylwetka i kropki — gdzie model widzi człowieka"
              />
              <Legend
                swatch="bg-blue-500/40"
                text="przezroczysta sylwetka — lustro, którego jedno łącze nie odróżnia"
              />
            </>
          )}
          {!showFigure && (
            <Legend
              swatch="bg-blue-500"
              text="kropki — gdzie model widzi człowieka"
            />
          )}
          <span className="mt-1 text-white/30">
            przeciągnij: obrót · kółko: zoom · 2× klik: widok startowy
          </span>
        </section>
      </footer>
    </div>
  )
}

function headline(tick: Tick | null, state: ViewState) {
  const status = tick?.status
  const calibration = status?.calibration
  if (!state.connected)
    return {
      text: "brak połączenia",
      tone: "text-amber-400",
      detail: status?.error ?? "czekam na strumień CSI",
    }
  if (state.noData)
    return {
      text: "brak danych",
      tone: "text-amber-400",
      detail: "brak ramek od nadajnika: czujnik nic nie widzi",
    }
  if (calibration)
    return {
      text: "kalibracja",
      tone: "text-amber-300",
      detail:
        calibration.phase === "leave"
          ? `odejdź ze strefy… ${calibration.remainingS} s`
          : `pomiar pustej strefy, nie ruszaj się… ${calibration.remainingS} s`,
    }
  if (!state.calibrated)
    return {
      text: "wymaga kalibracji",
      tone: "text-amber-300",
      detail: "kliknij „Kalibruj pustą strefę”",
    }
  const decision = tick?.decision
  if (decision?.state === "DISARMED")
    return {
      text: "brak alertu pociągu",
      tone: "text-white/60",
      detail: "rogatki otwarte, detektory działają, alarm wyłączony",
    }
  if (decision?.state === "INTRUSION")
    return {
      text: "obiekt na przejeździe",
      tone: "text-red-400",
      detail:
        decision.reason === "motion" ? "wykryty ruch" : "wykryta obecność",
    }
  if (state.alarm || state.present)
    return {
      text: "coś na przejeździe",
      tone: "text-amber-300",
      detail: "potwierdzanie (1 s)…",
    }
  return { text: "przejazd wolny", tone: "text-emerald-400", detail: null }
}

/** Wynik detektora względem progu: pasek do 2× progu, kreska w połowie = próg 1,0. */
function Meter({
  label,
  value,
  hot,
  color,
}: {
  label: string
  value: number | null
  hot: boolean
  color: string
}) {
  const fill = value == null ? 0 : Math.min(1, value / 2)
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between">
        <span className="tracking-[0.2em] uppercase">{label}</span>
        <span className={hot ? "text-white" : "text-white/80"}>
          {value == null ? "—" : value.toFixed(2)}
          <span className="text-white/30"> / 1.00</span>
        </span>
      </div>
      <div className="relative h-0.5 w-full bg-white/10">
        <div
          className={cn(
            "absolute inset-y-0 left-0 transition-[width] duration-150",
            hot ? color : "bg-white/50"
          )}
          style={{ width: `${fill * 100}%` }}
        />
        <div className="absolute -top-1 left-1/2 h-2.5 w-px bg-white/40" />
      </div>
    </div>
  )
}

function Legend({ swatch, text }: { swatch: string; text: string }) {
  return (
    <span className="flex items-start gap-2">
      <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", swatch)} />
      {text}
    </span>
  )
}

/**
 * Alert na środku u góry, gdy decyzja to INTRUSION (linia łącza czerwona): sygnalizator przejazdowy z dwiema
 * migającymi na przemian lampami, znak ostrzegawczy i podpis.
 */
function IntrusionAlert({ tick }: { tick: Tick | null }) {
  const reason = tick?.decision.reason
  const estimate = tick?.presence.estimate ?? null
  const where =
    estimate && estimate.confidence >= MIN_CONFIDENCE
      ? ` · ${describePosition(estimate, estimate.ambiguous)}`
      : ""
  return (
    <div className="pointer-events-none absolute inset-x-0 top-[13%] flex justify-center px-4">
      <div
        role="alert"
        className="flex animate-in items-center gap-4 rounded-2xl border border-red-500/50 bg-black/85 px-5 py-4 duration-300 zoom-in-95 fade-in md:gap-6 md:px-7"
      >
        <CrossingLights />
        <WarningSign />
        <div className="flex flex-col gap-1">
          <span className="font-sans text-lg font-semibold tracking-tight text-red-400 uppercase md:text-2xl">
            Wykryto kogoś między rogatkami
          </span>
          <span className="text-xs text-white/60">
            {reason === "motion" ? "wykryty ruch" : "wykryta obecność"}
            {where}
          </span>
        </div>
      </div>
    </div>
  )
}

/** Sygnalizator przejazdowy: dwie czerwone lampy z daszkami, migające na przemian (1 Hz). */
function CrossingLights() {
  const id = React.useId()
  return (
    <svg
      viewBox="0 0 120 60"
      className="h-12 w-auto shrink-0 md:h-14"
      aria-hidden
    >
      <defs>
        <radialGradient id={`${id}-lamp`}>
          <stop offset="0" stopColor="#fee2e2" />
          <stop offset="0.45" stopColor="#ef4444" />
          <stop offset="1" stopColor="#991b1b" />
        </radialGradient>
      </defs>
      <rect
        x="3"
        y="12"
        width="114"
        height="44"
        rx="22"
        fill="#0a0a0a"
        stroke="#3f3f46"
        strokeWidth="2"
      />
      {[32, 88].map((cx, i) => (
        <g key={cx}>
          <path
            d={`M ${cx - 18} 30 A 18 18 0 0 1 ${cx + 18} 30`}
            fill="none"
            stroke="#52525b"
            strokeWidth="3"
          />
          <circle cx={cx} cy="34" r="14" fill="#3b0d0d" />
          <circle cx={cx} cy="34" r="14" fill={`url(#${id}-lamp)`}>
            <animate
              attributeName="opacity"
              values="1;0.06"
              keyTimes="0;0.5"
              dur="1s"
              begin={i ? "-0.5s" : "0s"}
              calcMode="discrete"
              repeatCount="indefinite"
            />
          </circle>
        </g>
      ))}
    </svg>
  )
}

/** Znak ostrzegawczy (jak A-30 „inne niebezpieczeństwo”): żółty trójkąt z czerwoną obwódką i wykrzyknikiem. */
function WarningSign() {
  return (
    <svg
      viewBox="0 0 64 58"
      className="h-12 w-auto shrink-0 md:h-14"
      aria-hidden
    >
      <path
        d="M32 5 L59 52 Q60.5 55 57 55 L7 55 Q3.5 55 5 52 Z"
        fill="#facc15"
        stroke="#dc2626"
        strokeWidth="6"
        strokeLinejoin="round"
      />
      <rect x="29" y="20" width="6" height="19" rx="3" fill="#0a0a0a" />
      <circle cx="32" cy="46" r="3.5" fill="#0a0a0a" />
    </svg>
  )
}

function Chip({ swatch, text }: { swatch: string; text: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={cn("h-0.5 w-3 shrink-0 rounded-full", swatch)} />
      {text}
    </span>
  )
}

function pct(v: number) {
  return `${Math.round(v * 100)}%`
}
