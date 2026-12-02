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

/** Punkt mapy z położenia względem łącza (odwrotność linkCoords). */
export function fromLinkCoords(along: number, across: number) {
  const ux = LINK.x / LINK_LENGTH
  const uy = LINK.y / LINK_LENGTH
  return {
    x: TX.x + along * LINK.x - across * uy,
    y: TX.y + along * LINK.y + across * ux,
  }
}

/** Odcinki łącza do opisu i do mas rozkładu: bliżej nadajnika, w połowie drogi, bliżej odbiornika. */
export const END_ALONG = 0.35
/** Odległość od linii (w jednostkach mapy), od której punkt jest „z boku”, a nie „na linii”. */
export const SIDE_ACROSS = 0.1

/**
 * Niejednoznaczność rozkładu: jedno łącze bez nauczonych punktów (albo z podobnymi odciskami) daje te same
 * odchyłki w miejscach lustrzanych względem środka łącza i względem linii. `ends` / `sides` = prawda, gdy
 * lustrzana część mapy ma prawie tyle masy co część ze szczytem, czyli model nie wie, przy której płytce
 * (po której stronie) jest obiekt.
 */
export type Ambiguity = { ends: boolean; sides: boolean }

/** Opis pozycji słowami: wzdłuż linii nadajnik–odbiornik i w poprzek niej. */
export function describePosition(
  p: { x: number; y: number },
  ambiguous: Ambiguity = { ends: false, sides: false }
) {
  const { along, across } = linkCoords(p.x, p.y)
  const end = along < END_ALONG || along > 1 - END_ALONG
  const a =
    end && ambiguous.ends
      ? "przy jednej z płytek (nie wiadomo której)"
      : along < END_ALONG
        ? "bliżej nadajnika"
        : along > 1 - END_ALONG
          ? "bliżej odbiornika"
          : "w połowie drogi"
  const b =
    Math.abs(across) < SIDE_ACROSS
      ? "na linii"
      : ambiguous.sides
        ? "z boku linii (lewo albo prawo)"
        : across < 0
          ? "po lewej"
          : "po prawej"
  return `${a}, ${b}`
}

/** Lustrzane odbicia punktu, których jedno łącze nie odróżnia: względem środka łącza i względem linii. */
export function mirrors(p: { x: number; y: number }, ambiguous: Ambiguity) {
  const { along, across } = linkCoords(p.x, p.y)
  const out: { x: number; y: number }[] = []
  const end = along < END_ALONG || along > 1 - END_ALONG
  const side = Math.abs(across) >= SIDE_ACROSS
  if (ambiguous.ends && end) out.push(fromLinkCoords(1 - along, across))
  if (ambiguous.sides && side) out.push(fromLinkCoords(along, -across))
  if (ambiguous.ends && end && ambiguous.sides && side)
    out.push(fromLinkCoords(1 - along, -across))
  return out
}

/**
 * Trasa nauki mapy (przycisk „Naucz mapę”): oba końce łącza, środek i obie strony. Bez odcisków przy obu płytkach
 * jedno łącze nie odróżnia osoby przy nadajniku od osoby przy odbiorniku (nagranie 2026-12-01: z odciskami
 * przy obu końcach oba końce rozpoznane w obu rundach). Kolejność wygodna dla operatora przy laptopie (odbiornik).
 */
export const ROUTE = [
  {
    ...fromLinkCoords(0.85, 0),
    label: "przy odbiorniku",
    hint: "na linii płytek, pół kroku od odbiornika",
  },
  {
    ...fromLinkCoords(0.5, 0),
    label: "na środku",
    hint: "na linii płytek, w połowie drogi",
  },
  {
    ...fromLinkCoords(0.15, 0),
    label: "przy nadajniku",
    hint: "na linii płytek, pół kroku od nadajnika",
  },
  {
    ...fromLinkCoords(0.5, -0.25),
    label: "z lewej",
    hint: "z boku linii, po stronie „lewo” na mapie, na wysokości środka",
  },
  {
    ...fromLinkCoords(0.5, 0.25),
    label: "z prawej",
    hint: "z boku linii, po stronie „prawo” na mapie, na wysokości środka",
  },
]
