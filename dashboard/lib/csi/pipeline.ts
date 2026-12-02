// Wspólny potok detektorów: filtr ramek, detektor ruchu, detektor obecności, tempo zmian CSI, statystyki łącza
// i decyzja.
// Silnik na żywo (engine.ts) i odtwarzanie sesji (replay.ts) tworzą potok tylko przez createPipeline, więc oba tory
// mają tę samą konfigurację (skalowanie okien do packet rate, czas kalibracji z timing.ts).

import { ActivityAnalyzer } from "./activity"
import { MotionDetector } from "./detector"
import { IntrusionDecision, type DecisionOptions } from "./decision"
import { FrameFilter, RETRY_GAP_US, type Verdict } from "./filter"
import { LinkStats } from "./linkstats"
import type { CsiFrame } from "./parse"
import { PresenceDetector } from "./presence"
import { CALIBRATION_MS } from "./timing"

/** Po tylu ms bez ramek od zablokowanego nadajnika, gdy nadaje inny, filtr blokuje się od nowa (bez stałego MAC). */
export const RELOCK_MS = 5000
/** Packet rate, przy którym stroiliśmy okna detektorów (bloki ~100 ms, okna 2–6 s). */
export const REFERENCE_RATE = 50

export type PipelineConfig = {
  /** ramek/s od nadajnika (CSI_RATE); musi się zgadzać z firmware */
  rate: number
  /** MAC nadajnika (CSI_TX_MAC); bez niego filtr blokuje się na pierwszym nadawcy z 20 ramkami w 2 s */
  txMac?: string
  decision?: Partial<DecisionOptions>
}

export type PushResult = {
  verdict: Verdict
  /** znormalizowana amplituda zaakceptowanej ramki (do wykresów) */
  norm: Float32Array | null
  /** MAC, z którego filtr zszedł przy ponownej blokadzie */
  relockedFrom: string | null
}

export class Pipeline {
  readonly rate: number
  readonly txMac: string | undefined
  filter: FrameFilter
  readonly motion: MotionDetector
  readonly presence: PresenceDetector
  readonly decision: IntrusionDecision
  readonly link: LinkStats
  /** tempo zmian CSI: widmo zmian w czasie, rodzaj ruchu i źródła okresowe (activity.ts) */
  readonly activity: ActivityAnalyzer
  /** czas ostatniej zaakceptowanej ramki (ms zegara detektorów) */
  lastFrameAt = 0

  constructor(config: PipelineConfig) {
    this.rate = config.rate
    this.txMac = config.txMac?.toUpperCase()
    this.filter = this.newFilter()
    this.motion = new MotionDetector({
      calibrationMs: CALIBRATION_MS,
      blockFrames: this.scaled(5),
      typeMeanFrames: this.scaled(500),
    })
    this.presence = new PresenceDetector({
      blockFrames: this.scaled(5),
      adaptFrames: this.scaled(1500),
    })
    this.decision = new IntrusionDecision(config.decision)
    this.link = new LinkStats(this.rate)
    this.activity = new ActivityAnalyzer({ rate: this.rate })
  }

  /** Okno w ramkach przeskalowane tak, żeby trwało tyle co przy REFERENCE_RATE. */
  scaled(frames: number) {
    return Math.max(1, Math.round((frames * this.rate) / REFERENCE_RATE))
  }

  get calibrating() {
    return this.motion.calibrating || this.presence.calibrating
  }

  get calibrated() {
    return this.motion.calibrated && this.presence.calibrated
  }

  /** Filtr od nowa (np. zmiana płytki odbierającej w strumieniu WebSocket). */
  resetFilter() {
    this.filter = this.newFilter()
  }

  push(frame: CsiFrame, now: number): PushResult {
    let relockedFrom: string | null = null
    // Zablokowany nadajnik przestał nadawać, a nadaje inny (np. zmiana ról): blokujemy się od nowa.
    if (
      !this.txMac &&
      this.filter.txMac &&
      frame.mac !== this.filter.txMac &&
      now - this.lastFrameAt > RELOCK_MS
    ) {
      relockedFrom = this.filter.txMac
      this.resetFilter()
    }
    const verdict = this.filter.classify(frame, now)
    if (verdict !== "accepted") return { verdict, norm: null, relockedFrom }
    this.lastFrameAt = now
    this.link.push(frame.localTimestamp, now)
    const norm = this.motion.push(frame, now)
    this.presence.push(frame, now)
    this.activity.push(frame, now)
    return { verdict, norm, relockedFrom }
  }

  calibrate(now: number, durationMs = CALIBRATION_MS) {
    this.motion.calibrate(now, durationMs)
    this.presence.calibrate(now, durationMs)
    this.activity.calibrate(now, durationMs)
  }

  /** Decyzja w chwili ticku (co 100 ms). */
  decide(now: number, armed: boolean) {
    return this.decision.update(now, {
      calibrated: this.calibrated,
      calibrating: this.calibrating,
      armed,
      motionAlarm: this.motion.alarm,
      presenceScore: this.presence.score,
    })
  }

  /** Konfiguracja i progi do meta.json sesji. */
  describe() {
    return {
      rate: this.rate,
      txMac: this.txMac ?? null,
      lockedTxMac: this.filter.txMac,
      calibrationMs: CALIBRATION_MS,
      motionOptions: this.motion.options,
      presenceOptions: this.presence.options,
      decisionOptions: this.decision.options,
      thresholds: {
        motion: {
          amp: this.motion.channels.amp.threshold,
          rssi: this.motion.channels.rssi.threshold,
          phase: this.motion.channels.phase.threshold,
        },
        presence: this.presence.thresholds(),
      },
      calibrationBurst: this.motion.calibrationBurst,
      calibrationMotion: this.presence.calibrationMotion,
    }
  }

  /** Odstęp ponowień mniejszy niż połowa okresu nadawania (przy 200 pkt/s ramki są co 5 ms). */
  private newFilter() {
    return new FrameFilter(
      this.txMac,
      true,
      Math.min(RETRY_GAP_US, 300_000 / this.rate)
    )
  }
}

export function createPipeline(config: PipelineConfig) {
  return new Pipeline(config)
}
