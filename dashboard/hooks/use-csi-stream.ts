"use client"

import * as React from "react"

import type { Tick } from "@/lib/csi/engine"

export const FRAME_HISTORY = 500 // ~10 s ramek przy 50 pkt/s
export const SCORE_HISTORY = 1500 // ~30 s

export type CsiHistory = {
  frames: number[][]
  scores: number[]
}

/** Subskrybuje /api/csi; ostatni tick trzyma w stanie, a historię w refie (bez re-renderów na ramkę). */
export function useCsiStream() {
  const [tick, setTick] = React.useState<Tick | null>(null)
  const [online, setOnline] = React.useState(false)
  const history = React.useRef<CsiHistory>({ frames: [], scores: [] })

  React.useEffect(() => {
    const source = new EventSource("/api/csi")
    source.onopen = () => setOnline(true)
    source.onerror = () => setOnline(false)
    source.onmessage = (event) => {
      const next: Tick = JSON.parse(event.data)
      const h = history.current
      h.frames.push(...next.frames)
      h.scores.push(...next.scores)
      if (h.frames.length > FRAME_HISTORY)
        h.frames.splice(0, h.frames.length - FRAME_HISTORY)
      if (h.scores.length > SCORE_HISTORY)
        h.scores.splice(0, h.scores.length - SCORE_HISTORY)
      setTick(next)
    }
    return () => source.close()
  }, [])

  return { tick, online, history }
}
