"use client"

import * as React from "react"

import { MAP_M } from "@/components/dashboard-3d/layout"
import type { Tick } from "@/lib/csi/engine"
import { SUBCARRIER_COUNT } from "@/lib/csi/parse"
import {
  END_ALONG,
  fromLinkCoords,
  GRID,
  linkCoords,
  linkSensitivity,
} from "@/lib/csi/zone"

// Symulacja dla /3d?sim (albo /3d?sim=14: od 14. sekundy scenariusza): syntetyczne paczki w kształcie Tick (10/s), żeby obejrzeć i dopracować scenę bez płytek.
// To nie są pomiary: UI pokazuje plakietkę „symulacja”, a liczby niżej są tylko wiarygodne co do rzędu wielkości.
// Scenariusz (44 s w pętli): pusto → wejście z lewej na środek linii (ruch) → stanie na linii (obecność) →
// przejście do nadajnika → stanie przy nadajniku (końce łącza nie do odróżnienia, sylwetka-lustro przy odbiorniku) →
// wyjście w prawo → pusto.

const PATH = [
  { t: 0, x: -0.12, y: 0.42 },
  { t: 5, x: -0.12, y: 0.42 },
  { t: 11, x: 0.48, y: 0.5 },
  { t: 19, x: 0.48, y: 0.5 },
  { t: 23.5, x: 0.55, y: 0.78 },
  { t: 31, x: 0.55, y: 0.78 },
  { t: 37, x: 1.12, y: 0.3 },
  { t: 44, x: 1.12, y: 0.3 },
]
const LOOP_S = PATH[PATH.length - 1].t
const TICK_S = 0.1
const FRAMES_PER_TICK = 5

const BASELINE = Array.from(
  { length: SUBCARRIER_COUNT },
  (_, k) =>
    1 + 0.25 * Math.sin(((2 * Math.PI * k) / SUBCARRIER_COUNT) * 1.3 + 0.4)
)

function positionAt(time: number) {
  const t = time % LOOP_S
  const i = PATH.findIndex((p, j) => j > 0 && t <= p.t)
  const a = PATH[i - 1]
  const b = PATH[i]
  const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0
  const e = f * f * (3 - 2 * f)
  return { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e }
}

const noise = (scale: number) => (Math.random() - 0.5) * 2 * scale

export class SimSource {
  private time: number
  private motion = 0.2
  private presence = 0.25
  private alarm = false
  private present = false
  private estimate = { x: 0.5, y: 0.5 }
  private activeFor = 0
  private quietFor = 0
  private intrusion = false

  /** `start`: od której sekundy scenariusza zacząć (np. 14 = osoba stoi na środku linii) */
  constructor(start = 0) {
    this.time = start
  }

  next(): Tick {
    this.time += TICK_S
    const pos = positionAt(this.time)
    const before = positionAt(this.time - TICK_S)
    const speed =
      (Math.hypot(pos.x - before.x, pos.y - before.y) / TICK_S) * MAP_M
    const inside = pos.x >= 0 && pos.x <= 1 && pos.y >= 0 && pos.y <= 1
    const walking = inside && speed > 0.08
    const sens = inside ? linkSensitivity(pos.x, pos.y) : 0

    this.motion +=
      ((walking ? 1.3 + 1.2 * sens : 0.18) + noise(0.08) - this.motion) * 0.4
    this.alarm = this.alarm ? this.motion > 0.8 : this.motion > 1
    this.presence +=
      ((inside ? 1.3 + 1.8 * sens : 0.25) + noise(0.06) - this.presence) * 0.3
    this.present = this.present ? this.presence > 0.75 : this.presence > 1

    const occupied = this.alarm || this.present
    this.activeFor = occupied ? this.activeFor + TICK_S : 0
    this.quietFor = occupied ? 0 : this.quietFor + TICK_S
    if (this.activeFor >= 1) this.intrusion = true
    if (this.quietFor >= 3) this.intrusion = false

    // filtr pozycji jak track.ts: estymata dogania prawdziwe miejsce z opóźnieniem
    if (inside) {
      this.estimate.x += (pos.x - this.estimate.x) * 0.3 + noise(0.004)
      this.estimate.y += (pos.y - this.estimate.y) * 0.3 + noise(0.004)
    }
    const { along } = linkCoords(this.estimate.x, this.estimate.y)
    const nearEnd = along < END_ALONG || along > 1 - END_ALONG
    const heatmap = inside ? heat(this.estimate, nearEnd) : preview()
    const confidence = !inside ? 0.05 : nearEnd ? 0.3 : walking ? 0.24 : 0.42

    const frames = Array.from({ length: FRAMES_PER_TICK }, (_, f) =>
      BASELINE.map((b, k) => {
        const shape = inside
          ? 0.12 * sens * Math.sin(k * 0.37 + pos.x * 7 + pos.y * 5)
          : 0
        const move = walking
          ? 0.08 * Math.sin(k * 0.23 + (this.time + f * 0.02) * 9)
          : 0
        return round3(b * (1 + noise(0.008) + shape + move))
      })
    )

    return {
      status: {
        port: "symulacja",
        connected: true,
        error: null,
        txMac: "SIM",
        calibrating: false,
        calibrated: true,
        calibration: null,
        warning: null,
        session: {
          active: false,
          id: null,
          dir: null,
          bytes: 0,
          startedAtMs: null,
          elapsedS: 0,
        },
      },
      stats: {
        rate: 50 + Math.round(noise(1)),
        foreignRate: 0,
        foreignTotal: 0,
        rejectedRate: 0,
        retryRate: 0,
        rejectedTotal: 0,
        types: { HT40: 50 },
        rssi: Math.round(-52 - 3 * sens + noise(1)),
        noiseFloor: -96,
        channel: 13,
        lost: 0,
        maxGapMs: 22,
        foreignDropped: 0,
        foreignDroppedRate: 0,
      },
      decision: {
        state: this.intrusion ? "INTRUSION" : "CLEAR",
        reason: this.intrusion ? (this.alarm ? "motion" : "presence") : null,
        armed: true,
      },
      motion: {
        score: round3(this.motion),
        alarm: this.alarm,
        channels: {
          amp: round3(this.motion),
          rssi: round3(this.motion * 0.6),
          phase: round3(this.motion * 0.8),
        },
      },
      presence: {
        score: round3(this.presence),
        present: this.present,
        channels: {
          shape: round3(this.presence),
          rssi: round3(this.presence * 0.4),
          micro: round3(this.presence * 0.7),
          anchor: null,
          rate: null,
        },
        estimate: {
          ...(inside ? this.estimate : { x: 0.5, y: 0.5 }),
          confidence,
          heatmap,
          ends: ends(heatmap),
          ambiguous: { ends: inside && nearEnd, sides: false },
        },
        curve: [],
        route: null,
        routeResults: [],
        anchors: [],
        learning: null,
      },
      activity: {
        kind: walking ? "fast" : "still",
        score: round3(this.motion),
        residual: round3(this.motion),
        speedHz: walking ? round3(speed / 0.121) : null,
        speedMs: walking ? round3(speed) : null,
        line: null,
        preview: null,
        previewSeq: 0,
        previewStepHz: 0.5,
      },
      frames,
      scores: frames.map(() => round3(this.motion)),
      presenceScores: frames.map(() => round3(this.presence)),
      baseline: BASELINE.map(round3),
    }
  }
}

/** Plama wokół estymaty, a przy końcu łącza druga przy lustrzanym końcu (jedno łącze ich nie odróżnia). */
function heat(p: { x: number; y: number }, mirrored: boolean) {
  const { along, across } = linkCoords(p.x, p.y)
  const mirror = fromLinkCoords(1 - along, across)
  return normalize(
    cells((x, y) => {
      const a = gauss(x - p.x, y - p.y, 0.08)
      return mirrored ? a + 0.85 * gauss(x - mirror.x, y - mirror.y, 0.08) : a
    })
  )
}

/** Podgląd modelu przy pustej strefie: symetryczny pas wzdłuż łącza (jak bez nauczonych punktów). */
function preview() {
  return normalize(cells((x, y) => linkSensitivity(x, y) ** 4))
}

function cells(f: (x: number, y: number) => number) {
  return Array.from({ length: GRID * GRID }, (_, i) =>
    f(((i % GRID) + 0.5) / GRID, (Math.floor(i / GRID) + 0.5) / GRID)
  )
}

function normalize(values: number[]) {
  const max = Math.max(...values)
  return values.map((v) => Math.round((v / max) * 100) / 100)
}

function ends(heatmap: number[]) {
  let tx = 0
  let mid = 0
  let rx = 0
  heatmap.forEach((v, i) => {
    const { along } = linkCoords(
      ((i % GRID) + 0.5) / GRID,
      (Math.floor(i / GRID) + 0.5) / GRID
    )
    if (along < END_ALONG) tx += v
    else if (along > 1 - END_ALONG) rx += v
    else mid += v
  })
  const sum = tx + mid + rx || 1
  return { tx: tx / sum, mid: mid / sum, rx: rx / sum }
}

function gauss(dx: number, dy: number, sigma: number) {
  return Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma))
}

function round3(x: number) {
  return Math.round(x * 1000) / 1000
}

/** Paczka symulacji co 100 ms (jak silnik). */
export function useSimStream(start: number) {
  const [tick, setTick] = React.useState<Tick | null>(null)
  React.useEffect(() => {
    const sim = new SimSource(start)
    const id = setInterval(() => setTick(sim.next()), TICK_S * 1000)
    return () => clearInterval(id)
  }, [start])
  return tick
}
