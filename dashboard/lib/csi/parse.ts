// Parser linii CSI_DATA z ESP32-CSI-Tool (format CSV, nagłówek drukowany przez firmware):
// type,role,mac,rssi,rate,sig_mode,mcs,bandwidth,smoothing,not_sounding,aggregation,stbc,
// fec_coding,sgi,noise_floor,ampdu_cnt,channel,secondary_channel,local_timestamp,ant,sig_len,
// rx_state,real_time_set,real_timestamp,len,CSI_DATA

export type CsiFrame = {
  mac: string
  rssi: number
  /** 0 = legacy (802.11a/g), 1 = HT (802.11n) */
  sigMode: number
  /** 0 = 20 MHz, 1 = 40 MHz */
  bandwidth: number
  /** indeks MCS ramki HT (dla legacy bez znaczenia); rośnie, gdy kontrola prędkości nadajnika widzi lepsze łącze */
  mcs: number
  noiseFloor: number
  channel: number
  /** znacznik czasu z ESP32 w mikrosekundach */
  localTimestamp: number
  /** amplituda na użytecznych podnośnych LLTF, uporządkowana od -26 do +26 (bez DC) */
  amplitude: Float32Array
  /**
   * oczyszczona faza (rad) na tych samych podnośnych: bez nachylenia (opóźnienie, SFO) i bez stałego offsetu (CFO),
   * czyli tylko nieliniowa reszta kształtu kanału, bliska 0 (patrz `sanitizePhase`)
   */
  phase: Float32Array
  /** surowy bufor CSI z linii (128 × int8, pary urojona/rzeczywista), dla algorytmów porównawczych */
  raw: Int8Array
}

// Firmware (SHOULD_COLLECT_ONLY_LLTF) wypisuje tylko pierwsze 128 bajtów, czyli LLTF, także dla ramek HT40.
// LLTF ma 64 podnośne, z czego 52 niosą dane (-26..-1, +1..+26).
// Przy naszym AP (secondary_channel = below) bufor jest ułożony jako -32..31:
// zmierzone zera na indeksach 2..5 i 59..63 (pasmo ochronne), DC na indeksie 32,
// a pierwsze 2 pary to śmieci. Kolejność z dokumentacji ESP-IDF (0..31, -32..-1) tu nie pasuje.
const USEFUL_SUBCARRIERS = [
  ...Array.from({ length: 26 }, (_, i) => 6 + i), // -26..-1
  ...Array.from({ length: 26 }, (_, i) => 33 + i), // +1..+26
]
// AP w HT20 (firmware z firmware/esp32-csi-tool, secondary_channel = 0): bufor LLTF w kolejności z dokumentacji
// 0..31, -32..-1 (DC na indeksie 0, pasmo ochronne 27..37). Pierwsze słowo bufora (indeksy 0–1) to zawsze śmieci
// (first_word_invalid), więc podnośna +1 (indeks 1) jest odtwarzana jako średnia sąsiadów -1 i +2.
const USEFUL_SUBCARRIERS_HT20 = [
  ...Array.from({ length: 26 }, (_, i) => 38 + i), // -26..-1
  ...Array.from({ length: 26 }, (_, i) => 1 + i), // +1..+26 (+1 nieważna)
]
const PLUS_ONE = 26 // pozycja podnośnej +1 w tablicy amplitud

export const SUBCARRIER_COUNT = USEFUL_SUBCARRIERS.length

const MAC = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/
/** Pola metadanych przed „[”: 25 kolumn nagłówka i pusty element po końcowym przecinku. */
const META_FIELDS = 26
const CSI_VALUES = 128

/**
 * Ścisła walidacja, bo port czasem skleja linie (np. „...,-97,0,13,CSI_DATA,AP,...”): taka linia miała
 * przesunięte pola i dawała fałszywy „restart odbiornika” (NaN jako czas) albo amplitudy z dwóch ramek (2026-12-01).
 */
export function parseCsiLine(line: string): CsiFrame | null {
  if (line.startsWith("CSIX,")) return parseCompactLine(line)
  if (!line.startsWith("CSI_DATA") || line.indexOf("CSI_DATA", 1) !== -1)
    return null
  const open = line.indexOf("[")
  const close = line.indexOf("]")
  if (open < 0 || close < open || close !== line.length - 1) return null

  const meta = line.slice(0, open).split(",")
  // MAC małymi literami (np. strumień z innego firmware) sprowadzamy do zapisu z ESP32-CSI-Tool.
  if (meta[2]) meta[2] = meta[2].toUpperCase()
  if (
    meta.length !== META_FIELDS ||
    meta[META_FIELDS - 1] !== "" ||
    !MAC.test(meta[2])
  )
    return null
  const fields = [3, 5, 6, 7, 14, 16, 18].map((i) => meta[i])
  // Puste pole dałoby Number("") = 0 (np. RSSI 0 dBm), więc odrzucamy je przed konwersją.
  if (fields.some((f) => f.trim() === "")) return null
  const numbers = fields.map(Number)
  if (numbers.some((n) => !Number.isFinite(n))) return null
  if (numbers[0] > 0 || numbers[0] < -110) return null
  const secondaryChannel = Number(meta[17])
  if (![0, 1, 2].includes(secondaryChannel)) return null

  const raw = line
    .slice(open + 1, close)
    .trim()
    .split(/\s+/)
    .map(Number)
  if (
    raw.length !== CSI_VALUES ||
    raw.some((v) => !Number.isInteger(v) || v < -128 || v > 127)
  )
    return null

  const [rssi, sigMode, mcs, bandwidth, noiseFloor, channel, localTimestamp] =
    numbers
  return toFrame(
    {
      mac: meta[2],
      rssi,
      sigMode,
      mcs,
      bandwidth,
      noiseFloor,
      channel,
      localTimestamp,
    },
    secondaryChannel,
    raw
  )
}

/**
 * Zwarta linia z naszego firmware (od 2026-12-01, potrzebna powyżej ~150 ramek/s przy 921600 bd):
 * `CSIX,mac,rssi,sig_mode,mcs,cwb,noise_floor,channel,secondary_channel,local_timestamp,len,hex`,
 * gdzie hex to 128 bajtów CSI (int8 w kodzie uzupełnień do dwóch), po 2 znaki. Sklejona linia ma inną liczbę pól
 * albo znaki spoza hex, więc odpada tak jak w formacie CSI_DATA.
 */
function parseCompactLine(line: string): CsiFrame | null {
  const f = line.split(",")
  if (f.length !== 12) return null
  const mac = f[1].toUpperCase()
  if (!MAC.test(mac)) return null
  if (f.slice(2, 11).some((x) => x.trim() === "")) return null
  const numbers = f.slice(2, 11).map(Number)
  if (numbers.some((n) => !Number.isFinite(n))) return null
  const [
    rssi,
    sigMode,
    mcs,
    bandwidth,
    noiseFloor,
    channel,
    secondary,
    localTimestamp,
    len,
  ] = numbers
  if (rssi > 0 || rssi < -110 || ![0, 1, 2].includes(secondary)) return null
  const hex = f[11]
  if (
    len !== CSI_VALUES ||
    hex.length !== 2 * CSI_VALUES ||
    !/^[0-9a-f]+$/i.test(hex)
  )
    return null
  const raw = new Int8Array(CSI_VALUES)
  for (let i = 0; i < CSI_VALUES; i++)
    raw[i] = (parseInt(hex.slice(2 * i, 2 * i + 2), 16) << 24) >> 24
  return toFrame(
    { mac, rssi, sigMode, mcs, bandwidth, noiseFloor, channel, localTimestamp },
    secondary,
    raw
  )
}

/** Amplitudy użytecznych podnośnych z surowego bufora LLTF (układ zależy od secondary_channel). */
function toFrame(
  meta: Omit<CsiFrame, "amplitude" | "phase" | "raw">,
  secondaryChannel: number,
  raw: ArrayLike<number>
): CsiFrame {
  // Każda podnośna to para (część urojona, część rzeczywista).
  const amplitude = new Float32Array(SUBCARRIER_COUNT)
  const re = new Float64Array(SUBCARRIER_COUNT)
  const im = new Float64Array(SUBCARRIER_COUNT)
  const ht20 = secondaryChannel === 0
  for (const [i, sc] of (ht20
    ? USEFUL_SUBCARRIERS_HT20
    : USEFUL_SUBCARRIERS
  ).entries()) {
    im[i] = raw[2 * sc]
    re[i] = raw[2 * sc + 1]
    amplitude[i] = Math.hypot(re[i], im[i])
  }
  if (ht20)
    amplitude[PLUS_ONE] =
      (amplitude[PLUS_ONE - 1] + amplitude[PLUS_ONE + 1]) / 2
  const phase = sanitizePhase(re, im, ht20 ? PLUS_ONE : -1)

  return { ...meta, amplitude, phase, raw: Int8Array.from(raw) }
}

/** numer podnośnej (-26..-1, +1..+26) na pozycji `i` tablic amplitudy i fazy */
const subcarrierNumber = (i: number) => (i < 26 ? i - 26 : i - 25)

/**
 * Faza z ESP32 ma w każdej ramce losowe nachylenie po podnośnych (opóźnienie wykrycia pakietu, SFO) i losowy offset
 * (CFO, brak wspólnego zegara TX i RX), więc surowa jest bezużyteczna. Do tego połówki pasma (podnośne ujemne
 * i dodatnie) mają osobne offsety: na nagraniu 2026-12-01 różnica średnio −2,25 rad, skacząca o 0,42 rad (std)
 * między ramkami w pustej strefie. Wszystko usuwamy w dziedzinie zespolonej, bez rozwijania fazy (unwrap myli się
 * o 2π przy słabym sygnale):
 * 1. nachylenie = kąt sumy h[k+1]·conj(h[k]) po sąsiednich podnośnych w obrębie połówek (ważony amplitudą),
 * 2. obrót h[k] o −nachylenie·k, a potem każdej połówki o kąt sumy jej podnośnych (offset połówki),
 * 3. faza reszty: kąt każdej podnośnej, bliski 0, więc bez przeskoków o 2π.
 * `skip`: pozycja nieważnej podnośnej (HT20: +1), pomijana w sumach i odtwarzana jako sąsiad +2.
 */
export function sanitizePhase(re: Float64Array, im: Float64Array, skip = -1) {
  const n = re.length
  const half = n / 2
  let sr = 0
  let si = 0
  for (let k = 0; k + 1 < n; k++) {
    if (k === skip || k + 1 === skip || k === half - 1) continue
    // h[k+1] · conj(h[k])
    sr += re[k + 1] * re[k] + im[k + 1] * im[k]
    si += im[k + 1] * re[k] - re[k + 1] * im[k]
  }
  const slope = Math.atan2(si, sr)
  const rr = new Float64Array(n)
  const ri = new Float64Array(n)
  const cr = [0, 0]
  const ci = [0, 0]
  for (let k = 0; k < n; k++) {
    const a = -slope * subcarrierNumber(k)
    const c = Math.cos(a)
    const s = Math.sin(a)
    rr[k] = re[k] * c - im[k] * s
    ri[k] = re[k] * s + im[k] * c
    if (k === skip) continue
    cr[+(k >= half)] += rr[k]
    ci[+(k >= half)] += ri[k]
  }
  const offset = [0, 1].map((h) => Math.atan2(ci[h], cr[h]))
  const phase = new Float32Array(n)
  for (let k = 0; k < n; k++) {
    const a = Math.atan2(ri[k], rr[k]) - offset[+(k >= half)]
    phase[k] = Math.atan2(Math.sin(a), Math.cos(a))
  }
  // +1 jest pierwszą podnośną górnej połówki, więc ma tylko sąsiada +2 po tej samej stronie offsetu
  if (skip >= 0 && skip + 1 < n) phase[skip] = phase[skip + 1]
  return phase
}

/** Ramki różnych typów mają inne wzmocnienie i profil, więc nie wolno ich mieszać w jednym oknie. */
export function frameType(frame: CsiFrame) {
  const mode = frame.sigMode === 1 ? "HT" : "legacy"
  return `${mode}${frame.bandwidth === 1 ? "40" : "20"}`
}
