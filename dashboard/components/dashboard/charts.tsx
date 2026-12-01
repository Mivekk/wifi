"use client"

import * as React from "react"

import type { CsiHistory } from "@/hooks/use-csi-stream"
import { FRAME_HISTORY, SCORE_HISTORY } from "@/hooks/use-csi-stream"

const COLORS = {
  grid: "rgba(255,255,255,0.06)",
  line: "#38bdf8",
  baseline: "rgba(255,255,255,0.35)",
}

/** Kolory serii: linia w normie i po przekroczeniu progu (ruch = czerwony alarm, obecność = bursztyn). */
const SERIES = {
  scores: {
    line: "#38bdf8",
    fill: "rgba(56,189,248,0.12)",
    hot: "#f43f5e",
    hotFill: "rgba(244,63,94,0.15)",
  },
  presence: {
    line: "#a78bfa",
    fill: "rgba(167,139,250,0.12)",
    hot: "#f59e0b",
    hotFill: "rgba(245,158,11,0.15)",
  },
}

export type Draw = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
) => void

/** Canvas dopasowany do kontenera i gęstości pikseli; `draw` wołane przy każdej zmianie `version`. */
export function AutoCanvas({
  draw,
  version,
  className,
}: {
  draw: Draw
  version: unknown
  className?: string
}) {
  const ref = React.useRef<HTMLCanvasElement>(null)
  const [size, setSize] = React.useState({ width: 0, height: 0 })

  React.useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setSize({ width, height })
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  React.useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx || !size.width) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(size.width * dpr)
    canvas.height = Math.round(size.height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size.width, size.height)
    draw(ctx, size.width, size.height)
  }, [draw, version, size])

  return <canvas ref={ref} className={className ?? "h-full w-full"} />
}

/** Wynik (ruchu albo obecności) w czasie; linia przerywana = próg (1,0 po kalibracji). */
export function ScoreChart({
  history,
  series,
  version,
  calibrated,
}: {
  history: React.RefObject<CsiHistory>
  series: keyof typeof SERIES
  version: unknown
  calibrated: boolean
}) {
  const colors = SERIES[series]
  const draw: Draw = (ctx, w, h) => {
    const scores = history.current[series]
    const max =
      Math.max(calibrated ? 2 : 0.05, ...scores.slice(-SCORE_HISTORY)) * 1.1
    const y = (v: number) => h - (v / max) * h
    const x = (i: number) =>
      w - (scores.length - 1 - i) * (w / (SCORE_HISTORY - 1))

    ctx.strokeStyle = COLORS.grid
    ctx.lineWidth = 1
    for (let i = 1; i < 4; i++) {
      ctx.beginPath()
      ctx.moveTo(0, (h / 4) * i)
      ctx.lineTo(w, (h / 4) * i)
      ctx.stroke()
    }

    if (calibrated) {
      ctx.setLineDash([4, 4])
      ctx.strokeStyle = colors.hot
      ctx.globalAlpha = 0.6
      ctx.beginPath()
      ctx.moveTo(0, y(1))
      ctx.lineTo(w, y(1))
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalAlpha = 1
    }
    if (scores.length < 2) return

    const path = new Path2D()
    scores.forEach((v, i) =>
      i ? path.lineTo(x(i), y(v)) : path.moveTo(x(i), y(v))
    )
    const fill = new Path2D(path)
    fill.lineTo(x(scores.length - 1), h)
    fill.lineTo(x(0), h)
    fill.closePath()

    const hot = calibrated && scores[scores.length - 1] > 1
    ctx.fillStyle = hot ? colors.hotFill : colors.fill
    ctx.fill(fill)
    ctx.strokeStyle = hot ? colors.hot : colors.line
    ctx.lineWidth = 1.5
    ctx.stroke(path)
  }
  return <AutoCanvas draw={draw} version={version} />
}

/** Wodospad: oś X = czas, oś Y = podnośne; jasność = znormalizowana amplituda. */
export function Waterfall({
  history,
  version,
}: {
  history: React.RefObject<CsiHistory>
  version: unknown
}) {
  const draw: Draw = (ctx, w, h) => {
    const frames = history.current.frames
    if (!frames.length) return
    const rows = frames[0].length
    const image = new ImageData(FRAME_HISTORY, rows)
    const offset = FRAME_HISTORY - frames.length
    frames.forEach((frame, col) => {
      frame.forEach((v, row) => {
        const [r, g, b] = colormap(Math.min(1, v / 2))
        // wyższe częstotliwości na górze
        const i = ((rows - 1 - row) * FRAME_HISTORY + offset + col) * 4
        image.data[i] = r
        image.data[i + 1] = g
        image.data[i + 2] = b
        image.data[i + 3] = 255
      })
    })
    const off = new OffscreenCanvas(FRAME_HISTORY, rows)
    off.getContext("2d")!.putImageData(image, 0, 0)
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(off, 0, 0, w, h)
  }
  return <AutoCanvas draw={draw} version={version} />
}

/** Bieżący profil amplitudy na podnośnych na tle profilu z kalibracji (pusta strefa). */
export function Spectrum({
  history,
  baseline,
  version,
}: {
  history: React.RefObject<CsiHistory>
  baseline: number[] | null
  version: unknown
}) {
  const draw: Draw = (ctx, w, h) => {
    const frames = history.current.frames
    const current = frames[frames.length - 1]
    if (!current) return
    const max = 2
    const x = (i: number) => (i / (current.length - 1)) * w
    const y = (v: number) => h - (Math.min(v, max) / max) * h

    ctx.strokeStyle = COLORS.grid
    ctx.beginPath()
    ctx.moveTo(w / 2, 0)
    ctx.lineTo(w / 2, h)
    ctx.stroke()

    const line = (values: number[], color: string, dash: number[] = []) => {
      ctx.setLineDash(dash)
      ctx.strokeStyle = color
      ctx.lineWidth = 1.5
      ctx.beginPath()
      values.forEach((v, i) =>
        i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))
      )
      ctx.stroke()
      ctx.setLineDash([])
    }
    if (baseline) line(baseline, COLORS.baseline, [3, 3])
    line(current, COLORS.line)
  }
  return <AutoCanvas draw={draw} version={version} />
}

// Gradient: tło -> granat -> cyjan -> biel
const STOPS: [number, [number, number, number]][] = [
  [0, [10, 10, 14]],
  [0.35, [20, 40, 90]],
  [0.7, [56, 189, 248]],
  [1, [240, 250, 255]],
]

function colormap(t: number): [number, number, number] {
  for (let i = 1; i < STOPS.length; i++) {
    const [t1, c1] = STOPS[i]
    const [t0, c0] = STOPS[i - 1]
    if (t <= t1) {
      const f = (t - t0) / (t1 - t0)
      return [0, 1, 2].map((k) => Math.round(c0[k] + (c1[k] - c0[k]) * f)) as [
        number,
        number,
        number,
      ]
    }
  }
  return STOPS[STOPS.length - 1][1]
}
