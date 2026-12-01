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
  noiseFloor: number
  channel: number
  /** znacznik czasu z ESP32 w mikrosekundach */
  localTimestamp: number
  /** amplituda na użytecznych podnośnych LLTF, uporządkowana od -26 do +26 (bez DC) */
  amplitude: Float32Array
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

export const SUBCARRIER_COUNT = USEFUL_SUBCARRIERS.length

export function parseCsiLine(line: string): CsiFrame | null {
  if (!line.startsWith("CSI_DATA")) return null
  const open = line.indexOf("[")
  const close = line.lastIndexOf("]")
  if (open < 0 || close < open) return null

  const meta = line.slice(0, open).split(",")
  if (meta.length < 25) return null

  const raw = line
    .slice(open + 1, close)
    .trim()
    .split(/\s+/)
    .map(Number)
  if (raw.length < 128 || raw.some(Number.isNaN)) return null

  // Każda podnośna to para (część urojona, część rzeczywista).
  const amplitude = new Float32Array(SUBCARRIER_COUNT)
  USEFUL_SUBCARRIERS.forEach((sc, i) => {
    amplitude[i] = Math.hypot(raw[2 * sc], raw[2 * sc + 1])
  })

  return {
    mac: meta[2],
    rssi: Number(meta[3]),
    sigMode: Number(meta[5]),
    bandwidth: Number(meta[7]),
    noiseFloor: Number(meta[14]),
    channel: Number(meta[16]),
    localTimestamp: Number(meta[18]),
    amplitude,
  }
}

/** Ramki różnych typów mają inne wzmocnienie i profil, więc nie wolno ich mieszać w jednym oknie. */
export function frameType(frame: CsiFrame) {
  const mode = frame.sigMode === 1 ? "HT" : "legacy"
  return `${mode}${frame.bandwidth === 1 ? "40" : "20"}`
}
