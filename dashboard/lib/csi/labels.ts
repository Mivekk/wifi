// Etykiety sesji pomiarowej (ZMIANY-W-KODZIE 3.3): wspólne dla API (/api/label), UI i analizy (analyze.ts).

export const LABEL_TYPES = [
  "calibration_empty_start",
  "calibration_empty_stop",
  "arm",
  "disarm",
  "trial_start",
  "enter",
  "hold_start",
  "exit",
  "trial_end",
  "interference_start",
  "interference_stop",
  /** obca osoba w pobliżu strefy: te odcinki analiza wyłącza z fałszywych alarmów i raportuje osobno */
  "foreign_person_start",
  "foreign_person_stop",
  "lighting",
  "note",
] as const
export type LabelType = (typeof LABEL_TYPES)[number]

export const POSITIONS = ["P0", "P1", "P2", "P3", "P4", "P5"] as const
export const TRIAL_TYPES = ["stand", "pass"] as const
export const INTERFERENCES = [
  "esp32-10pps",
  "esp32-50pps",
  "hotspot",
  /** drgania (EXP-05): podpory odbiornika, podpory nadajnika, wibrujący przedmiot w strefie */
  "drgania-odbiornik",
  "drgania-nadajnik",
  "wibracje-w-strefie",
] as const

export type LabelData = {
  position?: (typeof POSITIONS)[number]
  trial?: number
  trial_type?: (typeof TRIAL_TYPES)[number]
  source?: "schedule" | "key"
  interference?: (typeof INTERFERENCES)[number]
  lighting?: "on" | "off"
  note?: string
}

/** Sprawdza ciało POST /api/label; zwraca błąd albo typ i pola etykiety. */
export function parseLabel(
  body: unknown
): { error: string } | { type: LabelType; data: LabelData } {
  if (!body || typeof body !== "object")
    return { error: "oczekiwano obiektu JSON" }
  const b = body as Record<string, unknown>
  if (!LABEL_TYPES.includes(b.type as LabelType))
    return { error: `nieznany typ etykiety: ${String(b.type)}` }
  const data: LabelData = {}
  const oneOf = <T extends string>(
    key: keyof LabelData,
    allowed: readonly T[]
  ): string | null => {
    if (b[key] === undefined || b[key] === null || b[key] === "") return null
    if (!allowed.includes(b[key] as T))
      return `${key}: dozwolone ${allowed.join(", ")}`
    ;(data as Record<string, unknown>)[key] = b[key]
    return null
  }
  const error =
    oneOf("position", POSITIONS) ??
    oneOf("trial_type", TRIAL_TYPES) ??
    oneOf("source", ["schedule", "key"] as const) ??
    oneOf("interference", INTERFERENCES) ??
    oneOf("lighting", ["on", "off"] as const)
  if (error) return { error }
  if (b.trial !== undefined && b.trial !== null && b.trial !== "") {
    const n = Number(b.trial)
    if (!Number.isInteger(n) || n < 0)
      return { error: "trial: liczba całkowita ≥ 0" }
    data.trial = n
  }
  if (typeof b.note === "string" && b.note) data.note = b.note.slice(0, 500)
  return { type: b.type as LabelType, data }
}
