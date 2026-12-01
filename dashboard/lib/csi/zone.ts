// Geometria mapy strefy, wspólna dla serwera (lokalizacja) i UI (rysowanie).
// Współrzędne mapy 0..1: x od lewej do prawej, y od góry do dołu (jak na ekranie).
// Płytki stoją naprzeciwko siebie: odbiornik na środku górnej krawędzi strefy (przy laptopie), nadajnik na środku
// dolnej. „Lewo” i „prawo” liczymy patrząc od nadajnika w stronę odbiornika (na mapie: lewo = lewa strona).
// Inne ustawienie płytek = inne pozycje poniżej (wersja z trzema płytkami: gałąź algorytmy-3-plytki).

export const RX = { x: 0.5, y: 0.07 }
export const TX = { x: 0.5, y: 0.93 }
const LINK = { x: RX.x - TX.x, y: RX.y - TX.y }
export const LINK_LENGTH = Math.hypot(LINK.x, LINK.y)

/** Poniżej tej pewności (masa rozkładu przy szczycie) nie wskazujemy miejsca, tylko pokazujemy rozkład. */
export const MIN_CONFIDENCE = 0.15

/** Rozdzielczość siatki rozkładu pozycji (GRID × GRID komórek). */
export const GRID = 25

/**
 * Położenie punktu względem łącza: `along` 0 = nadajnik, 1 = odbiornik (rzut na linię),
 * `across` odległość od linii w jednostkach mapy, ujemna po lewej.
 */
export function linkCoords(x: number, y: number) {
  const dx = x - TX.x
  const dy = y - TX.y
  return {
    along: (dx * LINK.x + dy * LINK.y) / LINK_LENGTH ** 2,
    across: (LINK.x * dy - LINK.y * dx) / LINK_LENGTH,
  }
}

/**
 * Względna czułość łącza w punkcie mapy: 1 na linii nadajnik–odbiornik, maleje z odległością od niej.
 * Pas czułości jest najszerszy w połowie drogi, a najwęższy przy samych płytkach (jak strefy Fresnela),
 * stąd słaba reakcja na ruch obok nadajnika (obserwacja 2026-12-01). Szerokość rośnie jak √długości łącza.
 */
export function linkSensitivity(x: number, y: number) {
  const { along, across } = linkCoords(x, y)
  const t = Math.min(1, Math.max(0, along))
  const beyond = (along < 0 ? -along : along > 1 ? along - 1 : 0) * LINK_LENGTH
  const width =
    (0.05 + 0.4 * Math.sqrt(t * (1 - t))) * Math.sqrt(LINK_LENGTH / 0.82)
  return Math.exp(-(across ** 2 + beyond ** 2) / (2 * width * width))
}

/** Opis pozycji słowami: wzdłuż linii nadajnik–odbiornik i w poprzek niej. */
export function describePosition(p: { x: number; y: number }) {
  const { along, across } = linkCoords(p.x, p.y)
  const a =
    along < 0.35
      ? "bliżej nadajnika"
      : along > 0.65
        ? "bliżej odbiornika"
        : "w połowie drogi"
  const b =
    Math.abs(across) < 0.1 ? "na linii" : across < 0 ? "po lewej" : "po prawej"
  return `${a}, ${b}`
}
