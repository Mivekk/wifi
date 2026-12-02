// Jakość toru danych z zegara ESP32 (local_timestamp zaakceptowanych ramek): efektywny packet rate, straty
// i najdłuższa przerwa w oknie ostatniej sekundy. Ten sam kod liczy na żywo (engine.ts) i offline (replay.ts),
// więc wartości z obu torów są porównywalne.
//
// Ramka jest „zgubiona”, gdy odstęp od poprzedniej przekracza 1,5 okresu nadawania: strat jest wtedy
// round(odstęp / okres) − 1. Odstęp ≥ DATA_GAP_US to przerwa w danych (restart, odłączona płytka), a nie straty.
// Ponowienia odrzucone przez FrameFilter nie trafiają tutaj, więc nie psują siatki.

/** Odstęp, od którego liczymy przerwę w danych zamiast strat. */
export const DATA_GAP_US = 3_000_000
const WINDOW_MS = 1000
const WRAP_US = 2 ** 32

export type LinkWindow = {
  /** zaakceptowane ramki w ostatniej sekundzie */
  rate: number
  /** ramki zgubione w ostatniej sekundzie */
  lost: number
  /** najdłuższy odstęp między ramkami w ostatniej sekundzie (ms); 0 przy mniej niż dwóch ramkach */
  maxGapMs: number
}

export class LinkStats {
  /** łączne straty i przerwy w danych od początku */
  lostTotal = 0
  dataGaps = 0
  private readonly periodUs: number
  private prevEsp: number | null = null
  private recent: { t: number; lost: number; gapUs: number }[] = []

  constructor(rate: number) {
    this.periodUs = 1e6 / rate
  }

  /** Zaakceptowana ramka: `esp` to local_timestamp (µs), `now` to czas zegara detektorów (ms). */
  push(esp: number, now: number) {
    let gap = 0
    let lost = 0
    if (this.prevEsp !== null) {
      gap = esp - this.prevEsp
      // przekręcenie licznika 2^32 µs (~71 min) to nie cofnięcie zegara
      if (gap < 0 && this.prevEsp > WRAP_US - DATA_GAP_US) gap += WRAP_US
      if (gap < 0 || gap >= DATA_GAP_US) {
        // restart odbiornika (zegar cofnięty) albo długa przerwa: nie straty
        this.dataGaps++
        gap = 0
      } else if (gap > 1.5 * this.periodUs) {
        lost = Math.round(gap / this.periodUs) - 1
        this.lostTotal += lost
      }
    }
    this.prevEsp = esp
    this.recent.push({ t: now, lost, gapUs: gap })
  }

  window(now: number): LinkWindow {
    let old = 0
    while (old < this.recent.length && this.recent[old].t <= now - WINDOW_MS)
      old++
    if (old) this.recent.splice(0, old)
    // odstęp i straty przypisujemy ramce, która przerwę kończy
    let lost = 0
    let maxGap = 0
    for (const r of this.recent) {
      lost += r.lost
      maxGap = Math.max(maxGap, r.gapUs)
    }
    return {
      rate: this.recent.length,
      lost,
      maxGapMs: Math.round(maxGap / 100) / 10,
    }
  }
}
