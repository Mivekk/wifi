"use client"

import * as React from "react"

import { AutoCanvas, type Draw } from "@/components/dashboard/charts"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  ALGORITHM_HISTORY,
  type CsiHistory,
} from "@/hooks/use-csi-stream"
import type { AlgorithmTick, Tick } from "@/lib/csi/engine"
import { cn } from "@/lib/utils"

// Porównanie algorytmów działających równolegle na tych samych ramkach (lib/csi/algorithms).
// Każdy wynik jest odniesiony do progu własnej kalibracji algorytmu (1,0 = próg), więc linie są porównywalne.

/** Oś wykresu do 3× progu; wyższe wartości rysujemy przy górnej krawędzi. */
const MAX_SCORE = 3
const HIDDEN_KEY = "csi-hidden-algorithms"
const PALETTE = [
  "#38bdf8", // sky: nasz algorytm danego rodzaju
  "#34d399",
  "#fbbf24",
  "#fb7185",
  "#c084fc",
  "#a3e635",
  "#fb923c",
  "#2dd4bf",
]

export function AlgorithmComparison({
  tick,
  history,
  calibrated,
}: {
  tick: Tick | null
  history: React.RefObject<CsiHistory>
  calibrated: boolean
}) {
  const algorithms = tick?.algorithms ?? []
  // ukryte linie zapamiętane w przeglądarce (wygoda, bez gwarancji: prywatne okno może nie mieć localStorage);
  // przy renderowaniu na serwerze tabela jest pusta (brak ticku), więc odczyt tylko w przeglądarce nie psuje hydracji
  const [hidden, setHidden] = React.useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]")
      return new Set(Array.isArray(saved) ? saved : [])
    } catch {
      return new Set()
    }
  })
  const toggle = (id: string) =>
    setHidden((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      try {
        localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]))
      } catch {}
      return next
    })
  const linkNames = tick?.links.map((l) => l.name) ?? []
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">
          Porównanie algorytmów
        </CardTitle>
        <CardDescription>
          Te same ramki, każdy algorytm z własną kalibracją pustej strefy; kliknij nazwę, żeby ukryć lub pokazać linię;
          wynik 1,00 = próg algorytmu, łącznie = maksimum po łączach · ostatnie
          30 s
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 md:grid-cols-2">
        {(["motion", "presence"] as const).map((kind) => (
          <KindPanel
            key={kind}
            title={kind === "motion" ? "Ruch" : "Obecność"}
            algorithms={algorithms.filter((a) => a.info.kind === kind)}
            linkNames={linkNames}
            history={history}
            version={tick}
            calibrated={calibrated}
            kind={kind}
            hidden={hidden}
            onToggle={toggle}
          />
        ))}
      </CardContent>
    </Card>
  )
}

function KindPanel({
  title,
  algorithms,
  linkNames,
  history,
  version,
  calibrated,
  kind,
  hidden,
  onToggle,
}: {
  title: string
  algorithms: AlgorithmTick[]
  linkNames: string[]
  history: React.RefObject<CsiHistory>
  version: unknown
  calibrated: boolean
  kind: "motion" | "presence"
  hidden: Set<string>
  onToggle: (id: string) => void
}) {
  // głosowania są pochodną pozostałych wyników: tylko w tabeli, bez linii na wykresie
  const isVote = (a: AlgorithmTick) => a.info.id.startsWith("vote-")
  const ids = algorithms.filter((a) => !isVote(a)).map((a) => a.info.id)
  const draw: Draw = (ctx, w, h) => {
    const y = (v: number) => h - (Math.min(v, MAX_SCORE) / MAX_SCORE) * h
    const x = (i: number, n: number) =>
      w - (n - 1 - i) * (w / (ALGORITHM_HISTORY - 1))
    ctx.strokeStyle = "rgba(255,255,255,0.06)"
    ctx.lineWidth = 1
    for (let v = 2; v <= MAX_SCORE; v++) {
      ctx.beginPath()
      ctx.moveTo(0, y(v))
      ctx.lineTo(w, y(v))
      ctx.stroke()
    }
    if (calibrated) {
      ctx.setLineDash([4, 4])
      ctx.strokeStyle = kind === "motion" ? "#f43f5e" : "#f59e0b"
      ctx.globalAlpha = 0.6
      ctx.beginPath()
      ctx.moveTo(0, y(1))
      ctx.lineTo(w, y(1))
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalAlpha = 1
    }
    // od ostatniego, żeby nasz algorytm (pierwszy) był rysowany na wierzchu
    for (let j = ids.length - 1; j >= 0; j--) {
      if (hidden.has(ids[j])) continue
      const series = history.current.algorithms?.[ids[j]] ?? []
      ctx.strokeStyle = PALETTE[j % PALETTE.length]
      ctx.lineWidth = j === 0 ? 2 : 1.25
      ctx.beginPath()
      let drawing = false
      series.forEach((v, i) => {
        if (!Number.isFinite(v)) {
          drawing = false
          return
        }
        const px = x(i, series.length)
        if (drawing) ctx.lineTo(px, y(Math.max(0, v)))
        else ctx.moveTo(px, y(Math.max(0, v)))
        drawing = true
      })
      ctx.stroke()
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="text-xs font-medium text-muted-foreground">{title}</div>
      <div className="h-32">
        <AutoCanvas draw={draw} version={version} />
      </div>
      <MajorityChart
        algorithms={algorithms}
        history={history}
        version={version}
        calibrated={calibrated}
        kind={kind}
      />
      <table className="w-full font-mono text-xs">
        <thead className="text-muted-foreground">
          <tr className="text-left">
            <th className="pb-1 font-normal">algorytm</th>
            {linkNames.map((n) => (
              <th key={n} className="pb-1 text-right font-normal">
                {n}
              </th>
            ))}
            <th className="pb-1 text-right font-normal">stan</th>
          </tr>
        </thead>
        <tbody>
          {algorithms.map((a, j) => (
            <tr
              key={a.info.id}
              className={cn(
                "align-top",
                isVote(a) && !isVote(algorithms[j - 1] ?? a) && "border-t border-border"
              )}
            >
              <td className="py-1 pr-2">
                <button
                  type="button"
                  disabled={isVote(a)}
                  onClick={() => onToggle(a.info.id)}
                  aria-pressed={!hidden.has(a.info.id)}
                  title={
                    isVote(a)
                      ? "Głosowanie nie ma własnej linii na wykresie"
                      : hidden.has(a.info.id)
                        ? "Pokaż linię na wykresie"
                        : "Ukryj linię na wykresie"
                  }
                  className={cn(
                    "flex items-start gap-2 text-left",
                    !isVote(a) && "cursor-pointer hover:opacity-80",
                    hidden.has(a.info.id) && "opacity-40"
                  )}
                >
                  <span
                    className={cn(
                      "mt-1 size-2 shrink-0 rounded-full border",
                      isVote(a) && "border-muted-foreground"
                    )}
                    style={
                      isVote(a)
                        ? undefined
                        : {
                            borderColor: PALETTE[j % PALETTE.length],
                            background: hidden.has(a.info.id)
                              ? "transparent"
                              : PALETTE[j % PALETTE.length],
                          }
                    }
                  />
                  <div className="font-sans">
                    <div title={a.info.summary}>{a.info.name}</div>
                    <div className="text-[10px] leading-tight text-muted-foreground">
                      {sourceLabel(a.info.source)} · {a.info.license}
                    </div>
                  </div>
                </button>
              </td>
              {a.links.map((l, i) => (
                <td
                  key={i}
                  className={cn(
                    "py-1 text-right tabular-nums",
                    l.active && "text-foreground",
                    !l.active && "text-muted-foreground"
                  )}
                >
                  {l.calibrated && l.score !== null ? l.score.toFixed(2) : "—"}
                </td>
              ))}
              <td className="py-1 text-right">
                <State algorithm={a} kind={kind} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Głos większości: k-ty największy wynik, gdzie k = ponad połowa algorytmów danego rodzaju
 * (wynik > 1 = większość algorytmów jednocześnie powyżej swoich progów). Tło w kolorze alarmu, gdy stan włączony.
 */
function MajorityChart({
  algorithms,
  history,
  version,
  calibrated,
  kind,
}: {
  algorithms: AlgorithmTick[]
  history: React.RefObject<CsiHistory>
  version: unknown
  calibrated: boolean
  kind: "motion" | "presence"
}) {
  const vote = algorithms.find((a) => a.info.id === `vote-${kind}-majority`)
  const singles = algorithms.filter((a) => !a.info.id.startsWith("vote-"))
  const over = singles.filter((a) => (a.score ?? 0) > 1).length
  const hot = kind === "motion" ? "#f43f5e" : "#f59e0b"
  const draw: Draw = (ctx, w, h) => {
    const series = vote ? (history.current.algorithms?.[vote.info.id] ?? []) : []
    const y = (v: number) => h - (Math.min(Math.max(v, 0), MAX_SCORE) / MAX_SCORE) * h
    const x = (i: number) => w - (series.length - 1 - i) * (w / (ALGORITHM_HISTORY - 1))
    if (calibrated) {
      ctx.setLineDash([4, 4])
      ctx.strokeStyle = hot
      ctx.globalAlpha = 0.6
      ctx.beginPath()
      ctx.moveTo(0, y(1))
      ctx.lineTo(w, y(1))
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalAlpha = 1
    }
    // pionowe pasy tam, gdzie większość była ponad progiem
    ctx.fillStyle = hot
    ctx.globalAlpha = 0.15
    series.forEach((v, i) => {
      if (v > 1) ctx.fillRect(x(i) - w / ALGORITHM_HISTORY / 2, 0, w / ALGORITHM_HISTORY + 0.5, h)
    })
    ctx.globalAlpha = 1
    ctx.strokeStyle = "#e5e7eb"
    ctx.lineWidth = 1.75
    ctx.beginPath()
    let drawing = false
    series.forEach((v, i) => {
      if (!Number.isFinite(v)) {
        drawing = false
        return
      }
      if (drawing) ctx.lineTo(x(i), y(v))
      else ctx.moveTo(x(i), y(v))
      drawing = true
    })
    ctx.stroke()
  }
  if (!vote) return null
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between text-xs text-muted-foreground">
        <span>
          {vote.info.name} ·{" "}
          {vote.active ? (
            <span className={kind === "motion" ? "text-rose-300" : "text-amber-300"}>
              {kind === "motion" ? "ruch" : "obecny"}
            </span>
          ) : kind === "motion" ? (
            "spokój"
          ) : (
            "pusto"
          )}
        </span>
        <span className="font-mono tabular-nums">
          teraz {over}/{singles.length} ponad progiem
        </span>
      </div>
      <div className="h-16">
        <AutoCanvas draw={draw} version={version} />
      </div>
    </div>
  )
}

function State({
  algorithm,
  kind,
}: {
  algorithm: AlgorithmTick
  kind: "motion" | "presence"
}) {
  if (algorithm.score === null)
    return <span className="text-muted-foreground">—</span>
  const on = algorithm.active
  const hot = kind === "motion" ? "bg-rose-500/15 text-rose-300" : "bg-amber-500/15 text-amber-300"
  return (
    <span
      className={cn(
        "rounded px-1.5 py-0.5 font-sans",
        on ? hot : "text-muted-foreground"
      )}
    >
      {on ? (kind === "motion" ? "ruch" : "obecny") : kind === "motion" ? "spokój" : "pusto"}
    </span>
  )
}

/** Krótka etykieta źródła: domena projektu albo pierwszy człon opisu publikacji. */
function sourceLabel(source: string) {
  const url = source.match(/https?:\/\/(?:www\.)?([^/\s]+)\/([^/\s]+\/[^/\s]+)?/)
  if (url) return url[2] ? `${url[1]}/${url[2]}` : url[1]
  return source.split(",")[0]
}
