"use client"

import * as React from "react"
import {
  AudioWaveformIcon,
  FanIcon,
  FootprintsIcon,
  HandIcon,
  WifiOffIcon,
} from "lucide-react"

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { ActivityKind, ActivitySnapshot } from "@/lib/csi/activity"
import { cn } from "@/lib/utils"

// Kafel „Tempo zmian CSI” (lib/csi/activity.ts): rodzaj ruchu z widma zmian amplitudy, tempo w Hz i jako
// prędkość zmiany długości ścieżki, linia źródła okresowego i spektrogram ostatnich 20 s.

/** kolumn spektrogramu w historii: 20 s po 0,25 s */
const HISTORY = 80
/** zakres kolorów spektrogramu [dB względem pustej strefy] */
const DB_MIN = -3
const DB_MAX = 20

const KINDS: Record<
  ActivityKind,
  { label: string; icon: React.ElementType; tone: string; hint: string }
> = {
  still: {
    label: "bezruch",
    icon: AudioWaveformIcon,
    tone: "text-muted-foreground",
    hint: "zmiany kanału na poziomie pustej strefy",
  },
  slow: {
    label: "ruch powolny",
    icon: HandIcon,
    tone: "text-amber-400",
    hint: "np. poprawianie się w miejscu, powolny gest",
  },
  fast: {
    label: "ruch szybki",
    icon: FootprintsIcon,
    tone: "text-rose-400",
    hint: "np. chód przez strefę",
  },
  periodic: {
    label: "źródło okresowe",
    icon: FanIcon,
    tone: "text-sky-400",
    hint: "wąska linia o stałej częstotliwości (np. wentylator), nie człowiek",
  },
}

export function ActivityCard({
  activity,
  alarm,
  calibrated,
  noData,
}: {
  activity: ActivitySnapshot | undefined
  /** alarm detektora ruchu (do wskazania, że wywołało go źródło okresowe) */
  alarm: boolean
  calibrated: boolean
  noData: boolean
}) {
  const kind = activity?.kind ?? null
  const meta = kind ? KINDS[kind] : null
  const Icon = noData ? WifiOffIcon : (meta?.icon ?? AudioWaveformIcon)
  const moving = kind === "slow" || kind === "fast"
  const line = activity?.line ?? null

  return (
    <Card>
      <CardHeader>
        <CardDescription>Tempo zmian CSI</CardDescription>
        <CardTitle className="flex items-center gap-2 text-xl">
          <Icon
            className={cn(
              "size-5",
              noData
                ? "text-amber-400"
                : (meta?.tone ?? "text-muted-foreground")
            )}
          />
          {noData
            ? "brak danych"
            : !calibrated || !meta
              ? "kalibracja"
              : meta.label}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-3">
        <div className="flex flex-col gap-1.5 font-mono text-xs text-muted-foreground">
          {meta && !noData ? <span>{meta.hint}</span> : null}
          <span>
            tempo{" "}
            {moving && activity?.speedHz != null
              ? `${fmt(activity.speedHz, 1)} Hz ≈ ${fmt(activity.speedMs, 2)} m/s`
              : "—"}
          </span>
          <span>
            wynik {fmt(activity?.score)} / próg 1.00 · bez linii{" "}
            {fmt(activity?.residual)}
          </span>
          <span>
            {line
              ? `linia ${fmt(line.hz, 1)} Hz · ${Math.round(line.prominence)}× ponad tłem · od ${Math.round(line.stableS)} s`
              : "brak stałej linii w widmie"}
          </span>
          {alarm && kind === "periodic" && !noData ? (
            <span className="text-sky-400">
              Alarm ruchu najpewniej od źródła okresowego, nie od człowieka.
            </span>
          ) : null}
        </div>
        <div className="flex flex-col gap-1 md:col-span-2">
          <div className="relative h-32 overflow-hidden rounded-md">
            <Spectrogram activity={activity} />
          </div>
          <p className="text-xs text-muted-foreground">
            Widmo zmian amplitudy (3 składowe PCA), 0–
            {activity?.preview
              ? activity.preview.length * activity.previewStepHz
              : 20}{" "}
            Hz, dB względem pustej strefy · ostatnie 20 s · biała linia = tempo
            (prędkość ścieżki = Hz × 12 cm)
          </p>
        </div>
      </CardContent>
    </Card>
  )
}

/** Spektrogram: oś X = czas, oś Y = częstotliwość zmian (0 Hz na dole); historia kolumn w refie. */
function Spectrogram({ activity }: { activity: ActivitySnapshot | undefined }) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const history = React.useRef<{
    seq: number
    columns: { db: number[]; speedHz: number | null }[]
  }>({ seq: -1, columns: [] })
  const [size, setSize] = React.useState({ width: 0, height: 0 })

  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setSize({ width, height })
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  const seq = activity?.previewSeq ?? -1
  const preview = activity?.preview ?? null
  const speedHz =
    activity?.kind === "slow" || activity?.kind === "fast"
      ? activity.speedHz
      : null
  const stepHz = activity?.previewStepHz ?? 0.5

  React.useEffect(() => {
    const h = history.current
    if (preview && seq !== h.seq) {
      // Kolumna co krok analizatora (0,25 s); pominięte kroki (paczki z portu) powtarzamy, żeby oś czasu się zgadzała.
      const missed = h.seq < 0 || seq < h.seq ? 1 : Math.min(seq - h.seq, 8)
      for (let i = 0; i < missed; i++) h.columns.push({ db: preview, speedHz })
      if (h.columns.length > HISTORY)
        h.columns.splice(0, h.columns.length - HISTORY)
      h.seq = seq
    }
    const canvas = canvasRef.current
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx || !size.width) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(size.width * dpr)
    canvas.height = Math.round(size.height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size.width, size.height)
    drawSpectrogram(ctx, size.width, size.height, h.columns, stepHz)
  }, [seq, preview, speedHz, stepHz, size])

  return <canvas ref={canvasRef} className="h-full w-full" />
}

function drawSpectrogram(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  columns: { db: number[]; speedHz: number | null }[],
  stepHz: number
) {
  ctx.fillStyle = "rgb(10,10,14)"
  ctx.fillRect(0, 0, w, h)
  if (!columns.length) return
  const cells = columns[0].db.length
  const image = new ImageData(HISTORY, cells)
  const offset = HISTORY - columns.length
  columns.forEach((col, x) => {
    col.db.forEach((v, cell) => {
      const [r, g, b] = colormap((v - DB_MIN) / (DB_MAX - DB_MIN))
      // niskie częstotliwości na dole
      const i = ((cells - 1 - cell) * HISTORY + offset + x) * 4
      image.data[i] = r
      image.data[i + 1] = g
      image.data[i + 2] = b
      image.data[i + 3] = 255
    })
  })
  const off = new OffscreenCanvas(HISTORY, cells)
  off.getContext("2d")!.putImageData(image, 0, 0)
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(off, 0, 0, w, h)

  const maxHz = cells * stepHz
  const y = (hz: number) => h - (hz / maxHz) * h
  // siatka co 5 Hz z podpisami
  ctx.strokeStyle = "rgba(255,255,255,0.12)"
  ctx.fillStyle = "rgba(255,255,255,0.55)"
  ctx.font = "10px ui-monospace, monospace"
  ctx.lineWidth = 1
  for (let hz = 5; hz < maxHz; hz += 5) {
    ctx.beginPath()
    ctx.moveTo(0, y(hz))
    ctx.lineTo(w, y(hz))
    ctx.stroke()
    ctx.fillText(`${hz} Hz`, 4, y(hz) - 2)
  }
  // tempo (gdy jest ruch człowieka)
  ctx.strokeStyle = "rgba(255,255,255,0.9)"
  ctx.lineWidth = 1.5
  ctx.beginPath()
  let pen = false
  const colW = w / HISTORY
  columns.forEach((col, i) => {
    if (col.speedHz == null) {
      pen = false
      return
    }
    const px = (offset + i + 0.5) * colW
    const py = y(Math.min(col.speedHz, maxHz))
    if (pen) ctx.lineTo(px, py)
    else ctx.moveTo(px, py)
    pen = true
  })
  ctx.stroke()
}

// Gradient jak w wodospadzie CSI (charts.tsx): tło -> granat -> cyjan -> biel
const STOPS: [number, [number, number, number]][] = [
  [0, [10, 10, 14]],
  [0.35, [20, 40, 90]],
  [0.7, [56, 189, 248]],
  [1, [240, 250, 255]],
]

function colormap(t: number): [number, number, number] {
  const v = Math.max(0, Math.min(1, t))
  for (let i = 1; i < STOPS.length; i++) {
    const [t1, c1] = STOPS[i]
    const [t0, c0] = STOPS[i - 1]
    if (v <= t1) {
      const f = (v - t0) / (t1 - t0)
      return [0, 1, 2].map((k) => Math.round(c0[k] + (c1[k] - c0[k]) * f)) as [
        number,
        number,
        number,
      ]
    }
  }
  return STOPS[STOPS.length - 1][1]
}

function fmt(x: number | null | undefined, digits = 2) {
  return x == null ? "—" : x.toFixed(digits)
}
