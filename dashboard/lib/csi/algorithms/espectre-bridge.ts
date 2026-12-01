import { spawn, type ChildProcessByStdio } from "node:child_process"
import { existsSync } from "node:fs"
import path from "node:path"
import { createInterface } from "node:readline"
import type { Readable, Writable } from "node:stream"

import type { CsiFrame } from "../parse"
import type { Algorithm, AlgorithmInfo } from "./types"

// Most do ESPectre (github.com/francescopace/espectre, GPL-3.0-only): oryginalny detektor MVS w Pythonie
// działa w osobnym procesie (vendor/espectre/worker.py, jeden proces na łącze), a my wymieniamy z nim JSON-y
// przez stdin/stdout. scripts/compare.ts używa ścieżki i strojenia stąd; klasa EspectreBridge (na żywo) czeka
// na ponowne podpięcie do silnika (gałąź algorytmy-3-plytki). Kod ESPectre i proces pośredniczący leżą tylko lokalnie (katalog w .gitignore),
// więc repozytorium nie zawiera kodu GPL; bez tego katalogu algorytm jest po prostu niedostępny.

export const ESPECTRE_DIR =
  process.env.ESPECTRE_DIR ?? path.resolve(process.cwd(), "vendor", "espectre")
export const ESPECTRE_WORKER = path.join(ESPECTRE_DIR, "worker.py")

export const espectreAvailable = () => existsSync(ESPECTRE_WORKER)

/**
 * Dostrojenie do naszych 50 ramek/s: ESPectre zakłada 100 pakietów/s, więc okno wariancji 50 pakietów i ocena
 * co 12 pakietów dają te same czasy co u nich (1 s okna, ocena co ~250 ms). Reszta jak w ESPectre 2.8.0.
 */
export const ESPECTRE_CONFIG = { window: 50, eval: 12 }

export const ESPECTRE_MVS: AlgorithmInfo = {
  id: "espectre-mvs",
  name: "ESPectre: MVS",
  kind: "motion",
  source:
    "https://github.com/francescopace/espectre (2.8.0, oryginalny kod w osobnym procesie, tylko lokalnie)",
  license: "GPL-3.0",
  summary:
    "Wariancja ruchoma (1 s) turbulencji std/średnia 12 podnośnych wybranych przez NBVI, filtr Hampla; próg P95 × 1,1 z kalibracji",
}

type Worker = ChildProcessByStdio<Writable, Readable, null>

type WorkerOutput =
  | { seq: number; mv: number; thr: number; motion: boolean }
  | { calibrated: boolean; band: number[] | null; thr: number | null }

export class EspectreBridge implements Algorithm {
  readonly info = ESPECTRE_MVS
  private proc: Worker | null = null
  private calibrationUntil: number | null = null
  /** calibrate_end wysłane, czekamy na wynik kalibracji z procesu */
  private awaitingCalibration = false
  private threshold: number | null = null
  private mv: number | null = null
  private motion = false

  constructor() {
    if (!espectreAvailable()) return
    const proc = spawn(
      "python3",
      ["-I", ESPECTRE_WORKER, JSON.stringify(ESPECTRE_CONFIG)],
      {
        stdio: ["pipe", "pipe", "ignore"],
      }
    )
    proc.on("error", () => this.stop(proc))
    proc.on("exit", () => this.stop(proc))
    // proces mógł się zakończyć: bez obsługi błąd zapisu (EPIPE) zatrzymałby silnik
    proc.stdin.on("error", () => this.stop(proc))
    createInterface({ input: proc.stdout }).on("line", (line) =>
      this.onLine(line)
    )
    this.proc = proc
  }

  get calibrating() {
    return this.calibrationUntil !== null || this.awaitingCalibration
  }

  get calibrated() {
    return this.threshold !== null
  }

  get score() {
    return this.threshold && this.mv !== null ? this.mv / this.threshold : null
  }

  get active() {
    return this.motion
  }

  calibrate(now: number, durationMs: number) {
    if (!this.proc) return
    this.calibrationUntil = now + durationMs
    this.mv = null
    this.motion = false
    this.send({ op: "calibrate_start" })
  }

  push(frame: CsiFrame, now: number) {
    if (!this.proc) return
    this.send({ op: "frame", csi: Array.from(frame.raw) })
    if (this.calibrationUntil !== null && now >= this.calibrationUntil) {
      this.calibrationUntil = null
      this.awaitingCalibration = true
      this.send({ op: "calibrate_end" })
    }
  }

  private send(msg: object) {
    this.proc?.stdin.write(JSON.stringify(msg) + "\n")
  }

  private onLine(line: string) {
    let msg: WorkerOutput
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if ("calibrated" in msg) {
      this.awaitingCalibration = false
      if (msg.calibrated && msg.thr) this.threshold = msg.thr
    } else {
      this.mv = msg.mv
      this.threshold = msg.thr
      this.motion = msg.motion
    }
  }

  private stop(proc: Worker) {
    if (this.proc !== proc) return
    this.proc = null
    this.calibrationUntil = null
    this.awaitingCalibration = false
  }
}
