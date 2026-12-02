"use client"

import * as React from "react"

import { beep } from "@/components/dashboard/beep"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { RouteResult, Tick } from "@/lib/csi/engine"
import {
  describePosition,
  GRID,
  MIN_CONFIDENCE,
  mirrors,
  RX,
  TX,
} from "@/lib/csi/zone"

// Mapa strefy z lotu ptaka (współrzędne i ustawienie płytek: lib/csi/zone.ts). SVG ma viewBox 100×100, a pod nim leży
// canvas z rozkładem pozycji (GRID × GRID komórek, rozmyty przy skalowaniu). Rozkład jest widoczny cały czas:
// gdy strefa jest pusta, blado, jako podgląd tego, gdzie model widziałby obiekt.
const AREA = { x: 8, y: 6, w: 84, h: 88 }
const HEAT_COLOR = [251, 191, 36] // amber-400

const toView = (p: { x: number; y: number }) => ({
  x: AREA.x + p.x * AREA.w,
  y: AREA.y + p.y * AREA.h,
})

export function ZoneMap({
  presence,
  calibrated,
  busy,
}: {
  presence: Tick["presence"] | undefined
  calibrated: boolean
  /** trwa kalibracja albo nie ma danych: nauka punktów zablokowana */
  busy: boolean
}) {
  const audio = React.useRef<AudioContext | null>(null)
  const svg = React.useRef<SVGSVGElement>(null)
  const heat = React.useRef<HTMLCanvasElement>(null)
  const learning = presence?.learning ?? null
  const phase = learning?.phase ?? null
  const lastPhase = React.useRef<string | null>(null)
  const estimate = presence?.estimate ?? null
  const present = !!presence?.present
  const anchors = presence?.anchors ?? []
  const curve = presence?.curve ?? []
  const route = presence?.route ?? null
  const routeResults = presence?.routeResults ?? []
  const [error, setError] = React.useState<string | null>(null)
  const send = async (body: unknown) => {
    const res = await post(body)
    const data = await res.json().catch(() => ({}))
    setError(res.ok ? null : (data.error ?? `błąd ${res.status}`))
  }

  React.useEffect(() => {
    if (audio.current && phase !== lastPhase.current) {
      // Wysoki ton: stań nieruchomo (pomiar), niski: koniec pomiaru.
      if (phase === "hold") beep(audio.current, 880)
      if (phase === null && lastPhase.current === "hold")
        beep(audio.current, 440)
    }
    lastPhase.current = phase
  }, [phase])

  React.useEffect(() => {
    const ctx = heat.current?.getContext("2d")
    if (!ctx) return
    const image = ctx.createImageData(GRID, GRID)
    estimate?.heatmap.forEach((v, i) => {
      image.data.set([...HEAT_COLOR, Math.round(230 * v ** 1.5)], i * 4)
    })
    ctx.putImageData(image, 0, 0)
  }, [estimate])

  const canLearn = calibrated && !learning && !busy && !route
  const onClick = (event: React.MouseEvent<SVGSVGElement>) => {
    if (!canLearn || !svg.current) return
    const rect = svg.current.getBoundingClientRect()
    const vx = ((event.clientX - rect.left) / rect.width) * 100
    const vy = ((event.clientY - rect.top) / rect.height) * 100
    const x = (vx - AREA.x) / AREA.w
    const y = (vy - AREA.y) / AREA.h
    if (x < 0 || x > 1 || y < 0 || y > 1) return
    // AudioContext musi powstać w obsłudze kliknięcia (polityka autoodtwarzania).
    audio.current ??= new AudioContext()
    send({ action: "learn", x, y })
  }
  const startRoute = () => {
    audio.current ??= new AudioContext()
    send({ action: "route" })
  }
  const shown = estimate && estimate.confidence >= MIN_CONFIDENCE

  const tx = toView(TX)
  const rx = toView(RX)

  return (
    <Card className="h-full">
      <CardHeader>
        <CardTitle className="text-sm font-medium">Mapa strefy</CardTitle>
        <CardDescription>{status(presence, calibrated)}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="mb-3 flex flex-wrap gap-2">
          {route ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => send({ action: "route_stop" })}
            >
              Przerwij naukę
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={!calibrated || busy || !!learning}
              onClick={startRoute}
              title="Prowadzi przez 5 miejsc: przy odbiorniku, na środku, przy nadajniku, z lewej i z prawej"
            >
              Naucz mapę
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={!anchors.length && !route}
            onClick={() => send({ action: "clear" })}
          >
            Wyczyść punkty
          </Button>
        </div>
        {route && (
          <div className="mb-3 rounded-md border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-sm">
            <span className="font-medium text-sky-300">
              Nauka mapy {route.step}/{route.total}: {route.label}.
            </span>{" "}
            {learning?.phase === "hold"
              ? `Stój nieruchomo… ${learning.remainingS} s`
              : `Stań ${route.hint}${learning ? ` (pomiar za ${learning.remainingS} s)` : ""}.`}
          </div>
        )}
        {error && <p className="mb-2 text-xs text-amber-400">{error}</p>}
        <div className="relative aspect-square w-full">
          <div
            className="absolute overflow-hidden rounded-[3%] bg-muted/30"
            style={{
              left: `${AREA.x}%`,
              top: `${AREA.y}%`,
              width: `${AREA.w}%`,
              height: `${AREA.h}%`,
            }}
          >
            <canvas
              ref={heat}
              width={GRID}
              height={GRID}
              className="h-full w-full transition-opacity duration-300"
              style={{ opacity: heatOpacity(estimate, present) }}
            />
          </div>
          <svg
            ref={svg}
            viewBox="0 0 100 100"
            className={`absolute inset-0 h-full w-full ${canLearn ? "cursor-crosshair" : ""}`}
            onClick={onClick}
            role="img"
            aria-label="Mapa strefy z lotu ptaka"
          >
            <rect
              x={AREA.x}
              y={AREA.y}
              width={AREA.w}
              height={AREA.h}
              rx={3}
              className="fill-none stroke-border"
              strokeWidth={0.4}
            />
            {/* Patrząc od nadajnika (lewy dół) w stronę odbiornika (prawa góra). */}
            <text
              x={AREA.x + 2}
              y={AREA.y + 5}
              className="fill-muted-foreground"
              fontSize={3}
            >
              lewo
            </text>
            <text
              x={AREA.x + AREA.w - 2}
              y={AREA.y + AREA.h - 2}
              textAnchor="end"
              className="fill-muted-foreground"
              fontSize={3}
            >
              prawo
            </text>
            <line
              x1={tx.x}
              y1={tx.y}
              x2={rx.x}
              y2={rx.y}
              className="stroke-muted-foreground/40"
              strokeWidth={0.4}
              strokeDasharray="1.5 1.5"
            />
            <Node at={rx} label="odbiornik" labelAbove />
            <Node at={tx} label="nadajnik" />

            {anchors.map((a) => {
              const v = toView(a)
              return (
                <g key={a.id}>
                  <circle
                    cx={v.x}
                    cy={v.y}
                    r={1.6}
                    className="fill-none stroke-muted-foreground"
                    strokeWidth={0.4}
                  />
                  <text
                    x={v.x + 2.2}
                    y={v.y + 1}
                    className="fill-muted-foreground"
                    fontSize={2.6}
                  >
                    {a.id}
                  </text>
                </g>
              )
            })}

            {learning && (
              <g>
                <circle
                  {...center(learning)}
                  r={2}
                  className="fill-none stroke-sky-400"
                  strokeWidth={0.5}
                >
                  <animate
                    attributeName="r"
                    values="2;5;2"
                    dur="1.2s"
                    repeatCount="indefinite"
                  />
                </circle>
                <text
                  {...labelAt(learning)}
                  textAnchor="middle"
                  className="fill-sky-300"
                  fontSize={3}
                >
                  {learning.phase === "go"
                    ? `idź tu… ${learning.remainingS}`
                    : `stój… ${learning.remainingS}`}
                </text>
              </g>
            )}

            {/* Lustrzane miejsca, których model nie odróżnia (jedno łącze bez odcisków przy obu płytkach). */}
            {shown &&
              present &&
              mirrors(estimate, estimate.ambiguous).map((m, i) => (
                <circle
                  key={i}
                  cx={toView(m).x}
                  cy={toView(m).y}
                  r={2.6}
                  className="fill-none stroke-amber-400/70"
                  strokeWidth={0.5}
                  strokeDasharray="1 1"
                />
              ))}
            {shown && (
              <g
                style={{
                  transform: `translate(${toView(estimate).x}px, ${toView(estimate).y}px)`,
                  transition: "transform 300ms ease-out",
                }}
              >
                {present ? (
                  <>
                    <circle r={5} className="fill-amber-400/20" />
                    <circle r={2.6} className="fill-amber-400" />
                  </>
                ) : (
                  <circle
                    r={2.4}
                    className="fill-none stroke-amber-400/60"
                    strokeWidth={0.5}
                    strokeDasharray="1 1"
                  />
                )}
              </g>
            )}
          </svg>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {!estimate
            ? "Po kalibracji tu pojawi się rozkład, gdzie system widzi obiekt."
            : present && estimate.confidence < MIN_CONFIDENCE
              ? anchors.length < 4
                ? `Obiekt w strefie, ale za mało nauczonych punktów, żeby wskazać miejsce (pewność ${Math.round(estimate.confidence * 100)}%).`
                : `Obiekt w strefie, ale jego profil nie pasuje wyraźnie do żadnego nauczonego punktu (pewność ${Math.round(estimate.confidence * 100)}%).`
              : present
                ? `Obiekt: ${describePosition(estimate, estimate.ambiguous)} (pewność ${Math.round(estimate.confidence * 100)}%)`
                : anchors.length
                  ? "Strefa pusta. Blady rozkład to podgląd modelu."
                  : "Bez nauczonych punktów rozkład wynika tylko z fizyki łącza i jest symetryczny: osoba przy nadajniku i przy odbiorniku wygląda tak samo. Kliknij „Naucz mapę” (5 miejsc po 10 s) albo kliknij miejsce na mapie, dojdź tam w 5 s i stój nieruchomo do niskiego sygnału."}
        </p>
        {present && estimate && (
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            przy nadajniku {pct(estimate.ends.tx)} · w połowie{" "}
            {pct(estimate.ends.mid)} · przy odbiorniku {pct(estimate.ends.rx)}
            {estimate.ambiguous.ends && !anchors.length
              ? " (bez punktów przy płytkach końce są nie do odróżnienia)"
              : ""}
          </p>
        )}
        {routeResults.length > 0 && (
          <RouteSummary results={routeResults} running={!!route} />
        )}
        {curve.length > 0 && <LearningCurve curve={curve} />}
      </CardContent>
    </Card>
  )
}

/** Błąd przewidywania kolejnych punktów, zanim system je poznał: powinien maleć z każdym punktem. */
function LearningCurve({ curve }: { curve: number[] }) {
  const max = Math.max(...curve, 0.1)
  const x = (i: number) =>
    curve.length === 1 ? 50 : 4 + (i / (curve.length - 1)) * 92
  const y = (v: number) => 22 - (v / max) * 18
  const pct = (v: number) => `${Math.round(v * 100)}%`
  return (
    <div className="mt-3 flex flex-col gap-1">
      <p className="text-xs text-muted-foreground">
        Błąd przewidywania nowego punktu, zanim system go poznał:{" "}
        <span className="font-mono text-foreground">
          {curve.length > 1
            ? `${pct(curve[0])} → ${pct(curve[curve.length - 1])}`
            : pct(curve[0])}
        </span>{" "}
        odległości płytek
      </p>
      <svg viewBox="0 0 100 26" className="h-8 w-full" aria-hidden>
        <polyline
          points={curve.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
          className="fill-none stroke-amber-400"
          strokeWidth={0.8}
        />
        {curve.map((v, i) => (
          <circle
            key={i}
            cx={x(i)}
            cy={y(v)}
            r={1}
            className="fill-amber-400"
          />
        ))}
      </svg>
    </div>
  )
}

/**
 * Wyniki trasy: gdzie model widział osobę, zanim poznał miejsce. Przy pierwszej trasie model tych miejsc nie zna,
 * więc dopiero powtórzona trasa sprawdza, czy rozpoznaje miejsca (w tym nadajnik vs odbiornik).
 */
function RouteSummary({
  results,
  running,
}: {
  results: RouteResult[]
  running: boolean
}) {
  const tested = results.filter((r) => r.known)
  const ends = tested.filter(
    (r) => r.label === "przy nadajniku" || r.label === "przy odbiorniku"
  )
  return (
    <div className="mt-3 flex flex-col gap-1 text-xs">
      <p className="text-muted-foreground">
        {running ? "Trwa nauka mapy. " : ""}
        {tested.length
          ? `Sprawdzenie na znanych miejscach: ${tested.filter((r) => r.ok).length}/${tested.length} rozpoznane` +
            (ends.length
              ? `, nadajnik vs odbiornik ${ends.filter((r) => r.ok).length}/${ends.length}`
              : "") +
            "."
          : "Pierwsza trasa: model nie znał tych miejsc, więc to tylko punkt wyjścia. Przejdź trasę drugi raz, żeby sprawdzić, czy je rozpoznaje."}
      </p>
      <table className="w-full font-mono">
        <tbody>
          {results.map((r, i) => (
            <tr key={i} className="align-top">
              <td className="pr-2 whitespace-nowrap text-foreground">
                {r.label}
              </td>
              <td className="pr-2 text-muted-foreground">
                {r.seen === null
                  ? "pominięty (za mało danych)"
                  : `model: ${r.seen}`}
              </td>
              <td
                className={
                  r.ok
                    ? "text-emerald-400"
                    : r.known
                      ? "text-amber-400"
                      : "text-muted-foreground"
                }
              >
                {r.seen === null ? "" : r.ok ? "✓" : r.known ? "✗" : "–"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function pct(v: number) {
  return `${Math.round(v * 100)}%`
}

/** Rozkład jaśnieje z pewnością modelu, więc widać, jak wyostrza się z każdym nauczonym punktem. */
function heatOpacity(estimate: Tick["presence"]["estimate"], present: boolean) {
  if (!estimate) return 0
  if (!present) return 0.25
  return 0.35 + 0.65 * Math.min(1, estimate.confidence / 0.6)
}

function status(presence: Tick["presence"] | undefined, calibrated: boolean) {
  if (!calibrated) return "czekam na kalibrację pustej strefy"
  const n = presence?.anchors.length ?? 0
  return `${presence?.present ? "obiekt w strefie" : "strefa pusta"} · nauczone punkty: ${n}`
}

function Node({
  at,
  label,
  labelAbove = false,
}: {
  at: { x: number; y: number }
  label: string
  labelAbove?: boolean
}) {
  return (
    <g>
      <rect
        x={at.x - 2.5}
        y={at.y - 2.5}
        width={5}
        height={5}
        rx={1}
        className="fill-sky-400"
      />
      <text
        x={at.x}
        y={labelAbove ? at.y - 4 : at.y + 6.5}
        textAnchor="middle"
        className="fill-foreground"
        fontSize={3}
      >
        {label}
      </text>
    </g>
  )
}

function center(p: { x: number; y: number }) {
  const v = toView(p)
  return { cx: v.x, cy: v.y }
}

function labelAt(p: { x: number; y: number }) {
  const v = toView(p)
  return { x: v.x, y: v.y > 80 ? v.y - 6 : v.y + 8 }
}

function post(body: unknown) {
  return fetch("/api/anchors", { method: "POST", body: JSON.stringify(body) })
}
