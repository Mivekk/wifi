"use client"

import * as React from "react"

import type { Tick } from "@/lib/csi/engine"

export const FRAME_HISTORY = 500 // ~10 s ramek przy 50 pkt/s
export const SCORE_HISTORY = 1500 // ~30 s
export const ALGORITHM_HISTORY = 300 // ~30 s ticków po 100 ms

export type CsiHistory = {
  frames: number[][]
  /** wynik ruchu i obecności dla kolejnych ramek */
  scores: number[]
  presence: number[]
  /** wynik łączny każdego algorytmu porównania w kolejnych tickach (NaN = brak wyniku) */
  algorithms: Record<string, number[]>
}

/** Subskrybuje /api/csi; ostatni tick trzyma w stanie, a historię w refie (bez re-renderów na ramkę). */
export function useCsiStream() {
  const [tick, setTick] = React.useState<Tick | null>(null)
  const [online, setOnline] = React.useState(false)
  const history = React.useRef<CsiHistory>({
    frames: [],
    scores: [],
    presence: [],
    algorithms: {},
  })

  React.useEffect(() => {
    const source = new EventSource("/api/csi")
    source.onopen = () => setOnline(true)
    source.onerror = () => setOnline(false)
    source.onmessage = (event) => {
      const next: Tick = JSON.parse(event.data)
      const h = history.current
      h.frames.push(...next.frames)
      h.scores.push(...next.scores)
      h.presence.push(...next.presenceScores)
      trim(h.frames, FRAME_HISTORY)
      trim(h.scores, SCORE_HISTORY)
      trim(h.presence, SCORE_HISTORY)
      // historia sprzed dodania porównania (np. po przeładowaniu modułu) nie ma tego pola
      h.algorithms ??= {}
      for (const a of next.algorithms ?? []) {
        const series = (h.algorithms[a.info.id] ??= [])
        series.push(a.score ?? NaN)
        trim(series, ALGORITHM_HISTORY)
      }
      setTick(next)
    }
    return () => source.close()
  }, [])

  return { tick, online, history }
}

function trim(xs: unknown[], max: number) {
  if (xs.length > max) xs.splice(0, xs.length - max)
}
