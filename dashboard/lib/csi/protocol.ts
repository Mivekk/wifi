// Test z instrukcjami krok po kroku: nagrywa opisane dane, z których liczymy trafność,
// fałszywe alarmy i opóźnienie dla każdej strefy. Kroki prowadzi serwer, UI tylko je wyświetla.

export type ProtocolStep = {
  label: string
  title: string
  instruction: string
  seconds: number
}

/** Czas na przejście do następnej pozycji; te ramki dostają etykietę TRANSITION i nie wchodzą do wyników. */
export const SETTLE_SECONDS = 3
export const TRANSITION_LABEL = "transition"
export const CALIBRATION_LABEL = "calibration"

export const TEST_PROTOCOL: ProtocolStep[] = [
  {
    label: CALIBRATION_LABEL,
    title: "Kalibracja",
    instruction: "Wyjdź ze strefy (≥ 2 m od płytek) i stój nieruchomo",
    seconds: 15,
  },
  {
    label: "near_tx",
    title: "Przy nadajniku",
    instruction: "Ruszaj się blisko nadajnika (do 0,5 m)",
    seconds: 20,
  },
  {
    label: "middle",
    title: "Między płytkami",
    instruction: "Chodź w poprzek linii nadajnik–odbiornik",
    seconds: 20,
  },
  {
    label: "near_rx",
    title: "Przy odbiorniku",
    instruction: "Ruszaj się blisko odbiornika (do 0,5 m)",
    seconds: 20,
  },
  {
    label: "empty",
    title: "Pusta strefa",
    instruction: "Wyjdź ze strefy (≥ 2 m od płytek) i stój nieruchomo",
    seconds: 20,
  },
]

export const PROTOCOL_SECONDS = TEST_PROTOCOL.reduce(
  (s, step) => s + SETTLE_SECONDS + step.seconds,
  0
)

export type ProtocolPosition =
  | { done: true }
  | {
      done: false
      index: number
      settling: boolean
      remainingMs: number
      stepStartMs: number
    }

/** Gdzie jesteśmy w protokole po `elapsedMs` od startu. Każdy krok zaczyna się od SETTLE_SECONDS przejścia. */
export function protocolPosition(elapsedMs: number): ProtocolPosition {
  let start = 0
  for (const [index, step] of TEST_PROTOCOL.entries()) {
    const settleEnd = start + SETTLE_SECONDS * 1000
    const end = settleEnd + step.seconds * 1000
    if (elapsedMs < end) {
      const settling = elapsedMs < settleEnd
      return {
        done: false,
        index,
        settling,
        remainingMs: (settling ? settleEnd : end) - elapsedMs,
        stepStartMs: start,
      }
    }
    start = end
  }
  return { done: true }
}
