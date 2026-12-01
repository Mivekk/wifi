import { GRID, LINKS, linkSensitivity, type Link } from "./zone"

// Rozkład pozycji obiektu na siatce mapy: P(pozycja | bieżący profil).
//
// Model: każdy współczynnik odchyłki profilu (w jednostkach szumu, z-score) to proces gaussowski nad mapą.
// - Założenie wstępne (bez nauczonych punktów): średnia 0, a wariancja zależy od czułości łącza
//   (duża przy linii nadajnik–odbiornik, mała z dala od niej). Silna zmiana profilu wskazuje więc pas przy linii,
//   słaba okolice z dala od niej. Rozkład jest symetryczny, bo jedno łącze nie odróżnia lewej strony od prawej.
// - Każdy nauczony punkt to pomiar procesu w znanym miejscu: przewidywanie w okolicy punktu dąży do jego odcisku,
//   a niepewność tam maleje. Pomieszczenie łamie symetrię, więc z każdym punktem rozkład się wyostrza.
// Wiarygodność komórki: N(z; μ(g), (1 + s²(g))·I), gdzie μ, s² to średnia i wariancja procesu w komórce,
// a 1 to szum pomiaru (z-score z definicji ma wariancję 1).

/** Jak daleko na mapie (w jej jednostkach 0..1) sięga podobieństwo odcisków. */
const LENGTH_SCALE = 0.15
/** Część wariancji założenia wstępnego obecna także z dala od linii (ludzie wpływają na kanał w całej strefie). */
const PRIOR_FLOOR = 0.15
/** Typowy kwadrat z-score odchyłki od osoby, zanim cokolwiek zmierzymy. */
const DEFAULT_TAU2 = 16
/** Pewność = masa prawdopodobieństwa w tym promieniu od najbardziej prawdopodobnej komórki. */
const CONFIDENCE_RADIUS = 0.12

export type Anchor = { x: number; y: number; z: Float64Array }
export type Localization = {
  /** prawdopodobieństwa komórek (wiersz = y, kolumna = x), suma 1 */
  probs: Float64Array
  x: number
  y: number
  confidence: number
}

const cells = Array.from({ length: GRID * GRID }, (_, i) => ({
  x: ((i % GRID) + 0.5) / GRID,
  y: (Math.floor(i / GRID) + 0.5) / GRID,
}))

const priorShape = (x: number, y: number, link: Link) =>
  PRIOR_FLOOR + (1 - PRIOR_FLOOR) * linkSensitivity(x, y, link)

/** Rozkład pozycji z jednego łącza (`link` wyznacza fizyczne założenie wstępne: pas czułości tego łącza). */
export function localize(
  z: Float64Array,
  anchors: Anchor[],
  link: Link = LINKS[0]
): Localization {
  const dims = z.length
  // Skala wariancji z nauczonych punktów (z poprawką na czułość w ich miejscu), w rozsądnych granicach.
  const tau2 = anchors.length
    ? clamp(
        mean(anchors.map((a) => meanSquare(a.z) / priorShape(a.x, a.y, link))),
        4,
        400
      )
    : DEFAULT_TAU2
  const sd = (p: { x: number; y: number }) =>
    Math.sqrt(tau2 * priorShape(p.x, p.y, link))
  const kernel = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    sd(a) *
    sd(b) *
    Math.exp(-((a.x - b.x) ** 2 + (a.y - b.y) ** 2) / (2 * LENGTH_SCALE ** 2))

  // (K + I)⁻¹ dla punktów (szum odcisku = 1) i wagi α = (K + I)⁻¹ Z
  const n = anchors.length
  const inv = invert(
    anchors.map((a, i) =>
      anchors.map((b, j) => kernel(a, b) + (i === j ? 1 : 0))
    )
  )
  const alpha = inv.map((row) =>
    Float64Array.from({ length: dims }, (_, d) =>
      row.reduce((s, w, j) => s + w * anchors[j].z[d], 0)
    )
  )

  const logLik = cells.map((g) => {
    const k = anchors.map((a) => kernel(g, a))
    let s2 = tau2 * priorShape(g.x, g.y, link)
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) s2 -= k[i] * inv[i][j] * k[j]
    const variance = 1 + Math.max(s2, 0)
    let sq = 0
    for (let d = 0; d < dims; d++) {
      let mu = 0
      for (let i = 0; i < n; i++) mu += k[i] * alpha[i][d]
      sq += (z[d] - mu) ** 2
    }
    return (-0.5 * sq) / variance - 0.5 * dims * Math.log(variance)
  })

  const top = Math.max(...logLik)
  return summarize(Float64Array.from(logLik, (l) => Math.exp(l - top)))
}

/**
 * Łączy rozkłady z kilku łączy: zakładamy, że szum łączy jest niezależny, więc rozkład łączny to iloczyn
 * rozkładów (z równym założeniem wstępnym na siatce). Miejsca lustrzane dla jednego łącza drugie rozróżnia.
 */
export function fuse(locs: Localization[]): Localization | null {
  if (!locs.length) return null
  if (locs.length === 1) return locs[0]
  const joint = Float64Array.from(locs[0].probs, (_, i) =>
    locs.reduce((p, l) => p * l.probs[i], 1)
  )
  // Gdy rozkłady się wykluczają (iloczyn ~0 wszędzie), wracamy do sumy, żeby nie dzielić przez zero.
  if (joint.reduce((s, v) => s + v, 0) < 1e-300) {
    return summarize(
      Float64Array.from(locs[0].probs, (_, i) =>
        locs.reduce((p, l) => p + l.probs[i], 0)
      )
    )
  }
  return summarize(joint)
}

/** Normalizuje wagi komórek do rozkładu i wyznacza najbardziej prawdopodobną komórkę oraz pewność. */
function summarize(weights: Float64Array): Localization {
  const total = weights.reduce((s, w) => s + w, 0)
  const probs = Float64Array.from(weights, (w) => w / total)
  let best = 0
  probs.forEach((p, i) => {
    if (p > probs[best]) best = i
  })
  const peak = cells[best]
  let confidence = 0
  cells.forEach((g, i) => {
    if (Math.hypot(g.x - peak.x, g.y - peak.y) <= CONFIDENCE_RADIUS)
      confidence += probs[i]
  })
  return { probs, x: peak.x, y: peak.y, confidence }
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
