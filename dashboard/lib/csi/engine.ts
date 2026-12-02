import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

import { ReadlineParser, SerialPort } from "serialport"

import { ActivityAnalyzer, type ActivitySnapshot } from "./activity"
import type { DecisionReason, DecisionState } from "./decision"
import { frameType, parseCsiLine, type CsiFrame } from "./parse"
import type { Localization } from "./localize"
import { createPipeline, RELOCK_MS } from "./pipeline"
import type { LearnedPoint } from "./presence"
import { SessionRecorder, TICK_MARK, type SessionStatus } from "./session"
import { CALIBRATION_DELAY_MS, CALIBRATION_MS } from "./timing"
import {
  describePosition,
  END_ALONG,
  linkCoords,
  ROUTE,
  SIDE_ACROSS,
  type Ambiguity,
} from "./zone"

// Silnik CSI: jeden na proces serwera. Czyta port odbiornika (albo strumień WebSocket z zewnętrznego serwera płytek),
// filtruje ramki, przepuszcza je przez detektor ruchu i detektor obecności, a co TICK_MS rozsyła paczkę danych
// do przeglądarek.
// Czarna skrzynka: ostatnie JOURNAL_MS (10 min) surowych linii CSI i zdarzeń (kalibracja, punkty, zmiany stanu)
// można zrzucić do data/dumps (POST /api/dump), żeby odtworzyć problem w `pnpm eval` lub analizie.
// Sesja pomiarowa (session.ts, POST /api/session) zapisuje wszystko ciągle do data/sessions, niezależnie od bufora.
// Detektory, filtr i decyzja pochodzą z createPipeline (pipeline.ts), tak jak w odtwarzaniu (replay.ts).
// Singleton procesu: lib/csi/server.ts. Uwaga: przeżywa przeładowania w `next dev`, więc zmiany w lib/csi wymagają
// restartu serwera.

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
const SESSION_DIR =
  process.env.CSI_SESSION_DIR ??
  path.resolve(process.cwd(), "..", "data", "sessions")
/** Licznik obcych ramek wycinanych przez firmware odbiornika (csi_component.h), drukowany co ~1 s, gdy rośnie. */
const FOREIGN_DROPPED = /^CSI_FOREIGN_DROPPED,(\d+)$/
/** Bez nowej linii licznika przez tyle ms obcych ramek nie ma (firmware milczy przy zerowym przyroście). */
const FOREIGN_SILENCE_MS = 2500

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
  session: SessionStatus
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
    /** ramki zgubione i najdłuższa przerwa w ostatniej sekundzie (zegar ESP, linkstats.ts) */
    lost: number
    maxGapMs: number
    /** obce ramki wycięte przez firmware odbiornika: łącznie (sklejone po restartach) i na sekundę */
    foreignDropped: number
    foreignDroppedRate: number
  }
  /** decyzja systemu (decision.ts): ruch albo obecność utrzymane przez confirmS */
  decision: {
    state: DecisionState
    reason: DecisionReason | null
    armed: boolean
  }
  motion: {
    score: number | null
    alarm: boolean
    channels: { amp: number | null; rssi: number | null; phase: number | null }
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
      /** masa rozkładu bliżej nadajnika / w połowie / bliżej odbiornika */
      ends: { tx: number; mid: number; rx: number }
      /** model nie wie, przy której płytce (po której stronie linii) jest obiekt */
      ambiguous: Ambiguity
    } | null
    /** błąd przewidywania kolejnych punktów przed ich nauczeniem (w odległościach nadajnik–odbiornik) */
    curve: number[]
    /** trwająca nauka mapy: numer punktu (od 1), opis miejsca i wskazówka, gdzie stanąć */
    route: { step: number; total: number; label: string; hint: string } | null
    /** wyniki ostatniej (lub trwającej) trasy */
    routeResults: RouteResult[]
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

/** Punkt trasy nauki mapy: gdzie model widział osobę, zanim poznał to miejsce. */
export type RouteResult = {
  label: string
  /** opis przewidywania sprzed nauki; null = punkt pominięty (za mało ramek w fazie stania) */
  seen: string | null
  /** ten sam odcinek łącza (nadajnik / środek / odbiornik) i ta sama strona linii, bez niejednoznaczności */
  ok: boolean
  /** model znał już to miejsce (powtórzona trasa), więc przewidywanie jest prawdziwym testem */
  known: boolean
}

type Listener = (tick: Tick) => void

export type EngineOptions = {
  /** false: bez portu i timera (sesja syntetyczna, testy); linie i ticki podaje wywołujący */
  connect?: boolean
  /** zegar detektorów; domyślnie Date.now */
  clock?: () => number
}

export class CsiEngine {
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
  private pipe = createPipeline({ rate: RATE, txMac: FIXED_TX_MAC })
  /** do przeglądarki co RATE/50 ramkę, bo historia wykresów jest na 50 pkt/s */
  private chartStep = this.pipe.scaled(1)
  /** tempo zmian CSI: widmo zmian w czasie, rodzaj ruchu i źródła okresowe (activity.ts) */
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
  private session: SessionRecorder | null = null
  private sessionStopping = false
  /** alert pociągu: decyzja alarmuje tylko uzbrojona (w prototypie stale włączony, przełączany przyciskiem) */
  private armed = true
  private lastDecision: DecisionState = "BLIND"
  /** licznik CSI_FOREIGN_DROPPED: ostatnia surowa wartość, suma sklejona po restartach i przyrost na sekundę */
  private foreignRaw: { t: number; v: number } | null = null
  private foreignDropped = 0
  private foreignDroppedRate = 0
  /** ostatnie linie konfiguracji z firmware (do meta.json sesji) */
  private configLines: Record<string, string> = {}
  private readonly clock: () => number
  /** trasa nauki mapy: następny punkt, bieżący punkt i liczba punktów przed nim */
  private route: {
    next: number
    current: number | null
    learnedBefore: number
    /** po tym czasie punkt bez odcisku (np. brak ramek w fazie stania) jest pomijany */
    deadline: number
    results: RouteResult[]
  } | null = null
  private routeResults: RouteResult[] = []
  /** ile nauczonych punktów trafiło już do czarnej skrzynki */
  private learnedLogged = 0

  constructor(options: EngineOptions = {}) {
    this.clock = options.clock ?? Date.now
    if (options.connect === false) return
    this.connect()
    setInterval(() => this.flush(), TICK_MS)
  }

  private get filter() {
    return this.pipe.filter
  }

  private get motion() {
    return this.pipe.motion
  }

  private get presence() {
    return this.pipe.presence
  }

  private get lastFrameAt() {
    return this.pipe.lastFrameAt
  }

  /** Start sesji pomiarowej; kalibrację trzeba zrobić już w sesji, żeby odtworzenie dało ten sam wynik. */
  startSession(opts: {
    exp: string
    label: string
    meta?: Record<string, unknown>
  }): string | null {
    if (this.session || this.sessionStopping) return "Sesja już trwa."
    const now = this.clock()
    this.session = new SessionRecorder(SESSION_DIR, {
      exp: opts.exp,
      label: opts.label,
      now,
      meta: {
        ...this.describe(),
        calibrated_at_start: this.pipe.calibrated,
        user: opts.meta ?? {},
      },
    })
    this.log("session_start", { id: this.session.id, armed: this.armed }, now)
    return null
  }

  async stopSession() {
    const s = this.session
    if (!s) return null
    this.log("session_stop", {}, this.clock())
    s.updateMeta(this.describe())
    this.session = null
    this.sessionStopping = true
    try {
      return await s.stop(this.clock())
    } finally {
      this.sessionStopping = false
    }
  }

  sessionStatus(): SessionStatus {
    return (
      this.session?.status(this.clock()) ?? {
        active: false,
        id: null,
        dir: null,
        bytes: 0,
        startedAtMs: null,
        elapsedS: 0,
      }
    )
  }

  /** Etykieta z UI albo z runnera; trafia do events.csv i czarnej skrzynki. */
  label(type: string, data: Record<string, unknown>) {
    const now = this.clock()
    const esp = this.last?.localTimestamp ?? null
    if (type === "arm" || type === "disarm") this.armed = type === "arm"
    this.log(type, data, now)
    return { host_ms: now, esp_us: esp }
  }

  /** Wynik skanu kanałów do katalogu sesji; null bez sesji. */
  saveScan(text: string, note?: string) {
    return this.session?.saveScan(text, this.clock(), note) ?? null
  }

  /** Konfiguracja potoku, progi i linie konfiguracji firmware (meta.json). */
  private describe() {
    return {
      pipeline: this.pipe.describe(),
      csi_rate: RATE,
      csi_tx_mac: FIXED_TX_MAC ?? null,
      channel: this.last?.channel ?? null,
      source: WS_URL ? "websocket" : PORT,
      firmware_config: this.configLines,
      tick_ms: TICK_MS,
      calibration_delay_ms: CALIBRATION_DELAY_MS,
    }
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
    const now = this.clock()
    if (now - this.lastFrameAt > 2000)
      return "Brak ramek od nadajnika: kalibracja nie ma z czego liczyć."
    if (this.calibrationStatus(now)) return "Kalibracja już trwa."
    if (this.route)
      return "Trwa nauka mapy: przerwij ją albo poczekaj do końca."
    if (this.presence.learningStatus(now))
      return "Trwa uczenie punktu: poczekaj, aż się skończy."
    this.log("calibration_requested")
    this.calibrationStartsAt = now + CALIBRATION_DELAY_MS
    return null
  }

  private startCalibration(now: number) {
    // ten sam `now` w zdarzeniu i w detektorach: replay.ts kalibruje w chwili zdarzenia
    this.log("calibration", { ms: CALIBRATION_MS }, now)
    this.calibrationStartsAt = null
    this.calibrationUntil = now + CALIBRATION_MS
    this.stale = null
    this.pipe.calibrate(now, CALIBRATION_MS)
    this.activity.calibrate(now, CALIBRATION_MS)
  }

  /** Uczy odcisk punktu mapy (x, y w 0..1): czas na dojście, potem pomiar w bezruchu. */
  learnAnchor(x: number, y: number): string | null {
    const now = this.clock()
    if (this.calibrationStatus(now))
      return "Trwa kalibracja: punkt można nauczyć po jej zakończeniu."
    if (now - this.lastFrameAt > 2000) return "Brak ramek od nadajnika."
    if (this.route)
      return "Trwa nauka mapy: przerwij ją albo poczekaj do końca."
    this.log("learn", { x, y }, now)
    this.presence.learn(now, x, y)
    return null
  }

  clearAnchors() {
    this.log("clear_anchors")
    this.stopRoute()
    this.presence.clearAnchors()
    this.routeResults = []
    this.learnedLogged = 0
  }

  /** Nauka mapy po trasie ROUTE (oba końce łącza, środek, obie strony): punkt po punkcie jak przy kliknięciu. */
  startRoute(): string | null {
    const now = this.clock()
    if (!this.presence.calibrated) return "Najpierw skalibruj pustą strefę."
    if (this.calibrationStatus(now)) return "Trwa kalibracja."
    if (now - this.lastFrameAt > 2000) return "Brak ramek od nadajnika."
    if (this.route) return "Nauka mapy już trwa."
    if (this.presence.learningStatus(now))
      return "Trwa uczenie punktu: poczekaj, aż się skończy."
    this.route = {
      next: 0,
      current: null,
      learnedBefore: 0,
      deadline: 0,
      results: [],
    }
    this.routeResults = []
    this.log("route_start", { points: ROUTE.length })
    return null
  }

  stopRoute() {
    if (!this.route) return
    this.log("route_stop", { done: this.route.results.length })
    this.route = null
    this.presence.cancelLearning()
  }

  /** Po zakończeniu punktu trasy zapisuje wynik i zaczyna następny. */
  private advanceRoute(now: number) {
    const r = this.route
    if (!r) return
    if (this.presence.learningStatus(now)) {
      if (now < r.deadline) return
      this.presence.cancelLearning()
    }
    const learned = this.presence.learnedPoints()
    if (r.current !== null) {
      const fresh =
        learned.length > r.learnedBefore ? learned[learned.length - 1] : null
      r.results.push(
        routeResult(ROUTE[r.current], fresh, learned.slice(0, r.learnedBefore))
      )
      this.routeResults = [...r.results]
      r.current = null
    }
    if (r.next >= ROUTE.length) {
      this.log("route_done", { results: r.results })
      this.route = null
      return
    }
    const point = ROUTE[r.next]
    r.learnedBefore = learned.length
    r.deadline =
      now +
      this.presence.options.learnGoMs +
      this.presence.options.learnHoldMs +
      3000
    r.current = r.next++
    this.log("learn", {
      x: point.x,
      y: point.y,
      route: r.current + 1,
      label: point.label,
    })
    this.presence.learn(now, point.x, point.y)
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

  /**
   * Zdarzenie w czarnej skrzynce i w sesji (events.csv, znacznik w csi.log);
   * `esp` pozwala dopasować je do znaczników czasu ramek CSI.
   */
  private log(
    event: string,
    data: Record<string, unknown> = {},
    t = this.clock()
  ) {
    const esp = this.last?.localTimestamp ?? null
    this.journal.push({
      t,
      text: `#EVENT ${JSON.stringify({ t, esp, event, ...data })}`,
    })
    this.session?.event(t, esp, event, data)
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
    // od tej chwili liczy się też czas łączenia (watchdog ciszy w flush)
    this.wsMessageAt = this.clock()
    ws.onopen = () => {
      if (this.ws !== ws) return
      this.wsMessageAt = this.clock()
      this.status.connected = true
      this.status.error = null
    }
    ws.onmessage = (e) => {
      if (this.ws !== ws) return
      this.wsMessageAt = this.clock()
      for (const line of String(e.data).split("\n"))
        this.onStreamLine(line.trim())
    }
    ws.onclose = (e) =>
      this.ws === ws && this.retry(`WebSocket zamknięty (kod ${e.code})`)
    // Nieudany handshake (np. zła odpowiedź serwera) daje w Node tylko „error”, bez „close” (2026-12-01):
    // bez tej obsługi silnik czekał w nieskończoność na połączenie, które nigdy nie powstało.
    ws.onerror = () => this.ws === ws && this.retry("błąd połączenia WebSocket")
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
    const now = this.clock()
    if (!rest.startsWith("CSI_DATA")) {
      this.journal.push({ t: now, text: `#LOG ${line}` })
      this.session?.line(now, `#LOG ${line}`)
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
      if (!FIXED_TX_MAC) this.pipe.resetFilter()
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

  /**
   * Linia z portu odbiornika. Publiczna dla sesji syntetycznych (`connect: false`). `now` to jedyny odczyt zegara
   * dla tej linii: ta sama wartość trafia do csi.log sesji, do filtra i do detektorów.
   */
  onLine(line: string, now = this.clock()) {
    if (!line) return
    this.session?.line(now, line)
    const dropped = FOREIGN_DROPPED.exec(line)
    if (dropped) {
      this.onForeignDropped(Number(dropped[1]), now)
      this.journal.push({ t: now, text: `#LOG ${line}` })
      return
    }
    if (line.startsWith("AP_CONFIG,") || line.startsWith("STA_CONFIG,"))
      this.configLines[line.slice(0, line.indexOf(","))] = line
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

    const { verdict, norm, relockedFrom } = this.pipe.push(frame, now)
    if (relockedFrom) this.log("tx_relock", { from: relockedFrom }, now)
    if (verdict === "retry") this.retryTimes.push(now)
    if (verdict === "foreign") {
      this.foreignTimes.push(now)
      this.foreignTotal++
    }
    if (verdict !== "accepted" || !norm) return
    this.checkReceiverRestart(frame.localTimestamp, now)

    this.ownTimes.push(now)
    this.ownTypes.push({ t: now, type: frameType(frame) })
    this.last = frame
    this.activity.push(frame, now)
    if (this.chartCounter++ % this.chartStep === 0) {
      this.pendingFrames.push(Array.from(norm, round3))
      this.pendingScores.push(
        round3(this.motion.score ?? this.motion.channels.amp.value)
      )
      this.pendingPresence.push(round3(this.presence.score ?? 0))
    }
    if (this.presence.present !== this.wasPresent) {
      this.wasPresent = this.presence.present
      this.log(
        this.wasPresent ? "presence_on" : "presence_off",
        { channels: this.presence.channels },
        now
      )
    }
    if (this.motion.alarm !== this.wasAlarm) {
      this.wasAlarm = this.motion.alarm
      this.log(this.wasAlarm ? "motion_on" : "motion_off", {}, now)
    }
  }

  /**
   * Licznik obcych ramek z firmware: wartość skumulowana od startu odbiornika. Cofnięcie = restart odbiornika,
   * więc sumę sklejamy (przyrost liczony od zera).
   */
  private onForeignDropped(v: number, now: number) {
    const prev = this.foreignRaw
    const delta = prev && v >= prev.v ? v - prev.v : v
    if (prev && v < prev.v)
      this.log("receiver_restart", { source: "foreign_counter" }, now)
    this.foreignDropped += prev ? delta : 0
    this.foreignDroppedRate =
      prev && now > prev.t && now - prev.t < 5000
        ? (1000 * delta) / (now - prev.t)
        : 0
    this.foreignRaw = { t: now, v }
  }

  /** Zegar odbiornika (µs od startu) cofnięty = odbiornik się zrestartował; przekręcenie licznika 2^32 to nie restart. */
  private checkReceiverRestart(esp: number, now: number) {
    const prev = this.lastEsp
    this.lastEsp = esp
    if (prev === null || esp + 1_000_000 > prev) return
    if (prev > 2 ** 32 - 10_000_000 && esp < 10_000_000) return
    this.log("receiver_restart", {}, now)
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

  /** Tick silnika (co TICK_MS). Publiczny dla sesji syntetycznych (`connect: false`). */
  flush(now = this.clock()) {
    // także połączenie, które utknęło przy łączeniu
    if (this.ws && now - this.wsMessageAt > WS_SILENCE_MS)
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
      this.log("calibration_timeout", {}, now)
      this.stale = "Kalibracja nie dostała danych od nadajnika"
    }
    if (
      !this.stale &&
      this.motion.calibrated &&
      this.lastFrameAt &&
      now - this.lastFrameAt > STALE_GAP_MS
    ) {
      this.log("data_gap", {}, now)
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
      this.log(
        "calibration_done",
        { burst: m.calibrationBurst, slowRatio: p.calibrationMotion },
        now
      )
      this.session?.updateMeta(this.describe())
    }
    this.wasCalibrating = calibrating
    // Decyzja w chwili znacznika #TICK w csi.log: replay.ts decyduje dokładnie w tych samych miejscach strumienia.
    this.session?.line(now, TICK_MARK)
    const decision = this.pipe.decide(now, this.armed)
    if (decision.decision !== this.lastDecision) {
      this.log(
        "decision",
        {
          from: this.lastDecision,
          to: decision.decision,
          reason: decision.reason,
        },
        now
      )
      this.lastDecision = decision.decision
    }
    const link = this.pipe.link.window(now)
    if (this.foreignRaw && now - this.foreignRaw.t > FOREIGN_SILENCE_MS)
      this.foreignDroppedRate = 0
    // Nowe punkty do czarnej skrzynki razem z przewidywaniem sprzed nauki (etykiety do analizy offline).
    const learned = p.learnedPoints()
    for (; this.learnedLogged < learned.length; this.learnedLogged++) {
      const l = learned[this.learnedLogged]
      this.log(
        "learned",
        {
          x: l.x,
          y: l.y,
          predicted: { x: l.predicted.x, y: l.predicted.y },
          ambiguous: l.predicted.ambiguous,
          error: l.error,
          anchorsBefore: l.anchorsBefore,
        },
        now
      )
    }
    this.advanceRoute(now)
    const learning = p.learningStatus(now)
    const routePoint = this.route
      ? Math.min(this.route.current ?? this.route.next, ROUTE.length - 1)
      : null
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
        session: this.sessionStatus(),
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
        lost: link.lost,
        maxGapMs: link.maxGapMs,
        foreignDropped: this.foreignDropped,
        foreignDroppedRate: Math.round(this.foreignDroppedRate),
      },
      decision: {
        state: decision.decision,
        reason: decision.reason,
        armed: this.armed,
      },
      motion: {
        score: roundOrNull(m.score),
        alarm: m.alarm,
        channels: {
          amp: roundOrNull(m.channelScore("amp")),
          rssi: m.options.useRssi ? roundOrNull(m.channelScore("rssi")) : null,
          phase: m.options.usePhase
            ? roundOrNull(m.channelScore("phase"))
            : null,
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
        route:
          routePoint === null
            ? null
            : {
                step: routePoint + 1,
                total: ROUTE.length,
                label: ROUTE[routePoint].label,
                hint: ROUTE[routePoint].hint,
              },
        routeResults: this.routeResults,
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
    this.session?.tick({
      host_ms: now,
      esp_us: this.last?.localTimestamp ?? null,
      decision: decision.decision,
      reason: decision.reason,
      armed: this.armed,
      motion_alarm: m.alarm,
      motion_score: m.score,
      presence_score: p.score,
      ch_shape: p.channels.shape,
      ch_rssi: p.channels.rssi,
      ch_micro: p.channels.micro,
      // procenty z kalibracji (Z7) jeszcze nie są liczone: puste, nie zgadujemy
      anomaly: null,
      p_present: null,
      p_moving: null,
      model_id: null,
      rate: link.rate,
      lost: link.lost,
      max_gap_ms: link.maxGapMs,
      retry: this.retryTimes.length,
      rejected: this.rejectedTimes.length,
      foreign_dropped: this.foreignDropped,
      rssi: this.last?.rssi ?? null,
      noise: this.last?.noiseFloor ?? null,
    })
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
    ends: {
      tx: round3(e.ends.tx),
      mid: round3(e.ends.mid),
      rx: round3(e.ends.rx),
    },
    ambiguous: e.ambiguous,
  }
}

/** Odcinek łącza i strona linii punktu: do porównania przewidywania z miejscem z trasy. */
function region(p: { x: number; y: number }) {
  const { along, across } = linkCoords(p.x, p.y)
  return {
    along: along < END_ALONG ? "tx" : along > 1 - END_ALONG ? "rx" : "mid",
    across:
      across <= -SIDE_ACROSS
        ? "left"
        : across >= SIDE_ACROSS
          ? "right"
          : "line",
  }
}

function routeResult(
  point: (typeof ROUTE)[number],
  fresh: LearnedPoint | null,
  before: readonly LearnedPoint[]
): RouteResult {
  // „znane”: model miał już punkt w tym miejscu (np. z poprzedniej trasy)
  const known = before.some(
    (l) => Math.hypot(l.x - point.x, l.y - point.y) < 0.05
  )
  if (!fresh) return { label: point.label, seen: null, ok: false, known }
  const want = region(point)
  const got = region(fresh.predicted)
  const { ambiguous } = fresh.predicted
  const ok =
    want.along === got.along &&
    want.across === got.across &&
    !(ambiguous.ends && got.along !== "mid") &&
    !(ambiguous.sides && got.across !== "line")
  return {
    label: point.label,
    seen: describePosition(fresh.predicted, ambiguous),
    ok,
    known,
  }
}

function round3(x: number) {
  return Math.round(x * 1000) / 1000
}

function roundOrNull(x: number | null) {
  return x === null ? null : round3(x)
}
