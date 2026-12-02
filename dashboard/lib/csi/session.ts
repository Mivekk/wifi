// Nagrywanie sesji pomiarowej (RnD-plan3, sekcja 6): zapis ciągły, niezależny od 10-minutowej czarnej skrzynki.
//
// data/sessions/<RRRR-MM-DD_GGMM>_<EXP>_<etykieta>/
//   csi.log(.gz)  host_ms,<surowa linia z portu>; także znaczniki silnika: `#TICK` (chwila decyzji, co 100 ms)
//                 i `#EVENT {...}` (kalibracja, uzbrojenie, etykiety). Dzięki nim replay.ts odtwarza dokładnie
//                 tę samą kolejność ramek, kalibracji i ticków co na żywo.
//   events.csv    host_ms,esp_us,type,data_json   (etykiety i przejścia stanu)
//   stats.csv     co tick silnika (100 ms), kolumny STATS_COLUMNS
//   meta.json     konfiguracja, progi, commit, skany kanałów
//   scan-<n>.txt  skany kanałów (nmcli)
//
// Zapis strumieniowy z buforem opróżnianym co sekundę; po stop() csi.log jest kompresowany do csi.log.gz.

import { execFileSync } from "node:child_process"
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  unlinkSync,
  writeFileSync,
  type WriteStream,
} from "node:fs"
import path from "node:path"
import { pipeline } from "node:stream/promises"
import { createGzip } from "node:zlib"

export const STATS_COLUMNS = [
  "host_ms",
  "esp_us",
  "decision",
  "reason",
  "armed",
  "motion_alarm",
  "motion_score",
  "presence_score",
  "ch_shape",
  "ch_rssi",
  "ch_micro",
  "anomaly",
  "p_present",
  "p_moving",
  "model_id",
  "rate",
  "lost",
  "max_gap_ms",
  "retry",
  "rejected",
  "foreign_dropped",
  "rssi",
  "noise",
] as const

export type StatsRow = Record<
  (typeof STATS_COLUMNS)[number],
  string | number | boolean | null
>

/** Znacznik chwili decyzji w csi.log. */
export const TICK_MARK = "#TICK"
export const EVENT_MARK = "#EVENT "

const FLUSH_MS = 1000

export type SessionStatus = {
  active: boolean
  id: string | null
  dir: string | null
  bytes: number
  startedAtMs: number | null
  /** czas nagrania w sekundach */
  elapsedS: number
}

export class SessionRecorder {
  readonly id: string
  readonly dir: string
  readonly startedAtMs: number
  bytes = 0
  private meta: Record<string, unknown>
  private streams: Record<"csi" | "events" | "stats", WriteStream>
  private buffers: Record<"csi" | "events" | "stats", string[]> = {
    csi: [],
    events: [],
    stats: [],
  }
  private timer: ReturnType<typeof setInterval>
  private scans = 0

  constructor(
    root: string,
    opts: {
      exp: string
      label: string
      now: number
      meta: Record<string, unknown>
    }
  ) {
    this.startedAtMs = opts.now
    this.id = [stamp(opts.now), slug(opts.exp) || "EXP", slug(opts.label)]
      .filter(Boolean)
      .join("_")
    this.dir = path.join(root, this.id)
    mkdirSync(this.dir, { recursive: true })
    this.meta = {
      id: this.id,
      exp: opts.exp,
      label: opts.label,
      started_at: new Date(opts.now).toISOString(),
      started_at_ms: opts.now,
      git: gitInfo(),
      scans: [],
      ...opts.meta,
    }
    this.writeMeta()
    const open = (name: string) =>
      createWriteStream(path.join(this.dir, name), { flags: "w" })
    this.streams = {
      csi: open("csi.log"),
      events: open("events.csv"),
      stats: open("stats.csv"),
    }
    this.buffers.events.push("host_ms,esp_us,type,data_json\n")
    this.buffers.stats.push(STATS_COLUMNS.join(",") + "\n")
    this.timer = setInterval(() => this.flush(), FLUSH_MS)
  }

  status(now: number): SessionStatus {
    return {
      active: true,
      id: this.id,
      dir: this.dir,
      bytes: this.bytes,
      startedAtMs: this.startedAtMs,
      elapsedS: Math.max(0, Math.round((now - this.startedAtMs) / 1000)),
    }
  }

  /** Surowa linia z portu (także odrzucone i logi) albo znacznik silnika. */
  line(hostMs: number, text: string) {
    this.push("csi", `${hostMs},${text}\n`)
  }

  /** Zdarzenie (etykieta albo przejście stanu): events.csv i znacznik w csi.log. */
  event(
    hostMs: number,
    espUs: number | null,
    type: string,
    data: Record<string, unknown> = {}
  ) {
    const json = JSON.stringify(data)
    this.push(
      "events",
      `${hostMs},${espUs ?? ""},${type},"${json.replace(/"/g, '""')}"\n`
    )
    this.line(
      hostMs,
      `${EVENT_MARK}${JSON.stringify({ t: hostMs, esp: espUs, event: type, ...data })}`
    )
  }

  tick(row: StatsRow) {
    this.push(
      "stats",
      STATS_COLUMNS.map((c) => formatCell(row[c])).join(",") + "\n"
    )
  }

  /** Dopisuje pola do meta.json (np. progi po kalibracji, skany). */
  updateMeta(patch: Record<string, unknown>) {
    Object.assign(this.meta, patch)
    this.writeMeta()
  }

  /** Zapisuje wynik skanu kanałów jako scan-<n>.txt; zwraca nazwę pliku. */
  saveScan(text: string, hostMs: number, note?: string) {
    const name = `scan-${++this.scans}.txt`
    writeFileSync(path.join(this.dir, name), text)
    const scans = this.meta.scans as unknown[]
    scans.push({ file: name, host_ms: hostMs, note: note ?? null })
    this.writeMeta()
    return name
  }

  async stop(now: number) {
    clearInterval(this.timer)
    this.flush()
    this.updateMeta({
      stopped_at: new Date(now).toISOString(),
      stopped_at_ms: now,
      duration_s: Math.round((now - this.startedAtMs) / 1000),
    })
    await Promise.all(
      Object.values(this.streams).map(
        (s) => new Promise<void>((resolve) => s.end(resolve))
      )
    )
    const raw = path.join(this.dir, "csi.log")
    await pipeline(
      createReadStream(raw),
      createGzip(),
      createWriteStream(`${raw}.gz`)
    )
    unlinkSync(raw)
    return { id: this.id, dir: this.dir }
  }

  private push(kind: keyof SessionRecorder["buffers"], text: string) {
    this.buffers[kind].push(text)
    this.bytes += text.length
  }

  private flush() {
    for (const kind of ["csi", "events", "stats"] as const) {
      const buf = this.buffers[kind]
      if (!buf.length) continue
      this.streams[kind].write(buf.join(""))
      this.buffers[kind] = []
    }
  }

  private writeMeta() {
    writeFileSync(
      path.join(this.dir, "meta.json"),
      JSON.stringify(this.meta, null, 2) + "\n"
    )
  }
}

function formatCell(v: string | number | boolean | null) {
  if (v === null || v === undefined) return ""
  if (typeof v === "boolean") return v ? "1" : "0"
  if (typeof v === "number")
    return Number.isInteger(v) ? String(v) : v.toFixed(4)
  return v
}

/** RRRR-MM-DD_GGMM w czasie lokalnym. */
function stamp(ms: number) {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`
}

function slug(s: string) {
  return s
    .normalize("NFKD")
    .replace(/[^\w-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
}

function gitInfo() {
  const run = (...args: string[]) => {
    try {
      return execFileSync("git", args, { encoding: "utf8" }).trim()
    } catch {
      return null
    }
  }
  const status = run("status", "--porcelain")
  return {
    commit: run("rev-parse", "HEAD"),
    branch: run("rev-parse", "--abbrev-ref", "HEAD"),
    dirty: status === null ? null : status.length > 0,
    changed_files:
      status === null ? null : status.split("\n").filter(Boolean).length,
  }
}
