import { createWriteStream, mkdirSync, type WriteStream } from "node:fs"
import path from "node:path"

import { ReadlineParser, SerialPort } from "serialport"

import { median, MotionDetector } from "./detector"
import { FrameFilter } from "./filter"
import { frameType, parseCsiLine, type CsiFrame } from "./parse"
import {
  CALIBRATION_LABEL,
  protocolPosition,
  TEST_PROTOCOL,
  TRANSITION_LABEL,
} from "./protocol"

// Silnik CSI: jeden na proces serwera. Czyta port odbiornika, filtruje ramki, przepuszcza je przez detektor,
// prowadzi test z instrukcjami (z nagrywaniem do data/recordings) i co TICK_MS rozsyła paczkę do przeglądarek.
// Uwaga: singleton przeżywa przeładowania w `next dev`, więc zmiany w lib/csi wymagają restartu serwera.

const PORT = process.env.CSI_PORT ?? "/dev/ttyUSB0"
const BAUD = Number(process.env.CSI_BAUD ?? 921600)
/** MAC nadajnika; jeśli brak, filtr zablokuje się na pierwszym nadawcy, od którego przyjdzie 20 ramek */
const FIXED_TX_MAC = process.env.CSI_TX_MAC?.toUpperCase()
const REPO_ROOT = path.resolve(process.cwd(), "..")
const DATA_DIR =
  process.env.CSI_DATA_DIR ?? path.join(REPO_ROOT, "data", "recordings")

const TICK_MS = 100
const RECONNECT_MS = 2000

export type EngineStatus = {
  port: string
  connected: boolean
  error: string | null
  txMac: string | null
  calibrating: boolean
  calibrated: boolean
}

export type TestResult = {
  label: string
  title: string
  /** % ramek z alarmem w fazie pomiaru: dla stref z ruchem wykrywalność, dla pustej strefy fałszywe alarmy */
  alarmPct: number
  medianScore: number | null
  /** liczba włączeń alarmu w fazie pomiaru */
  alarmEvents: number
  /** ms od sygnału rozpoczęcia kroku do pierwszego alarmu (ruch) albo do wygaszenia alarmu (pusta strefa) */
  reactionMs: number | null
}

export type TestStatus = {
  running: boolean
  index: number
  total: number
  title: string | null
  instruction: string | null
  settling: boolean
  remainingS: number
  file: string | null
  results: TestResult[] | null
  aborted: boolean
}

export type Tick = {
  status: EngineStatus
  stats: {
    rate: number
    foreignRate: number
    /** ramki/s od naszego nadajnika według typu (HT40, legacy20, ...) */
    types: Record<string, number>
    foreignTotal: number
    rssi: number | null
    noiseFloor: number | null
    channel: number | null
  }
  motion: {
    score: number | null
    alarm: boolean
    channels: { amp: number | null; rssi: number | null }
  }
  /** znormalizowane amplitudy ramek odebranych od ostatniego ticku */
  frames: number[][]
  /** wynik ruchu dla tych samych ramek */
  scores: number[]
  baseline: number[] | null
  test: TestStatus
}

type Listener = (tick: Tick) => void

type StepAccumulator = {
  frames: number
  alarmFrames: number
  scores: number[]
  alarmEvents: number
  reactionMs: number | null
}

type TestRun = {
  startedAt: number
  file: string
  stream: WriteStream
  steps: StepAccumulator[]
  calibrationStarted: boolean
  wasAlarm: boolean
}

class CsiEngine {
  private port: SerialPort | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private listeners = new Set<Listener>()
  private status = { connected: false, error: null as string | null }

  // Wszystkie typy ramek naszego nadajnika: detektor sam odejmuje profil typu (perTypeMean).
  private filter = new FrameFilter(FIXED_TX_MAC, true)
  private detector = new MotionDetector()
  private last: CsiFrame | null = null
  private pendingFrames: number[][] = []
  private pendingScores: number[] = []
  private ownTimes: number[] = []
  private foreignTimes: number[] = []
  private ownTypes: { t: number; type: string }[] = []
  private foreignTotal = 0

  private test: TestRun | null = null
  private lastTest: Pick<TestStatus, "file" | "results" | "aborted"> = {
    file: null,
    results: null,
    aborted: false,
  }

  constructor() {
    this.connect()
    setInterval(() => this.flush(), TICK_MS)
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** Nagrywa pustą strefę i wyznacza próg alarmu. */
  calibrate() {
    this.detector.calibrate(Date.now())
  }

  startTest() {
    if (this.test) return
    mkdirSync(DATA_DIR, { recursive: true })
    const startedAt = Date.now()
    const file = path.join(
      DATA_DIR,
      `${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}.jsonl`
    )
    const stream = createWriteStream(file, { flags: "wx" })
    stream.write(
      JSON.stringify({
        type: "meta",
        startedAt,
        port: PORT,
        txMac: this.filter.txMac,
        protocol: TEST_PROTOCOL,
        detector: this.detector.options,
      }) + "\n"
    )
    this.test = {
      startedAt,
      file,
      stream,
      steps: TEST_PROTOCOL.map(() => ({
        frames: 0,
        alarmFrames: 0,
        scores: [],
        alarmEvents: 0,
        reactionMs: null,
      })),
      calibrationStarted: false,
      wasAlarm: this.detector.alarm,
    }
    this.lastTest = { file: null, results: null, aborted: false }
  }

  stopTest() {
    if (this.test) this.finishTest(true)
  }

  private connect() {
    const port = new SerialPort({ path: PORT, baudRate: BAUD, autoOpen: false })
    this.port = port
    const parser = port.pipe(new ReadlineParser({ delimiter: "\n" }))
    // Zdarzenia ze starego, porzuconego portu są ignorowane.
    parser.on(
      "data",
      (line: string) => this.port === port && this.onLine(line.trim())
    )
    port.on("close", () => this.port === port && this.retry("port zamknięty"))
    port.on("error", (err) => this.port === port && this.retry(err.message))
    port.open((err) => {
      if (this.port !== port) return
      if (err) return this.retry(err.message)
      this.status.connected = true
      this.status.error = null
      // Kalibracja startowa: zakładamy, że pomieszczenie jest wtedy puste.
      if (!this.detector.calibrated) this.calibrate()
    })
  }

  // Dock USB potrafi zgubić płytkę, więc po błędzie próbujemy ponownie zamiast się poddać.
  private retry(reason: string) {
    this.status.connected = false
    this.status.error = reason
    if (this.reconnectTimer) return
    const old = this.port
    this.port = null
    if (old?.isOpen) old.close(() => {})
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, RECONNECT_MS)
  }

  private onLine(line: string) {
    const frame = parseCsiLine(line)
    if (!frame) return
    const now = Date.now()
    const position = this.test ? this.currentPosition(now) : null
    if (this.test && position) {
      this.test.stream.write(
        JSON.stringify({ t: now, ...position, line }) + "\n"
      )
    }

    const verdict = this.filter.classify(frame, now)
    if (verdict === "foreign") {
      this.foreignTimes.push(now)
      this.foreignTotal++
    }
    if (verdict !== "accepted") return

    this.ownTimes.push(now)
    this.ownTypes.push({ t: now, type: frameType(frame) })
    this.last = frame
    const norm = this.detector.push(frame, now)
    const score = this.detector.score
    this.pendingFrames.push(Array.from(norm, round3))
    this.pendingScores.push(round3(score ?? this.detector.channels.amp.value))
    if (this.test) this.recordStep(now, score)
  }

  /** Krok protokołu i etykieta zapisywane przy każdej ramce nagrania. */
  private currentPosition(now: number) {
    const pos = protocolPosition(now - this.test!.startedAt)
    if (pos.done) return null
    return {
      step: pos.index,
      label: pos.settling ? TRANSITION_LABEL : TEST_PROTOCOL[pos.index].label,
    }
  }

  private recordStep(now: number, score: number | null) {
    const test = this.test!
    const pos = protocolPosition(now - test.startedAt)
    if (pos.done) return
    const step = TEST_PROTOCOL[pos.index]
    const acc = test.steps[pos.index]
    const alarm = this.detector.alarm

    if (step.label === CALIBRATION_LABEL) {
      if (!pos.settling && !test.calibrationStarted) {
        test.calibrationStarted = true
        this.detector.calibrate(now, step.seconds * 1000)
      }
      return
    }

    // Reakcja liczona od sygnału (początku kroku, także w fazie przejścia).
    const sinceStart = now - (test.startedAt + pos.stepStartMs)
    const isEmpty = step.label === "empty"
    if (acc.reactionMs === null && (isEmpty ? !alarm : alarm))
      acc.reactionMs = sinceStart

    if (!pos.settling) {
      acc.frames++
      if (alarm) acc.alarmFrames++
      if (alarm && !test.wasAlarm) acc.alarmEvents++
      if (score !== null) acc.scores.push(score)
    }
    test.wasAlarm = alarm
  }

  private finishTest(aborted: boolean) {
    const test = this.test!
    test.stream.end()
    this.test = null
    const results = TEST_PROTOCOL.flatMap((step, i): TestResult[] => {
      const acc = test.steps[i]
      if (step.label === CALIBRATION_LABEL || acc.frames === 0) return []
      return [
        {
          label: step.label,
          title: step.title,
          alarmPct: round3((100 * acc.alarmFrames) / acc.frames),
          medianScore: acc.scores.length ? round3(median(acc.scores)) : null,
          alarmEvents: acc.alarmEvents,
          reactionMs: acc.reactionMs,
        },
      ]
    })
    this.lastTest = {
      file: path.relative(REPO_ROOT, test.file),
      results,
      aborted,
    }
  }

  private testStatus(now: number): TestStatus {
    const idle = {
      index: 0,
      total: TEST_PROTOCOL.length,
      title: null,
      instruction: null,
      settling: false,
      remainingS: 0,
    }
    if (!this.test) return { running: false, ...idle, ...this.lastTest }
    const pos = protocolPosition(now - this.test.startedAt)
    if (pos.done) return { running: false, ...idle, ...this.lastTest }
    const step = TEST_PROTOCOL[pos.index]
    return {
      running: true,
      index: pos.index,
      total: TEST_PROTOCOL.length,
      title: step.title,
      instruction: step.instruction,
      settling: pos.settling,
      remainingS: Math.ceil(pos.remainingMs / 1000),
      file: path.relative(REPO_ROOT, this.test.file),
      results: null,
      aborted: false,
    }
  }

  private flush() {
    const now = Date.now()
    if (this.test && protocolPosition(now - this.test.startedAt).done)
      this.finishTest(false)

    const cutoff = now - 1000
    this.ownTimes = this.ownTimes.filter((t) => t > cutoff)
    this.foreignTimes = this.foreignTimes.filter((t) => t > cutoff)
    this.ownTypes = this.ownTypes.filter((f) => f.t > cutoff)
    const types: Record<string, number> = {}
    for (const f of this.ownTypes) types[f.type] = (types[f.type] ?? 0) + 1

    const d = this.detector
    const tick: Tick = {
      status: {
        port: PORT,
        ...this.status,
        txMac: this.filter.txMac,
        calibrating: d.calibrating,
        calibrated: d.calibrated,
      },
      stats: {
        rate: this.ownTimes.length,
        foreignRate: this.foreignTimes.length,
        types,
        foreignTotal: this.foreignTotal,
        rssi: this.last?.rssi ?? null,
        noiseFloor: this.last?.noiseFloor ?? null,
        channel: this.last?.channel ?? null,
      },
      motion: {
        score: roundOrNull(d.score),
        alarm: d.alarm,
        channels: {
          amp: roundOrNull(d.channelScore("amp")),
          rssi: d.options.useRssi ? roundOrNull(d.channelScore("rssi")) : null,
        },
      },
      frames: this.pendingFrames,
      scores: this.pendingScores,
      baseline: d.baseline ? Array.from(d.baseline, round3) : null,
      test: this.testStatus(now),
    }
    this.pendingFrames = []
    this.pendingScores = []
    for (const fn of this.listeners) fn(tick)
  }
}

function round3(x: number) {
  return Math.round(x * 1000) / 1000
}

function roundOrNull(x: number | null) {
  return x === null ? null : round3(x)
}

const globalForCsi = globalThis as unknown as { csiEngine?: CsiEngine }
export const csiEngine = (globalForCsi.csiEngine ??= new CsiEngine())
