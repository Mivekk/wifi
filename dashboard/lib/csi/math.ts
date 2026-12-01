// Drobne funkcje numeryczne wspólne dla detektorów.

/** Amplituda podzielona przez średnią ramki: usuwa skoki wzmocnienia AGC, zostaje kształt kanału. */
export function normalize(amplitude: Float32Array) {
  let sum = 0
  for (const a of amplitude) sum += a
  const mean = sum / amplitude.length || 1
  return amplitude.map((a) => a / mean)
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>) {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

export function std(xs: ArrayLike<number>) {
  let mean = 0
  for (let i = 0; i < xs.length; i++) mean += xs[i] / xs.length
  let s = 0
  for (let i = 0; i < xs.length; i++) s += (xs[i] - mean) ** 2
  return Math.sqrt(s / xs.length)
}

export function median(xs: number[]) {
  return quantile(xs, 0.5)
}

/** Kwantyl z interpolacją liniową między sąsiednimi wartościami. */
export function quantile(xs: number[], q: number) {
  const s = [...xs].sort((a, b) => a - b)
  const pos = (s.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return s[lo] + (s[hi] - s[lo]) * (pos - lo)
}
