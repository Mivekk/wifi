// Czasy kalibracji wspólne dla serwera (engine.ts) i UI (odliczanie, teksty).

/**
 * Pomiar pustej strefy: 60 s. Dłuższa kalibracja łapie więcej naturalnej zmienności otoczenia (ludzie w hali, dryf),
 * więc progi ruchu i obecności mniej zależą od przypadkowych kilkunastu sekund (wcześniej 15 s).
 */
export const CALIBRATION_MS = 60_000

/** Czas na odejście ze strefy po kliknięciu „Kalibruj” (także od laptopa przy odbiorniku). */
export const CALIBRATION_DELAY_MS = 5000

/** Czas słownie do komunikatów, np. „1 min”, „15 s”. */
export function formatDuration(ms: number) {
  return ms >= 60_000 && ms % 60_000 === 0
    ? `${ms / 60_000} min`
    : `${Math.round(ms / 1000)} s`
}
