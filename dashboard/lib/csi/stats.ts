// Statystyki do raportów z eksperymentów (bez zależności).

/** 95% przedział Wilsona dla k sukcesów na n prób; [0, 0] przy n = 0. */
export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 0]
  const p = k / n
  const z2 = z * z
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n)
  const half =
    (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n)
  return [Math.max(0, centre - half), Math.min(1, centre + half)]
}

/** „9/10 (60–98%)” */
export function formatRatio(k: number, n: number) {
  if (n === 0) return "—"
  const [lo, hi] = wilson(k, n)
  return `${k}/${n} (${Math.round(100 * lo)}–${Math.round(100 * hi)}%)`
}

export function mean(xs: number[]) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN
}

/** Odchylenie standardowe próby. */
export function sd(xs: number[]) {
  if (xs.length < 2) return NaN
  const m = mean(xs)
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1))
}

/** d' = (średnia zajęta − średnia pusta) / odchylenie pustej. */
export function dPrime(occupied: number[], empty: number[]) {
  return (mean(occupied) - mean(empty)) / sd(empty)
}

/** Pole pod krzywą ROC (statystyka Manna–Whitneya, remisy liczone po połowie). */
export function auc(positive: number[], negative: number[]) {
  if (!positive.length || !negative.length) return NaN
  const all = [
    ...positive.map((v) => ({ v, pos: true })),
    ...negative.map((v) => ({ v, pos: false })),
  ].sort((a, b) => a.v - b.v)
  let rankSum = 0
  for (let i = 0; i < all.length;) {
    let j = i
    while (j < all.length && all[j].v === all[i].v) j++
    const rank = (i + j + 1) / 2 // średnia rang 1-bazowych i+1..j
    for (let k = i; k < j; k++) if (all[k].pos) rankSum += rank
    i = j
  }
  const np = positive.length
  return (rankSum - (np * (np + 1)) / 2) / (np * negative.length)
}

/** Górna granica częstości przy zerze zdarzeń w czasie `hours` (reguła trzech, 95%). */
export function ruleOfThree(hours: number) {
  return hours > 0 ? 3 / hours : NaN
}
