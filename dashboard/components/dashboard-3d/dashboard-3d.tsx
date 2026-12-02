"use client"

import * as React from "react"
import dynamic from "next/dynamic"

import { Hud } from "@/components/dashboard-3d/hud"
import { useSimStream } from "@/components/dashboard-3d/sim"
import { viewState } from "@/components/dashboard-3d/state"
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
  return (
    <main className="fixed inset-0 overflow-hidden bg-black text-white">
      <SceneView
        tick={tick}
        state={state}
        quality={quality}
        onStats={setStats}
      />
      <Hud tick={tick} state={state} sim={sim} scene={stats} />
    </main>
  )
}
