import {
  END_ALONG,
  GRID,
  linkCoords,
  linkSensitivity,
  SIDE_ACROSS,
  type Ambiguity,
} from "./zone"

// Rozkład pozycji obiektu na siatce mapy: P(pozycja | bieżący profil).
//
// Model: każdy współczynnik odchyłki profilu (w jednostkach szumu, z-score) to proces gaussowski nad mapą.
// - Założenie wstępne (bez nauczonych punktów): średnia 0, a wariancja zależy od czułości łącza
//   (duża przy linii nadajnik–odbiornik, mała z dala od niej). Silna zmiana profilu wskazuje więc pas przy linii,
//   słaba okolice z dala od niej. Rozkład jest symetryczny, bo jedno łącze nie odróżnia lewej strony od prawej.
// - Każdy nauczony punkt to pomiar procesu w znanym miejscu: przewidywanie w okolicy punktu dąży do jego odcisku,
//   a niepewność tam maleje. Pomieszczenie łamie symetrię, więc z każdym punktem rozkład się wyostrza.
// Wiarygodność komórki: N(z; μ(g), (σ² + s²(g))·I), gdzie μ, s² to średnia i wariancja procesu w komórce,
// a σ² (ANCHOR_NOISE) to zmienność odcisku między wizytami w tym samym miejscu.

/** Jak daleko na mapie (w jej jednostkach 0..1) sięga podobieństwo odcisków. */
const LENGTH_SCALE = 0.15
/** Część wariancji założenia wstępnego obecna także z dala od linii (ludzie wpływają na kanał w całej strefie). */
const PRIOR_FLOOR = 0.15
/** Typowy kwadrat z-score odchyłki od osoby, zanim cokolwiek zmierzymy. */
const DEFAULT_TAU2 = 16
/** Pewność = masa prawdopodobieństwa w tym promieniu od wskazanego miejsca. */
export const CONFIDENCE_RADIUS = 0.12
/**
 * Wariancja odcisku (z-score na współczynnik) między wizytami w tym samym miejscu: inna postawa, kilka cm obok
 * (λ = 12,5 cm), dryf kanału. Nagranie z etykietami 2026-12-01: ten sam punkt w dwóch rundach różnił się średnio
 * o 4,9 z² na współczynnik (mediana z 6 punktów), czyli ~2,5 na wizytę, a okna 3 s w jednej wizycie tylko o 0,1–0,5.
 * Wcześniej było 1 (szum samego okna), przez co model ufał odciskom za bardzo: przy powrocie w to samo miejsce
 * komórka bez punktów (duża wariancja) wygrywała z nauczonym punktem. Na tym nagraniu 2,5 zamiast 1:
 * pewność 46% zamiast 50% przy 54% zamiast 48% trafień w promieniu 0,12.
 */
const ANCHOR_NOISE = 2.5
/** Lustrzana część mapy z co najmniej taką częścią masy strony ze szczytem = model nie wie, która strona. */
const MIRROR_RATIO = 0.7

export type Anchor = { x: number; y: number; z: Float64Array }
export type Localization = {
  /** prawdopodobieństwa komórek (wiersz = y, kolumna = x), suma 1 */
  probs: Float64Array
  x: number
  y: number
  confidence: number
  /** masa rozkładu bliżej nadajnika, w połowie drogi i bliżej odbiornika (odcinki END_ALONG) */
  ends: { tx: number; mid: number; rx: number }
  /** masa po lewej stronie linii, na linii i po prawej (pas ±SIDE_ACROSS) */
  sides: { left: number; line: number; right: number }
  ambiguous: Ambiguity
}

const cells = Array.from({ length: GRID * GRID }, (_, i) => {
  const x = ((i % GRID) + 0.5) / GRID
  const y = (Math.floor(i / GRID) + 0.5) / GRID
  return { x, y, ...linkCoords(x, y) }
})

const priorShape = (x: number, y: number) =>
  PRIOR_FLOOR + (1 - PRIOR_FLOOR) * linkSensitivity(x, y)

export function localize(z: Float64Array, anchors: Anchor[]): Localization {
  return summarize(fromLog(cellLogLikelihood(z, anchors)))
}

/** Logarytm wiarygodności profilu `z` w każdej komórce mapy (GP z nauczonych punktów, opis na górze pliku). */
export function cellLogLikelihood(z: Float64Array, anchors: Anchor[]) {
  const dims = z.length
  // Skala wariancji z nauczonych punktów (z poprawką na czułość w ich miejscu), w rozsądnych granicach.
  const tau2 = anchors.length
    ? clamp(
        mean(anchors.map((a) => meanSquare(a.z) / priorShape(a.x, a.y))),
        4,
        400
      )
    : DEFAULT_TAU2
  const sd = (p: { x: number; y: number }) =>
    Math.sqrt(tau2 * priorShape(p.x, p.y))
  const kernel = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    sd(a) *
    sd(b) *
    Math.exp(-((a.x - b.x) ** 2 + (a.y - b.y) ** 2) / (2 * LENGTH_SCALE ** 2))

  // (K + σ²I)⁻¹ dla punktów (σ² = szum odcisku) i wagi α = (K + σ²I)⁻¹ Z
  const n = anchors.length
  const inv = invert(
    anchors.map((a, i) =>
      anchors.map((b, j) => kernel(a, b) + (i === j ? ANCHOR_NOISE : 0))
    )
  )
  const alpha = inv.map((row) =>
    Float64Array.from({ length: dims }, (_, d) =>
      row.reduce((s, w, j) => s + w * anchors[j].z[d], 0)
    )
  )

  return Float64Array.from(cells, (g) => {
    const k = anchors.map((a) => kernel(g, a))
    let s2 = tau2 * priorShape(g.x, g.y)
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) s2 -= k[i] * inv[i][j] * k[j]
    const variance = ANCHOR_NOISE + Math.max(s2, 0)
    let sq = 0
    for (let d = 0; d < dims; d++) {
      let mu = 0
      for (let i = 0; i < n; i++) mu += k[i] * alpha[i][d]
      sq += (z[d] - mu) ** 2
    }
    return (-0.5 * sq) / variance - 0.5 * dims * Math.log(variance)
  })
}

/** Prawdopodobieństwa komórek z ich logarytmów (z dowolną stałą). */
export function fromLog(log: Float64Array) {
  let top = -Infinity
  for (const l of log) top = Math.max(top, l)
  const weights = log.map((l) => Math.exp(l - top))
  const total = weights.reduce((s, w) => s + w, 0)
  return weights.map((w) => w / total)
}

/** Komórka z największym prawdopodobieństwem (opcjonalnie tylko w promieniu `r` od punktu `near`). */
export function peakCell(
  probs: Float64Array,
  near?: { x: number; y: number },
  r = Infinity
) {
  let best = -1
  cells.forEach((g, i) => {
    if (near && Math.hypot(g.x - near.x, g.y - near.y) > r) return
    if (best < 0 || probs[i] > probs[best]) best = i
  })
  return { x: cells[best].x, y: cells[best].y }
}

/** Masa rozkładu w promieniu CONFIDENCE_RADIUS od punktu. */
export function massNear(probs: Float64Array, p: { x: number; y: number }) {
  let mass = 0
  cells.forEach((g, i) => {
    if (Math.hypot(g.x - p.x, g.y - p.y) <= CONFIDENCE_RADIUS) mass += probs[i]
  })
  return mass
}

/**
 * Podsumowanie rozkładu: wskazane miejsce (`at`, domyślnie szczyt), pewność wokół niego, masy części łącza
 * i niejednoznaczność lustrzanych miejsc.
 */
export function summarize(
  probs: Float64Array,
  at = peakCell(probs)
): Localization {
  const confidence = massNear(probs, at)
  const ends = { tx: 0, mid: 0, rx: 0 }
  const sides = { left: 0, line: 0, right: 0 }
  cells.forEach((g, i) => {
    if (g.along < END_ALONG) ends.tx += probs[i]
    else if (g.along > 1 - END_ALONG) ends.rx += probs[i]
    else ends.mid += probs[i]
    if (g.across <= -SIDE_ACROSS) sides.left += probs[i]
    else if (g.across >= SIDE_ACROSS) sides.right += probs[i]
    else sides.line += probs[i]
  })
  const mirrored = (a: number, b: number) =>
    Math.min(a, b) >= MIRROR_RATIO * Math.max(a, b)
  return {
    probs,
    x: at.x,
    y: at.y,
    confidence,
    ends,
    sides,
    ambiguous: {
      ends: mirrored(ends.tx, ends.rx),
      sides: mirrored(sides.left, sides.right),
    },
  }
}

/** Odwrotność małej macierzy symetrycznej dodatnio określonej (eliminacja Gaussa-Jordana). */
function invert(m: number[][]) {
  const n = m.length
  const a = m.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ])
  for (let c = 0; c < n; c++) {
    let pivot = c
    for (let r = c + 1; r < n; r++)
      if (Math.abs(a[r][c]) > Math.abs(a[pivot][c])) pivot = r
    ;[a[c], a[pivot]] = [a[pivot], a[c]]
    const p = a[c][c]
    for (let j = 0; j < 2 * n; j++) a[c][j] /= p
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = a[r][c]
      for (let j = 0; j < 2 * n; j++) a[r][j] -= f * a[c][j]
    }
  }
  return a.map((row) => row.slice(n))
}

function mean(xs: number[]) {
  return xs.reduce((s, x) => s + x, 0) / xs.length
}

function meanSquare(v: Float64Array) {
  let s = 0
  for (const x of v) s += x * x
  return s / v.length
}

function clamp(x: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, x))
}
