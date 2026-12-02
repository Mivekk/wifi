// Odtwarzanie sesji nagranej przez session.ts tym samym potokiem co na żywo (pipeline.ts).
//
// clock: "host" podaje detektorom czas hosta z csi.log, czyli dokładnie to, co dostały na żywo; decyzja zapada
//   w miejscach znaczników #TICK, a kalibracja w miejscach zdarzeń `calibration`. Wynik musi być identyczny
//   z stats.csv, więc to sprawdza samo nagrywanie.
// clock: "esp" używa zegara odbiornika (local_timestamp, sklejonego po przekręceniu 2^32 µs i po restartach);
//   ticki i zdarzenia dostają czas ESP ostatniej ramki + czas hosta, który od niej upłynął. Różnica „host” vs „esp”
//   to luka między zegarem hosta (silnik) a „czystym” czasem nadajnika (B1 w docs/code-audit.md).
// calibration: "live" kalibruje w chwilach zdarzeń `calibration` z sesji; "label" na początku odcinka
//   `calibration_empty_start` (CALIBRATION_MS), jak w analizie offline.

import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { gunzipSync } from "node:zlib"

import type { DecisionOptions, DecisionReason, DecisionState } from "./decision"
import { parseCsiLine } from "./parse"
import { createPipeline } from "./pipeline"
import { EVENT_MARK, TICK_MARK } from "./session"
import { CALIBRATION_MS } from "./timing"

export type SessionEvent = {
  hostMs: number
  espUs: number | null
  type: string
  data: Record<string, unknown>
}

/** Wiersz serii co tick (stats.csv albo wynik odtworzenia). */
export type SeriesRow = {
  hostMs: number
  decision: DecisionState
  reason: DecisionReason | null
  armed: boolean
  motionAlarm: boolean
  motionScore: number | null
  presenceScore: number | null
  rate: number
  lost: number
  maxGapMs: number
  foreignDropped: number
  rssi: number | null
}

export type Session = {
  dir: string
  id: string
  meta: Record<string, unknown>
  /** surowe linie csi.log: czas hosta i tekst */
  lines: { hostMs: number; text: string }[]
  events: SessionEvent[]
  /** seria zapisana na żywo */
  stats: SeriesRow[]
}

export function loadSession(dir: string): Session {
  const meta = JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8"))
  const gz = path.join(dir, "csi.log.gz")
  const csi = existsSync(gz)
    ? gunzipSync(readFileSync(gz)).toString("utf8")
    : readFileSync(path.join(dir, "csi.log"), "utf8")
  const lines: Session["lines"] = []
  for (const l of csi.split("\n")) {
    const c = l.indexOf(",")
    if (c < 0) continue
    lines.push({ hostMs: Number(l.slice(0, c)), text: l.slice(c + 1) })
  }
  return {
    dir,
    id: String(meta.id ?? path.basename(dir)),
    meta,
    lines,
    events: parseEvents(readFileSync(path.join(dir, "events.csv"), "utf8")),
    stats: parseStats(readFileSync(path.join(dir, "stats.csv"), "utf8")),
  }
}

function parseEvents(text: string): SessionEvent[] {
  const out: SessionEvent[] = []
  for (const line of text.split("\n").slice(1)) {
    if (!line) continue
    // host_ms,esp_us,type,"data_json" (json ostatni, z podwojonymi cudzysłowami)
    const [host, esp, type] = line.split(",", 3)
    const rest = line.slice(host.length + esp.length + type.length + 3)
    const json = rest.startsWith('"')
      ? rest.slice(1, -1).replace(/""/g, '"')
      : rest
    out.push({
      hostMs: Number(host),
      espUs: esp === "" ? null : Number(esp),
      type,
      data: json ? JSON.parse(json) : {},
    })
  }
  return out
}

function parseStats(text: string): SeriesRow[] {
  const [header, ...rows] = text.split("\n")
  const cols = header.split(",")
  const idx = (name: string) => cols.indexOf(name)
  const num = (v: string) => (v === "" ? null : Number(v))
  return rows
    .filter(Boolean)
    .map((r) => r.split(","))
    .map((f) => ({
      hostMs: Number(f[idx("host_ms")]),
      decision: f[idx("decision")] as DecisionState,
      reason: (f[idx("reason")] || null) as DecisionReason | null,
      armed: f[idx("armed")] === "1",
      motionAlarm: f[idx("motion_alarm")] === "1",
      motionScore: num(f[idx("motion_score")]),
      presenceScore: num(f[idx("presence_score")]),
      rate: Number(f[idx("rate")]),
      lost: Number(f[idx("lost")]),
      maxGapMs: Number(f[idx("max_gap_ms")]),
      foreignDropped: Number(f[idx("foreign_dropped")]),
      rssi: num(f[idx("rssi")]),
    }))
}

const FOREIGN_DROPPED = /^CSI_FOREIGN_DROPPED,(\d+)$/

export type ReplayOptions = {
  clock: "host" | "esp"
  calibration: "live" | "label"
  decision?: Partial<DecisionOptions>
}

/** Odtwarza sesję przez potok; zwraca serię w chwilach ticków (czas hosta z csi.log). */
export function runPipeline(
  session: Session,
  options: ReplayOptions
): SeriesRow[] {
  const pipeline = (session.meta.pipeline ?? {}) as {
    rate?: number
    txMac?: string | null
  }
  const pipe = createPipeline({
    rate: Number(pipeline.rate ?? session.meta.csi_rate ?? 50),
    txMac: pipeline.txMac ?? undefined,
    decision: options.decision,
  })
  const out: SeriesRow[] = []
  let armed = true
  let foreignRaw: number | null = null
  let foreignDropped = 0
  let last: { rssi: number } | null = null
  // zegar ESP: sklejony czas ostatniej ramki (ms) i czas hosta, w którym przyszła
  let espOffset = 0
  let espPrev: number | null = null
  let espMs: number | null = null
  let espHost = 0

  for (const { hostMs, text } of session.lines) {
    if (text === TICK_MARK) {
      const now = clockAt(hostMs)
      const d = pipe.decide(now, armed)
      const link = pipe.link.window(now)
      out.push({
        hostMs,
        decision: d.decision,
        reason: d.reason,
        armed,
        motionAlarm: pipe.motion.alarm,
        motionScore: pipe.motion.score,
        presenceScore: pipe.presence.score,
        rate: link.rate,
        lost: link.lost,
        maxGapMs: link.maxGapMs,
        foreignDropped,
        rssi: last?.rssi ?? null,
      })
      continue
    }
    if (text.startsWith(EVENT_MARK)) {
      const e = JSON.parse(text.slice(EVENT_MARK.length))
      if (e.event === "arm") armed = true
      if (e.event === "disarm") armed = false
      const calibrate =
        options.calibration === "live"
          ? e.event === "calibration"
          : e.event === "calibration_empty_start"
      if (calibrate)
        pipe.calibrate(
          clockAt(hostMs),
          options.calibration === "live"
            ? Number(e.ms ?? CALIBRATION_MS)
            : CALIBRATION_MS
        )
      continue
    }
    const dropped = FOREIGN_DROPPED.exec(text)
    if (dropped) {
      const v = Number(dropped[1])
      if (foreignRaw !== null)
        foreignDropped += v >= foreignRaw ? v - foreignRaw : v
      foreignRaw = v
      continue
    }
    const frame = parseCsiLine(text)
    if (!frame) continue
    // zegar odbiornika jest wspólny dla wszystkich ramek (także obcych)
    const esp = frame.localTimestamp
    if (espPrev !== null && esp < espPrev) {
      espOffset +=
        espPrev > 2 ** 32 - 10_000_000 && esp < 10_000_000 ? 2 ** 32 : espPrev
    }
    espPrev = esp
    espMs = (esp + espOffset) / 1000
    espHost = hostMs
    const { verdict } = pipe.push(frame, clockAt(hostMs))
    if (verdict === "accepted") last = frame
  }
  return out

  function clockAt(hostMs: number) {
    if (options.clock === "host" || espMs === null) return hostMs
    return espMs + (hostMs - espHost)
  }
}
