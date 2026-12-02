import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

import { ReadlineParser, SerialPort } from "serialport"

import { ActivityAnalyzer, type ActivitySnapshot } from "./activity"
import { MotionDetector } from "./detector"
import { FrameFilter, RETRY_GAP_US } from "./filter"
import { frameType, parseCsiLine, type CsiFrame } from "./parse"
import type { Localization } from "./localize"
import { PresenceDetector } from "./presence"
import { CALIBRATION_DELAY_MS, CALIBRATION_MS } from "./timing"

// Silnik CSI: jeden na proces serwera. Czyta port odbiornika (albo strumień WebSocket z zewnętrznego serwera płytek),
// filtruje ramki, przepuszcza je przez detektor ruchu i detektor obecności, a co TICK_MS rozsyła paczkę danych
// do przeglądarek.
// Czarna skrzynka: ostatnie JOURNAL_MS (10 min) surowych linii CSI i zdarzeń (kalibracja, punkty, zmiany stanu)
// można zrzucić do data/dumps (POST /api/dump), żeby odtworzyć problem w `pnpm eval` lub analizie.
// Uwaga: singleton przeżywa przeładowania w `next dev`, więc zmiany w lib/csi wymagają restartu serwera.

const PORT = process.env.CSI_PORT ?? "/dev/ttyUSB0"
const BAUD = Number(process.env.CSI_BAUD ?? 921600)
/** MAC nadajnika; jeśli brak, filtr zablokuje się na pierwszym nadawcy, od którego przyjdzie 20 ramek */
const FIXED_TX_MAC = process.env.CSI_TX_MAC?.toUpperCase()
/**
 * Zamiast portu szeregowego: strumień linii `czas_ms,płytka,CSI_DATA,...` z zewnętrznego serwera płytek (WebSocket).
 * Adres razem z tokenem trzymamy w dashboard/.env.local (poza gitem).
 */
const WS_URL = process.env.CSI_WS_URL
/** płytka odbierająca ze strumienia (druga kolumna: port lub MAC); bez niej pierwsza, która przyśle CSI */
const WS_RX = process.env.CSI_WS_RX?.toUpperCase()
/** Po tylu ms bez ramek od wybranej płytki albo nadajnika (np. zmiana ról na serwerze) wybieramy je od nowa. */
const RELOCK_MS = 5000
/**
 * Strumień bez żadnej wiadomości przez tyle ms łączymy od nowa: przez ngrok połączenie potrafi zawisnąć
 * bez zamknięcia. Gdy żadna płytka nie odbiera, serwer nic nie wysyła, więc wtedy po prostu ponawiamy co 15 s.
 */
const WS_SILENCE_MS = 15_000
/**
 * Ramek na sekundę od nadajnika. Okna detektorów liczone w ramkach skalujemy, żeby trwały tyle co przy 50 pkt/s
 * (bloki ~100 ms, okna 2–6 s), a do przeglądarki wysyłamy co RATE/50 ramkę, bo historia wykresów jest na 50 pkt/s.
 */
const RATE = Number(process.env.CSI_RATE ?? 50)
const RATE_SCALE = RATE / 50
const scaled = (frames: number) => Math.max(1, Math.round(frames * RATE_SCALE))
const CHART_STEP = scaled(1)

const TICK_MS = 100
const RECONNECT_MS = 2000
/**
 * Skok cechy ruchu w kalibracji (maksimum / mediana) ponad tyle = ktoś przeszedł przez strefę.
 * Spokojne okna w hali: 1,8–2,0; okna z częściowym ruchem do 7,3 (zrzuty 2026-12-01). Próg tylko dla wyraźnych przypadków.
 */
const CALIBRATION_BURST_LIMIT = 3.5
/** Przerwa w ramkach od nadajnika, po której kalibracja może być nieaktualna (np. przestawione płytki). */
const STALE_GAP_MS = 10_000
const JOURNAL_MS = 10 * 60_000
const DUMP_DIR =
  process.env.CSI_DUMP_DIR ?? path.resolve(process.cwd(), "..", "data", "dumps")

export type EngineStatus = {
  port: string
  connected: boolean
  error: string | null
  txMac: string | null
  calibrating: boolean
  calibrated: boolean
  /** odliczanie kalibracji: najpierw czas na odejście, potem pomiar */
  calibration: { phase: "leave" | "measure"; remainingS: number } | null
  /** ostrzeżenie dla użytkownika (zła lub nieaktualna kalibracja) */
  warning: string | null
}

export type Tick = {
  status: EngineStatus
  stats: {
    rate: number
    foreignRate: number
    foreignTotal: number
    /** linie CSI odrzucone przez walidację (uszkodzone na porcie szeregowym) na sekundę i łącznie */
    rejectedRate: number
    /** ponowienia ramek nadajnika na sekundę (pomijane) */
    retryRate: number
    rejectedTotal: number
    /** ramki/s od naszego nadajnika według typu (HT40, legacy20, ...) */
    types: Record<string, number>
    rssi: number | null
    noiseFloor: number | null
    channel: number | null
  }
  motion: {
    score: number | null
    alarm: boolean
    channels: { amp: number | null; rssi: number | null }
  }
  presence: {
    score: number | null
    present: boolean
    channels: {
      shape: number | null
      rssi: number | null
      micro: number | null
      anchor: number | null
      /** wzrost trybu transmisji (MCS) nadajnika ponad kalibrację */
      rate: number | null
    }
    /**
     * Rozkład pozycji, liczony cały czas po kalibracji (gdy strefa pusta, to tylko podgląd modelu).
     * x, y: najbardziej prawdopodobna komórka we współrzędnych mapy 0..1 (lib/csi/zone.ts);
     * heatmap: GRID × GRID prawdopodobieństw przeskalowanych do maksimum 1 (wiersz = y).
     */
    estimate: {
      x: number
      y: number
      confidence: number
      heatmap: number[]
    } | null
    /** błąd przewidywania kolejnych punktów przed ich nauczeniem (w odległościach nadajnik–odbiornik) */
    curve: number[]
    anchors: { id: number; x: number; y: number }[]
    learning: {
      x: number
      y: number
      phase: "go" | "hold"
      remainingS: number
    } | null
  }
  /** tempo zmian CSI: widmo zmian w czasie, rodzaj ruchu i źródła okresowe (lib/csi/activity.ts) */
  activity: ActivitySnapshot
  /** znormalizowane amplitudy ramek odebranych od ostatniego ticku */
  frames: number[][]
  /** wynik ruchu i obecności dla tych samych ramek */
  scores: number[]
  presenceScores: number[]
  baseline: number[] | null
}

type Listener = (tick: Tick) => void

class CsiEngine {
  private port: SerialPort | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private listeners = new Set<Listener>()
  private status = { connected: false, error: null as string | null }

  private ws: WebSocket | null = null
  /** płytka odbierająca wybrana ze strumienia WebSocket i czas jej ostatniej ramki CSI */
  private wsRx: string | null = WS_RX ?? null
  private wsRxAt = 0
  /** ostatnia wiadomość ze strumienia (do wykrycia zawieszonego połączenia) */
  private wsMessageAt = 0
  private chartCounter = 0

  // Wszystkie typy ramek naszego nadajnika: detektory same rozdzielają profile typów.
  private filter = this.newFilter()
  private motion = new MotionDetector({
    calibrationMs: CALIBRATION_MS,
    blockFrames: scaled(5),
    typeMeanFrames: scaled(500),
  })
  private presence = new PresenceDetector({
    blockFrames: scaled(5),
    adaptFrames: scaled(1500),
  })
  private activity = new ActivityAnalyzer({ rate: RATE })
  private last: CsiFrame | null = null
  private pendingFrames: number[][] = []
  private pendingScores: number[] = []
  private pendingPresence: number[] = []
  private ownTimes: number[] = []
  private ownTypes: { t: number; type: string }[] = []
  private foreignTimes: number[] = []
  private foreignTotal = 0
  private rejectedTimes: number[] = []
  private retryTimes: number[] = []
  private rejectedTotal = 0
  private journal: { t: number; text: string }[] = []
  private wasPresent = false
  private wasAlarm = false
  private calibrationStartsAt: number | null = null
  private wasCalibrating = false
  private calibrationUntil = 0
  private stale: string | null = null
  private lastEsp: number | null = null
  private lastFrameAt = 0

  constructor() {
    this.connect()
    setInterval(() => this.flush(), TICK_MS)
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /**
   * Kalibracja pustej strefy (próg ruchu i profil odniesienia obecności) tylko na żądanie: po CALIBRATION_DELAY_MS
   * na odejście. Kalibracja automatyczna przy starcie wypadała przy przestawianiu płytek i dawała złe progi
   * (zrzut 2026-12-01: obecność ani razu nie włączyła się mimo ruchu w strefie).
   */
  calibrate(): string | null {
    const now = Date.now()
    if (now - this.lastFrameAt > 2000)
      return "Brak ramek od nadajnika: kalibracja nie ma z czego liczyć."
    if (this.calibrationStatus(now)) return "Kalibracja już trwa."
    if (this.presence.learningStatus(now))
      return "Trwa uczenie punktu: poczekaj, aż się skończy."
    this.log("calibration_requested")
    this.calibrationStartsAt = now + CALIBRATION_DELAY_MS
    return null
  }

  private startCalibration(now: number) {
    this.log("calibration", { ms: CALIBRATION_MS })
    this.calibrationStartsAt = null
    this.calibrationUntil = now + CALIBRATION_MS
    this.stale = null
    this.motion.calibrate(now, CALIBRATION_MS)
    this.presence.calibrate(now, CALIBRATION_MS)
    this.activity.calibrate(now, CALIBRATION_MS)
  }

  /** Uczy odcisk punktu mapy (x, y w 0..1): czas na dojście, potem pomiar w bezruchu. */
  learnAnchor(x: number, y: number): string | null {
    if (this.calibrationStatus(Date.now()))
      return "Trwa kalibracja: punkt można nauczyć po jej zakończeniu."
    if (Date.now() - this.lastFrameAt > 2000) return "Brak ramek od nadajnika."
    this.log("learn", { x, y })
    this.presence.learn(Date.now(), x, y)
    return null
  }

  clearAnchors() {
    this.log("clear_anchors")
    this.presence.clearAnchors()
  }

  /** Zapisuje czarną skrzynkę do pliku; zwraca ścieżkę względem katalogu repozytorium. */
  dump() {
    mkdirSync(DUMP_DIR, { recursive: true })
    const file = path.join(
      DUMP_DIR,
      `${new Date().toISOString().replace(/[:.]/g, "-")}.log`
    )
    writeFileSync(file, this.journal.map((e) => e.text).join("\n") + "\n")
    return path.relative(path.resolve(process.cwd(), ".."), file)
  }

  /** Zdarzenie w czarnej skrzynce; `esp` pozwala dopasować je do znaczników czasu ramek CSI. */
  private log(event: string, data: Record<string, unknown> = {}) {
    const t = Date.now()
    const esp = this.last?.localTimestamp ?? null
    this.journal.push({
      t,
      text: `#EVENT ${JSON.stringify({ t, esp, event, ...data })}`,
    })
  }

  /** Filtr ramek; odstęp ponowień mniejszy niż połowa okresu nadawania (przy 200 pkt/s ramki są co 5 ms). */
  private newFilter() {
    return new FrameFilter(
      FIXED_TX_MAC,
      true,
      Math.min(RETRY_GAP_US, 300_000 / RATE)
    )
  }

  private connect() {
    if (WS_URL) return this.connectWs(WS_URL)
    const port = new SerialPort({ path: PORT, baudRate: BAUD, autoOpen: false })
    this.port = port
    const parser = port.pipe(new ReadlineParser({ delimiter: "\n" }))
    // Zdarzenia ze starego, porzuconego portu są ignorowane.
    parser.on(
      "data",
      (line: string) => this.port === port && this.onLine(line.trim())
    )
    port.on("close", () => this.port === port && this.retry("port zamknięty"))
    port.on("error", (err) => this.port === port && this.retry(err.message))
    port.open((err) => {
      if (this.port !== port) return
      if (err) return this.retry(err.message)
      // Nie resetujemy płytki przez RTS/DTR: serialport przestawia te linie po kolei
      // i wpychało to ESP32 w tryb wgrywania (2026-12-01).
      this.status.connected = true
      this.status.error = null
    })
  }

  private connectWs(url: string) {
    const ws = new WebSocket(url)
    this.ws = ws
    ws.onopen = () => {
      if (this.ws !== ws) return
      this.wsMessageAt = Date.now()
      this.status.connected = true
      this.status.error = null
    }
    ws.onmessage = (e) => {
      if (this.ws !== ws) return
      this.wsMessageAt = Date.now()
      for (const line of String(e.data).split("\n"))
        this.onStreamLine(line.trim())
    }
    ws.onclose = (e) =>
      this.ws === ws && this.retry(`WebSocket zamknięty (kod ${e.code})`)
  }

  /**
   * Linia strumienia: `czas_ms,płytka,linia`. Dalej idzie CSI tylko jednej płytki odbierającej (CSI z kilku
   * odbiorników naraz pomieszałoby kanały i zegary). Inne linie (zdarzenia serwera) trafiają do czarnej skrzynki.
   */
  private onStreamLine(line: string) {
    const a = line.indexOf(",")
    const b = line.indexOf(",", a + 1)
    if (a < 0 || b < 0) return
    const rx = line.slice(a + 1, b).toUpperCase()
    const rest = line.slice(b + 1)
    const now = Date.now()
    if (!rest.startsWith("CSI_DATA")) {
      this.journal.push({ t: now, text: `#LOG ${line}` })
      return
    }
    if (this.wsRx !== rx) {
      // pierwsza płytka z CSI albo zmiana ról: wybrana płytka (bez stałej CSI_WS_RX) długo milczy
      if (this.wsRx && (WS_RX || now - this.wsRxAt < RELOCK_MS)) return
      this.log("rx_selected", { rx })
      if (this.wsRx && this.motion.calibrated)
        this.stale = `Zmiana płytki odbierającej na ${rx}`
      this.wsRx = rx
      this.lastEsp = null
      if (!FIXED_TX_MAC) this.filter = this.newFilter()
    }
    this.wsRxAt = now
    this.onLine(rest)
  }

  // Dock USB potrafi zgubić płytkę, więc po błędzie próbujemy ponownie zamiast się poddać.
  private retry(reason: string) {
    this.status.connected = false
    this.status.error = reason
    if (this.reconnectTimer) return
    const old = this.port
    this.port = null
    if (old?.isOpen) old.close(() => {})
    const oldWs = this.ws
    this.ws = null
    oldWs?.close()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, RECONNECT_MS)
  }

  private onLine(line: string) {
    const now = Date.now()
    if (!line) return
    const frame = parseCsiLine(line)
    if (!frame) {
      // Linia CSI, która nie przeszła walidacji (uszkodzona/sklejona), albo komunikat odbiornika
      // (np. logi startowe po restarcie). Oba trafiają do czarnej skrzynki do analizy jakości łącza.
      const csi = line.includes("CSI_DATA") || line.startsWith("CSIX")
      if (csi) {
        this.rejectedTimes.push(now)
        this.rejectedTotal++
      }
      this.journal.push({ t: now, text: `${csi ? "#REJECT" : "#LOG"} ${line}` })
      return
    }
    this.journal.push({ t: now, text: line })

    // Nadajnik zablokowany przez filtr przestał nadawać, a nadaje inny (np. zmiana ról): blokujemy się od nowa.
    if (
      !FIXED_TX_MAC &&
      this.filter.txMac &&
      frame.mac !== this.filter.txMac &&
      now - this.lastFrameAt > RELOCK_MS
    ) {
      this.log("tx_relock", { from: this.filter.txMac })
      this.filter = this.newFilter()
    }
    const verdict = this.filter.classify(frame, now)
    if (verdict === "retry") this.retryTimes.push(now)
    if (verdict === "foreign") {
      this.foreignTimes.push(now)
      this.foreignTotal++
    }
    if (verdict !== "accepted") return
    this.checkReceiverRestart(frame.localTimestamp)
    this.lastFrameAt = now

    this.ownTimes.push(now)
    this.ownTypes.push({ t: now, type: frameType(frame) })
    this.last = frame
    const norm = this.motion.push(frame, now)
    this.presence.push(frame, now)
    this.activity.push(frame, now)
    if (this.chartCounter++ % CHART_STEP === 0) {
      this.pendingFrames.push(Array.from(norm, round3))
      this.pendingScores.push(
        round3(this.motion.score ?? this.motion.channels.amp.value)
      )
      this.pendingPresence.push(round3(this.presence.score ?? 0))
    }
    if (this.presence.present !== this.wasPresent) {
      this.wasPresent = this.presence.present
      this.log(this.wasPresent ? "presence_on" : "presence_off", {
        channels: this.presence.channels,
      })
    }
    if (this.motion.alarm !== this.wasAlarm) {
      this.wasAlarm = this.motion.alarm
      this.log(this.wasAlarm ? "motion_on" : "motion_off")
    }
  }

  /** Zegar odbiornika (µs od startu) cofnięty = odbiornik się zrestartował; przekręcenie licznika 2^32 to nie restart. */
  private checkReceiverRestart(esp: number) {
    const prev = this.lastEsp
    this.lastEsp = esp
    if (prev === null || esp + 1_000_000 > prev) return
    if (prev > 2 ** 32 - 10_000_000 && esp < 10_000_000) return
    this.log("receiver_restart")
    if (this.motion.calibrated) this.stale = "Odbiornik się zrestartował"
  }

  private calibrationStatus(now: number): EngineStatus["calibration"] {
    if (this.calibrationStartsAt !== null) {
      return {
        phase: "leave",
        remainingS: Math.ceil((this.calibrationStartsAt - now) / 1000),
      }
    }
    if (
      (this.motion.calibrating || this.presence.calibrating) &&
      this.calibrationUntil
    ) {
      return {
        phase: "measure",
        remainingS: Math.max(
          0,
          Math.ceil((this.calibrationUntil - now) / 1000)
        ),
      }
    }
    return null
  }

  private warning(): string | null {
    if (this.stale)
      return `${this.stale}: kalibracja może być nieaktualna. Skalibruj pustą strefę ponownie.`
    if (this.presence.calibrationFailed)
      return `Kalibracja obecności nie powiodła się (${this.presence.calibrationFailed}). Sprawdź nadajnik i skalibruj ponownie.`
    const burst = this.motion.calibrationBurst
    if (
      burst !== null &&
      burst > CALIBRATION_BURST_LIMIT &&
      !this.motion.calibrating
    ) {
      return `Podczas kalibracji ktoś chyba przeszedł przez strefę (skok ruchu ${burst.toFixed(1)}× ponad typowy poziom kalibracji). Powtórz kalibrację, gdy nikogo nie ma w strefie.`
    }
    return null
  }

  private flush() {
    const now = Date.now()
    if (
      this.ws?.readyState === WebSocket.OPEN &&
      now - this.wsMessageAt > WS_SILENCE_MS
    )
      this.retry(`strumień milczy ${WS_SILENCE_MS / 1000} s, łączę ponownie`)
    if (this.calibrationStartsAt !== null && now >= this.calibrationStartsAt)
      this.startCalibration(now)
    // Detektory kończą kalibrację dopiero przy ramce po jej czasie; bez ramek UI wisiałby na „Kalibruję… 0”.
    if (
      this.calibrationUntil &&
      now > this.calibrationUntil + 3000 &&
      (this.motion.calibrating || this.presence.calibrating)
    ) {
      this.calibrationUntil = 0
      this.log("calibration_timeout")
      this.stale = "Kalibracja nie dostała danych od nadajnika"
    }
    if (
      !this.stale &&
      this.motion.calibrated &&
      this.lastFrameAt &&
      now - this.lastFrameAt > STALE_GAP_MS
    ) {
      this.log("data_gap")
      this.stale = "Przerwa w danych od nadajnika"
    }
    // jedno cięcie na tick zamiast shift() na linię (przy 200 linii/s dziennik ma ~120 tys. wpisów)
    let old = 0
    while (old < this.journal.length && this.journal[old].t < now - JOURNAL_MS)
      old++
    if (old) this.journal.splice(0, old)
    const cutoff = now - 1000
    this.ownTimes = this.ownTimes.filter((t) => t > cutoff)
    this.ownTypes = this.ownTypes.filter((f) => f.t > cutoff)
    this.foreignTimes = this.foreignTimes.filter((t) => t > cutoff)
    this.rejectedTimes = this.rejectedTimes.filter((t) => t > cutoff)
    this.retryTimes = this.retryTimes.filter((t) => t > cutoff)
    const types: Record<string, number> = {}
    for (const f of this.ownTypes) types[f.type] = (types[f.type] ?? 0) + 1

    const m = this.motion
    const p = this.presence
    const calibrating = m.calibrating || p.calibrating
    if (this.wasCalibrating && !calibrating) {
      this.log("calibration_done", {
        burst: m.calibrationBurst,
        slowRatio: p.calibrationMotion,
      })
    }
    this.wasCalibrating = calibrating
    const learning = p.learningStatus(now)
    const tick: Tick = {
      status: {
        port: WS_URL
          ? `ws ${new URL(WS_URL).host}${this.wsRx ? ` · RX ${this.wsRx}` : ""}`
          : PORT,
        ...this.status,
        txMac: this.filter.txMac,
        calibrating: this.calibrationStatus(now) !== null,
        calibrated: m.calibrated && p.calibrated,
        calibration: this.calibrationStatus(now),
        warning: this.warning(),
      },
      stats: {
        rate: this.ownTimes.length,
        foreignRate: this.foreignTimes.length,
        foreignTotal: this.foreignTotal,
        rejectedRate: this.rejectedTimes.length,
        retryRate: this.retryTimes.length,
        rejectedTotal: this.rejectedTotal,
        types,
        rssi: this.last?.rssi ?? null,
        noiseFloor: this.last?.noiseFloor ?? null,
        channel: this.last?.channel ?? null,
      },
      motion: {
        score: roundOrNull(m.score),
        alarm: m.alarm,
        channels: {
          amp: roundOrNull(m.channelScore("amp")),
          rssi: m.options.useRssi ? roundOrNull(m.channelScore("rssi")) : null,
        },
      },
      presence: {
        score: roundOrNull(p.score),
        present: p.present,
        channels: {
          shape: roundOrNull(p.channels.shape),
          rssi: roundOrNull(p.channels.rssi),
          micro: roundOrNull(p.channels.micro),
          anchor: roundOrNull(p.channels.anchor),
          rate: roundOrNull(p.channels.rate),
        },
        estimate: toEstimate(p.estimate()),
        curve: p.learningCurve().map(round3),
        anchors: p.anchorList(),
        learning: learning && {
          x: learning.x,
          y: learning.y,
          phase: learning.phase,
          remainingS: Math.ceil(learning.remainingMs / 1000),
        },
      },
      activity: this.activity.snapshot(this.last?.channel ?? null),
      frames: this.pendingFrames,
      scores: this.pendingScores,
      presenceScores: this.pendingPresence,
      baseline: m.baseline ? Array.from(m.baseline, round3) : null,
    }
    this.pendingFrames = []
    this.pendingScores = []
    this.pendingPresence = []
    for (const fn of this.listeners) fn(tick)
  }
}

function toEstimate(e: Localization | null): Tick["presence"]["estimate"] {
  if (!e) return null
  const max = Math.max(...e.probs)
  return {
    x: e.x,
    y: e.y,
    confidence: round3(e.confidence),
    heatmap: Array.from(e.probs, (v) => Math.round((100 * v) / max) / 100),
  }
}

function round3(x: number) {
  return Math.round(x * 1000) / 1000
}

function roundOrNull(x: number | null) {
  return x === null ? null : round3(x)
}

const globalForCsi = globalThis as unknown as { csiEngine?: CsiEngine }
export const csiEngine = (globalForCsi.csiEngine ??= new CsiEngine())
