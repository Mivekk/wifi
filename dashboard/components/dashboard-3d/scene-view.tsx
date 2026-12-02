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
  showFigure,
}: {
  tick: Tick | null
  state: ViewState
  /** przełącznik sylwetki w HUD */
  showFigure: boolean
  /** wymuszony poziom jakości (indeks w QUALITY z world.ts); bez niego scena dobiera go sama */
  quality?: number
  /** co sekundę płynność sceny i układ, który rysuje */
  onStats?: (stats: SceneStats) => void
}) {
  const host = React.useRef<HTMLDivElement>(null)
  const world = React.useRef<World | null>(null)
  // nowa scena (np. po zmianie jakości) dostaje bieżący stan przełącznika bez odtwarzania przy każdym kliknięciu
  const figure = React.useRef(showFigure)

  React.useEffect(() => {
    if (!host.current) return
    const w = new World(host.current, { quality, onStats })
    w.setFigureVisible(figure.current)
    world.current = w
    return () => {
      w.dispose()
      world.current = null
    }
  }, [quality, onStats])

  React.useEffect(() => {
    world.current?.setData(tick, state)
  }, [tick, state])

  React.useEffect(() => {
    figure.current = showFigure
    world.current?.setFigureVisible(showFigure)
  }, [showFigure])

  return <div ref={host} className="absolute inset-0 touch-none" />
}
