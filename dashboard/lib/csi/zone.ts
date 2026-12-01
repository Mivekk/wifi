// Geometria mapy strefy, wspólna dla serwera (lokalizacja) i UI (rysowanie).
// Współrzędne mapy 0..1: x od lewej do prawej, y od góry do dołu (jak na ekranie).
// Ustawienie w literę V: odbiornik na środku górnej krawędzi strefy (przy laptopie), nadajnik 1 w lewym dolnym rogu,
// nadajnik 2 (trzecia płytka) w prawym dolnym rogu. Dwa łącza pod różnymi kątami łamią lustrzaną symetrię jednego
// łącza: przy jednym łączu po przekątnej prawy dolny róg mylił się z lewym górnym (nagranie 2, 2026-12-01).
// Zmiana ustawienia płytek = zmiana pozycji poniżej (np. odbiornik przy dolnej krawędzi: RX.y = 0.93, nadajniki y = 0.07).

export type Point = { x: number; y: number }
export type Link = {
  /** nazwa w UI */
  name: string
  /** MAC nadajnika tego łącza (wielkie litery) */
  mac: string
  tx: Point
  rx: Point
}

export const RX: Point = { x: 0.5, y: 0.07 }
export const TX: Point = { x: 0.07, y: 0.93 }
export const TX2: Point = { x: 0.93, y: 0.93 }

export const LINKS: Link[] = [
  { name: "nadajnik 1", mac: "1C:8F:57:3B:5F:B8", tx: TX, rx: RX },
  { name: "nadajnik 2", mac: "48:9D:31:2F:BC:C8", tx: TX2, rx: RX },
]

const lengthOf = (link: Link) =>
  Math.hypot(link.rx.x - link.tx.x, link.rx.y - link.tx.y)

/** Długość pierwszego łącza: jednostka błędów lokalizacji (krzywa uczenia). */
export const LINK_LENGTH = lengthOf(LINKS[0])

/** Poniżej tej pewności (masa rozkładu przy szczycie) nie wskazujemy miejsca, tylko pokazujemy rozkład. */
export const MIN_CONFIDENCE = 0.15

/** Rozdzielczość siatki rozkładu pozycji (GRID × GRID komórek). */
export const GRID = 25

/**
 * Położenie punktu względem łącza: `along` 0 = nadajnik, 1 = odbiornik (rzut na linię),
 * `across` odległość od linii w jednostkach mapy (znak: strona linii).
 */
export function linkCoords(x: number, y: number, link: Link = LINKS[0]) {
  const lx = link.rx.x - link.tx.x
  const ly = link.rx.y - link.tx.y
  const len = Math.hypot(lx, ly)
  const dx = x - link.tx.x
  const dy = y - link.tx.y
  return {
    along: (dx * lx + dy * ly) / len ** 2,
    across: (lx * dy - ly * dx) / len,
  }
}

/**
 * Względna czułość łącza w punkcie mapy: 1 na linii nadajnik–odbiornik, maleje z odległością od niej.
 * Pas czułości jest najszerszy w połowie drogi, a najwęższy przy samych płytkach (jak strefy Fresnela),
 * stąd słaba reakcja na ruch obok nadajnika (obserwacja 2026-12-01). Szerokość rośnie jak √długości łącza.
 */
export function linkSensitivity(x: number, y: number, link: Link = LINKS[0]) {
  const len = lengthOf(link)
  const { along, across } = linkCoords(x, y, link)
  const t = Math.min(1, Math.max(0, along))
  const beyond = (along < 0 ? -along : along > 1 ? along - 1 : 0) * len
  const width = (0.05 + 0.4 * Math.sqrt(t * (1 - t))) * Math.sqrt(len / 0.82)
  return Math.exp(-(across ** 2 + beyond ** 2) / (2 * width * width))
}

/** Opis pozycji słowami względem mapy (z lotu ptaka), z najbliższą płytką, jeśli stoi się przy niej. */
export function describePosition(p: Point) {
  const col = p.x < 1 / 3 ? 0 : p.x > 2 / 3 ? 2 : 1
  const row = p.y < 1 / 3 ? 0 : p.y > 2 / 3 ? 2 : 1
  const region = [
    ["lewy górny róg", "góra, środek", "prawy górny róg"],
    ["lewa strona", "środek strefy", "prawa strona"],
    ["lewy dolny róg", "dół, środek", "prawy dolny róg"],
  ][row][col]
  // „przy” + miejscownik: przy odbiorniku, przy nadajniku 1
  const boards = [
    { name: "odbiorniku", at: RX },
    ...LINKS.map((l) => ({
      name: l.name.replace("nadajnik", "nadajniku"),
      at: l.tx,
    })),
  ]
  const near = boards
    .map((b) => ({ ...b, d: Math.hypot(p.x - b.at.x, p.y - b.at.y) }))
    .sort((a, b) => a.d - b.d)[0]
  return near.d < 0.2 ? `${region}, przy ${near.name}` : region
}
