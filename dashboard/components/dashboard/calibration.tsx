"use client"

import * as React from "react"
import { TriangleAlertIcon } from "lucide-react"

import { beep } from "@/components/dashboard/beep"
import { Button } from "@/components/ui/button"
import type { EngineStatus } from "@/lib/csi/engine"
import {
  CALIBRATION_DELAY_MS,
  CALIBRATION_MS,
  formatDuration,
} from "@/lib/csi/timing"

/**
 * Przycisk kalibracji z odliczaniem: CALIBRATION_DELAY_MS na odejście, potem CALIBRATION_MS pomiaru
 * (lib/csi/timing.ts); sygnał na starcie i końcu pomiaru.
 */
export function CalibrateButton({
  status,
  connected,
  className,
}: {
  status: EngineStatus | undefined
  connected: boolean
  className?: string
}) {
  const audio = React.useRef<AudioContext | null>(null)
  const phase = status?.calibration?.phase ?? null
  const lastPhase = React.useRef<string | null>(null)

  React.useEffect(() => {
    if (audio.current && phase !== lastPhase.current) {
      if (phase === "measure") beep(audio.current, 880)
      if (phase === null && lastPhase.current === "measure")
        beep(audio.current, 440)
    }
    lastPhase.current = phase
  }, [phase])

  const c = status?.calibration
  return (
    <Button
      size="sm"
      variant="outline"
      className={className}
      disabled={!connected || status?.calibrating}
      onClick={() => {
        audio.current ??= new AudioContext()
        fetch("/api/calibrate", { method: "POST" })
      }}
    >
      {c?.phase === "leave"
        ? `Odejdź ze strefy… ${c.remainingS}`
        : c?.phase === "measure"
          ? `Kalibruję, nie ruszaj się… ${c.remainingS}`
          : "Kalibruj pustą strefę"}
    </Button>
  )
}

/** Ostrzeżenie o złej lub nieaktualnej kalibracji albo podpowiedź, że trzeba ją zrobić. */
export function CalibrationBanner({
  status,
  connected,
}: {
  status: EngineStatus | undefined
  connected: boolean
}) {
  if (!connected || !status || status.calibrating) return null
  const text =
    status.warning ??
    (!status.calibrated
      ? `System nie jest skalibrowany. Kliknij „Kalibruj pustą strefę”, w ${formatDuration(CALIBRATION_DELAY_MS)} odejdź ≥ 2 m od płytek (także od laptopa przy odbiorniku) i stój nieruchomo przez ${formatDuration(CALIBRATION_MS)}.`
      : null)
  if (!text) return null
  return (
    <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
      <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
      {text}
    </div>
  )
}
