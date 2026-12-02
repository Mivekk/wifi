"use client"

import * as React from "react"
import dynamic from "next/dynamic"

import { Hud } from "@/components/dashboard-3d/hud"
import { useSimStream } from "@/components/dashboard-3d/sim"
import { linkState, viewState } from "@/components/dashboard-3d/state"
import { useCsiStream } from "@/hooks/use-csi-stream"
import type { SceneStats } from "@/components/dashboard-3d/world"
import type { Tick } from "@/lib/csi/engine"

// three.js tylko w przeglądarce: scena nie ma sensu w prerenderze na serwerze.
const SceneView = dynamic(
  () => import("@/components/dashboard-3d/scene-view"),
  {
    ssr: false,
  }
)

/**
 * Pełnoekranowy widok 3D: na żywo z /api/csi albo (`/3d?sim`) z symulacji bez płytek;
 * `sim` to sekunda scenariusza, od której zacząć (null = dane na żywo), `quality` wymusza poziom jakości renderu.
 */
export function Dashboard3D({
  sim,
  quality,
}: {
  sim: number | null
  quality?: number
}) {
  return sim === null ? (
    <Live quality={quality} />
  ) : (
    <Simulated start={sim} quality={quality} />
  )
}

function Live({ quality }: { quality?: number }) {
  const { tick, online } = useCsiStream()
  return <View tick={tick} online={online} sim={false} quality={quality} />
}

function Simulated({ start, quality }: { start: number; quality?: number }) {
  const tick = useSimStream(start)
  return <View tick={tick} online={!!tick} sim quality={quality} />
}

function View({
  tick,
  online,
  sim,
  quality,
}: {
  tick: Tick | null
  online: boolean
  sim: boolean
  quality?: number
}) {
  const state = React.useMemo(() => viewState(tick, online), [tick, online])
  const [stats, setStats] = React.useState<SceneStats | null>(null)
  const [showFigure, setShowFigure] = useStoredFlag(FIGURE_KEY, true)
  const [showAlarm, setShowAlarm] = useStoredFlag(ALARM_KEY, true)
  return (
    <main className="fixed inset-0 overflow-hidden bg-black text-white">
      <SceneView
        tick={tick}
        state={state}
        quality={quality}
        onStats={setStats}
        showFigure={showFigure}
      />
      <Hud
        tick={tick}
        state={state}
        link={linkState(tick, state)}
        sim={sim}
        scene={stats}
        showFigure={showFigure}
        onShowFigure={setShowFigure}
        showAlarm={showAlarm}
        onShowAlarm={setShowAlarm}
      />
    </main>
  )
}

/** Wybór przełączników sylwetki i alarmu, zapamiętany w tej przeglądarce (to tylko wygoda: bez localStorage działa domyślny). */
const FIGURE_KEY = "csi-3d:figure"
/** Alert „wykryto przekroczenie” w HUD; wyłączony: o wtargnięciu mówi tylko kolor linii łącza. */
const ALARM_KEY = "csi-3d:alarm"
const STORED_EVENT = "csi-3d:stored"

function useStoredFlag(key: string, fallback: boolean) {
  const subscribe = React.useCallback((onChange: () => void) => {
    window.addEventListener("storage", onChange)
    window.addEventListener(STORED_EVENT, onChange)
    return () => {
      window.removeEventListener("storage", onChange)
      window.removeEventListener(STORED_EVENT, onChange)
    }
  }, [])
  const value = React.useSyncExternalStore(
    subscribe,
    () => readFlag(key, fallback),
    () => fallback
  )
  const set = React.useCallback(
    (next: boolean) => {
      try {
        localStorage.setItem(key, next ? "1" : "0")
      } catch {
        // prywatne okno albo zablokowane dane strony: przełącznik działa do przeładowania
        memory.set(key, next)
      }
      window.dispatchEvent(new Event(STORED_EVENT))
    },
    [key]
  )
  return [value, set] as const
}

/** zapas, gdy localStorage jest niedostępny */
const memory = new Map<string, boolean>()

function readFlag(key: string, fallback: boolean) {
  try {
    const stored = localStorage.getItem(key)
    if (stored !== null) return stored === "1"
  } catch {
    // jak wyżej
  }
  return memory.get(key) ?? fallback
}
