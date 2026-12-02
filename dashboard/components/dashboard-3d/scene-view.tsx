"use client"

import * as React from "react"

import type { ViewState } from "@/components/dashboard-3d/state"
import { World, type SceneStats } from "@/components/dashboard-3d/world"
import type { Tick } from "@/lib/csi/engine"

/** Płótno sceny 3D na cały kontener; scena powstaje raz, a nowe paczki danych tylko zmieniają jej cele. */
export default function SceneView({
  tick,
  state,
  quality,
  onStats,
}: {
  tick: Tick | null
  state: ViewState
  /** wymuszony poziom jakości (indeks w QUALITY z world.ts); bez niego scena dobiera go sama */
  quality?: number
  /** co sekundę płynność sceny i układ, który rysuje */
  onStats?: (stats: SceneStats) => void
}) {
  const host = React.useRef<HTMLDivElement>(null)
  const world = React.useRef<World | null>(null)

  React.useEffect(() => {
    if (!host.current) return
    const w = new World(host.current, { quality, onStats })
    world.current = w
    return () => {
      w.dispose()
      world.current = null
    }
  }, [quality, onStats])

  React.useEffect(() => {
    world.current?.setData(tick, state)
  }, [tick, state])

  return <div ref={host} className="absolute inset-0 touch-none" />
}
