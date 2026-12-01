import { frameType, type CsiFrame } from "./parse"

// Wybór ramek do analizy. Firmware podaje CSI z każdej odebranej ramki, więc:
// - ramki od innych nadawców (np. ESP32 innych zespołów na naszym kanale) są odrzucane,
// - z ramek naszego nadajnika bierzemy jeden typ: HT40 i legacy różnią się wzmocnieniem (~6 dB)
//   i profilem, więc ich mieszanie wygląda jak ruch.

const LOCK_FRAMES = 20
/** Kandydat musi nadać LOCK_FRAMES ramek w tym czasie: nasz nadajnik daje 50 pkt/s, przypadkowe urządzenia pojedyncze ramki. */
const LOCK_WINDOW_MS = 2000
/** Gdy przez tyle czasu nie ma ramek zablokowanego typu, a nadajnik nadaje, wybieramy typ od nowa. */
const RELOCK_MS = 5000

export type Verdict =
  "accepted" | "foreign" | "other-type" | "locking" | "retry"

/**
 * Ramka od naszego nadajnika szybciej niż to po poprzedniej to jego ponowienie (nie dostał potwierdzenia):
 * po firmware ze stałą prędkością ~9% ramek przychodzi ~0,85 ms po oryginale (2026-12-01). CSI jest poprawne,
 * ale pomijamy je, żeby próbkowanie zostało równą siatką co 20 ms. Przy większej liczbie ramek na sekundę
 * odstęp musi być mniejszy niż połowa okresu nadawania (przy 200 pkt/s ramki przychodzą co 5 ms).
 */
export const RETRY_GAP_US = 5000

export class FrameFilter {
  txMac: string | null
  frameType: string | null = null
  private seen = new Map<string, number[]>()
  private lastAccepted = 0
  private lastAcceptedEsp: number | null = null

  constructor(
    txMac?: string,
    private readonly acceptAllTypes = false,
    private readonly retryGapUs = RETRY_GAP_US
  ) {
    this.txMac = txMac ?? null
  }

  classify(frame: CsiFrame, now: number): Verdict {
    if (this.txMac && frame.mac !== this.txMac) return "foreign"
    const type = frameType(frame)

    if (this.txMac && (this.acceptAllTypes || type === this.frameType)) {
      const gap =
        this.lastAcceptedEsp === null
          ? Infinity
          : frame.localTimestamp - this.lastAcceptedEsp
      if (gap >= 0 && gap < this.retryGapUs) return "retry"
      this.lastAccepted = now
      this.lastAcceptedEsp = frame.localTimestamp
      return "accepted"
    }
    if (this.txMac && this.frameType && now - this.lastAccepted < RELOCK_MS) {
      return "other-type"
    }

    // Blokada: pierwszy nadawca (i typ ramki), od którego przyjdzie LOCK_FRAMES ramek w LOCK_WINDOW_MS.
    if (this.txMac && this.frameType) this.frameType = null
    const key = `${frame.mac}|${type}`
    const times = (this.seen.get(key) ?? []).filter(
      (t) => now - t < LOCK_WINDOW_MS
    )
    times.push(now)
    this.seen.set(key, times)
    if (times.length >= LOCK_FRAMES) {
      this.txMac = frame.mac
      this.frameType = type
      this.lastAccepted = now
      this.seen.clear()
    }
    return "locking"
  }
}
