// Decyzja systemu (alarm dla przejazdu): łączy detektor ruchu i detektor obecności w jeden stan.
// Działa na wynikach próbkowanych co tick silnika (100 ms) i na czasie zegara, nie na liczbie bloków, więc
// ten sam kod odtwarza decyzję offline z zapisanej serii (analyze.ts przemiata `confirmS`).
//
// INTRUSION: ruch (motion.alarm) albo obecność (presence.score > 1) utrzymane przez confirmS.
// Powrót do CLEAR: ruch ucichł i wynik obecności < exitScore, utrzymane przez exitS.
// BLIND: kalibracja trwa albo nie ma profilu pustej strefy; w tym stanie nigdy nie pokazujemy CLEAR.
// DISARMED: alert pociągu nieaktywny; detektory i histereza liczą dalej, tylko decyzja nie alarmuje.

export type DecisionState = "CLEAR" | "INTRUSION" | "BLIND" | "DISARMED"
export type DecisionReason = "motion" | "presence"

export type DecisionOptions = {
  /** jak długo sygnał musi trwać, zanim zapalimy alarm (s) */
  confirmS: number
  /** jak długo musi być cicho, zanim zgasimy alarm (s) */
  exitS: number
  /** „cicho” dla obecności: wynik poniżej tej części progu */
  exitScore: number
}

/**
 * Wartości odtwarzają dotychczasowe presence.present (enterBlocks 10 ≈ 1 s, exitBlocks 30 ≈ 3 s, exitScore 0,75),
 * więc zachowanie na żywo się nie zmienia.
 */
export const DEFAULT_DECISION: DecisionOptions = {
  confirmS: 1,
  exitS: 3,
  exitScore: 0.75,
}

export type DecisionInput = {
  /** oba detektory mają profil pustej strefy */
  calibrated: boolean
  calibrating: boolean
  armed: boolean
  motionAlarm: boolean
  presenceScore: number | null
}

export type DecisionOutput = {
  decision: DecisionState
  reason: DecisionReason | null
}

export class IntrusionDecision {
  readonly options: DecisionOptions
  /** stan histerezy niezależny od uzbrojenia */
  private intrusion = false
  private reason: DecisionReason | null = null
  private activeSince: number | null = null
  private quietSince: number | null = null

  constructor(options: Partial<DecisionOptions> = {}) {
    this.options = { ...DEFAULT_DECISION, ...options }
  }

  update(now: number, input: DecisionInput): DecisionOutput {
    if (input.calibrating || !input.calibrated) {
      this.reset()
      return { decision: "BLIND", reason: null }
    }
    const score = input.presenceScore ?? 0
    const active = input.motionAlarm || score > 1
    const quiet = !input.motionAlarm && score < this.options.exitScore
    if (active) {
      this.activeSince ??= now
      this.reason = input.motionAlarm ? "motion" : "presence"
    } else {
      this.activeSince = null
    }
    this.quietSince = quiet ? (this.quietSince ?? now) : null

    if (
      !this.intrusion &&
      this.activeSince !== null &&
      now - this.activeSince >= this.options.confirmS * 1000 - EPS_MS
    )
      this.intrusion = true
    else if (
      this.intrusion &&
      this.quietSince !== null &&
      now - this.quietSince >= this.options.exitS * 1000 - EPS_MS
    )
      this.intrusion = false

    if (!input.armed) return { decision: "DISARMED", reason: null }
    return this.intrusion
      ? { decision: "INTRUSION", reason: this.reason }
      : { decision: "CLEAR", reason: null }
  }

  private reset() {
    this.intrusion = false
    this.reason = null
    this.activeSince = null
    this.quietSince = null
  }
}

/** Ticki co 100 ms mają rozrzut kilku ms; bez tego luzu confirmS = 1 s zapalałby się dopiero po 1,1 s. */
const EPS_MS = 20
