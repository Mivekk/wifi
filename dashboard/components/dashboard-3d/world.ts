import * as THREE from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { Line2 } from "three/addons/lines/Line2.js"
import { LineGeometry } from "three/addons/lines/LineGeometry.js"
import { LineMaterial } from "three/addons/lines/LineMaterial.js"
import {
  CSS2DObject,
  CSS2DRenderer,
} from "three/addons/renderers/CSS2DRenderer.js"

import { Crossing } from "@/components/dashboard-3d/crossing"
import { NetworkFigure } from "@/components/dashboard-3d/figure"
import {
  BOARD_Y,
  MAP_M,
  RX_BOARD,
  TX_BOARD,
} from "@/components/dashboard-3d/layout"
import {
  linkState,
  type LinkState,
  type ViewState,
} from "@/components/dashboard-3d/state"
import type { ActivityKind } from "@/lib/csi/activity"
import type { Tick } from "@/lib/csi/engine"
import { GRID, linkCoords, MIN_CONFIDENCE, mirrors } from "@/lib/csi/zone"

// Scena 3D dashboardu: te same dane co mapa strefy i kafle klasycznego widoku, bez nowych detektorów.
// - Tło to przejazd kolejowy (crossing.ts): płytki wiszą na słupkach półrogatek po skosie (layout.ts), więc mapa strefy
//   (lib/csi/zone.ts) leży na podłodze obrócona wzdłuż tej przekątnej. Kropki na podłodze to rozkład pozycji z modelu
//   lokalizacji (ten sam heatmap co na mapie 2D).
// - Łącze nadajnik → odbiornik to jedna płaska linia, która tylko zmienia kolor według stanu (linkState w state.ts):
//   zielona = przejazd wolny, bursztynowa = detektor coś widzi (decyzja czeka na potwierdzenie), czerwona = ktoś
//   między rogatkami (wtedy HUD pokazuje alert), biała = brak alertu pociągu, szara = brak danych albo kalibracja.
// - Niebieska sylwetka (opcjonalna, przełącznik w HUD) stoi tam, gdzie model widzi obiekt, gdy działa detektor
//   obecności albo ruchu; przezroczyste sylwetki to miejsca lustrzane, których jedno łącze nie odróżnia.

const DOTS = 41
const MAX_GHOSTS = 3
/** grubość linii łącza w pikselach ekranu */
const LINK_WIDTH = 3

/**
 * Poziomy jakości (`/3d?q=1..3` wymusza poziom): rozdzielczość płótna ograniczona budżetem pikseli. Scena rysuje się
 * wprost na płótno, bez post-processingu: wersje z poświatą (UnrealBloom, 10 przejść rozmycia) i MSAA na buforze
 * HalfFloat cięły się w przeglądarce zespołu (2026-12-02), a poświata była za mocna. Krawędzie wygładza MSAA płótna
 * (Iris Xe, 1280×960: 1,65 ms na klatkę zamiast 0,4 ms bez niego); na programowym rendererze (bez GPU) go nie ma
 * i od razu jest najniższy poziom. Gdy średni odstęp klatek z 1 s przekracza SLOW_FRAME_MS, scena schodzi poziom niżej.
 */
export const QUALITY = [
  { ratio: 1.5, pixels: 2.0e6 },
  { ratio: 1, pixels: 1.2e6 },
  { ratio: 0.75, pixels: 0.6e6 },
] as const
const SLOW_FRAME_MS = 24
/** WebGL bez GPU: renderer programowy w przeglądarce albo w sterowniku Mesa */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|basic render/i

/** Co sekundę: płynność i na czym rysuje przeglądarka (do HUD). */
export type SceneStats = {
  fps: number
  /** indeks w QUALITY (0 = najwyższa) i liczba poziomów */
  quality: number
  levels: number
  gpu: string
  software: boolean
}

const COLORS = {
  human: new THREE.Color("#3b82f6"),
  learn: new THREE.Color("#38bdf8"),
  dot: new THREE.Color("#3f3f46"),
}

/** Kolor linii łącza w każdym stanie (te same odcienie co nagłówek stanu w HUD). */
const LINK_COLORS: Record<LinkState, THREE.Color> = {
  off: new THREE.Color("#52525b"),
  disarmed: new THREE.Color("#d4d4d8"),
  clear: new THREE.Color("#34d399"),
  detecting: new THREE.Color("#fbbf24"),
  intrusion: new THREE.Color("#ef4444"),
}

/** Widok startowy: z boku przekątnej łącza, nad przejazdem (nadajnik po lewej, odbiornik po prawej). */
const HOME = {
  position: new THREE.Vector3(10.6, 7.4, -8.1),
  target: new THREE.Vector3(0, 0.5, 0),
}

const TX_POS = new THREE.Vector3(TX_BOARD.x, BOARD_Y, TX_BOARD.z)
const RX_POS = new THREE.Vector3(RX_BOARD.x, BOARD_Y, RX_BOARD.z)
const LINK_DIR = RX_POS.clone().sub(TX_POS).normalize()
const LINK_SIDE = new THREE.Vector3()
  .crossVectors(LINK_DIR, new THREE.Vector3(0, 1, 0))
  .normalize()

/**
 * Punkt mapy strefy (0..1) na podłodze przejazdu: położenie wzdłuż łącza i w poprzek niego (LINK_SIDE = „prawo”
 * patrząc od nadajnika na odbiornik, jak na mapie 2D), w skali MAP_M.
 */
function toWorld(p: { x: number; y: number }, y = 0) {
  const { along, across } = linkCoords(p.x, p.y)
  return new THREE.Vector3(
    TX_POS.x + along * (RX_POS.x - TX_POS.x) + across * MAP_M * LINK_SIDE.x,
    y,
    TX_POS.z + along * (RX_POS.z - TX_POS.z) + across * MAP_M * LINK_SIDE.z
  )
}

const POINTS_VERTEX = /* glsl */ `
uniform float uPixelRatio;
uniform float uSize;
uniform float uGrow;
attribute float aValue;
varying float vValue;
void main() {
  vValue = aValue;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = uSize * (1.0 + uGrow * aValue) * uPixelRatio * (6.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}`

const DOTS_FRAGMENT = /* glsl */ `
uniform vec3 uBase;
uniform vec3 uColor;
uniform float uOpacity;
uniform float uTint;
varying float vValue;
void main() {
  float d = length(gl_PointCoord - 0.5);
  if (d > 0.5) discard;
  // niebieski tylko, gdy w strefie ktoś jest; podgląd modelu przy pustej strefie zostaje szary
  vec3 c = mix(uBase, uColor, smoothstep(0.0, 0.3, vValue * uOpacity) * uTint);
  gl_FragColor = vec4(c, smoothstep(0.5, 0.1, d) * (0.05 + 1.1 * vValue * uOpacity));
  #include <colorspace_fragment>
}`

type Smoothed = {
  live: number
  heat: number
  /** ktoś w strefie (ruch albo obecność): kolor rozkładu na podłodze */
  occupied: number
}

type Device = {
  core: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>
  shell: THREE.LineSegments<THREE.WireframeGeometry, THREE.LineBasicMaterial>
  halo: THREE.Sprite
}

type Person = {
  figure: NetworkFigure
  ground: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
  label: CSS2DObject
  pos: THREE.Vector3
  vel: THREE.Vector3
  opacity: number
  reveal: number
  shown: boolean
}

export class World {
  private readonly host: HTMLElement
  private readonly renderer: THREE.WebGLRenderer
  private readonly labels = new CSS2DRenderer()
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(40, 1, 0.1, 150)
  private readonly crossing = new Crossing()
  private readonly controls: OrbitControls
  private readonly observer: ResizeObserver
  private readonly glowTexture = glowTexture()

  private readonly heat = new Float32Array(GRID * GRID)
  private readonly heatTarget = new Float32Array(GRID * GRID)
  private readonly dotValues: THREE.BufferAttribute
  private readonly dotUniforms = {
    uBase: { value: COLORS.dot },
    uColor: { value: COLORS.human },
    uOpacity: { value: 0 },
    uTint: { value: 0 },
    uPixelRatio: { value: 1 },
    uSize: { value: 2.6 },
    uGrow: { value: 4 },
  }
  private readonly devices: Device[]
  private readonly linkMaterial: LineMaterial
  private readonly person: Person
  private readonly ghosts: Person[]
  private readonly anchors = new THREE.Group()
  private readonly learn: {
    group: THREE.Group
    ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
    label: CSS2DObject
  }

  private target: Smoothed = { live: 0, heat: 0, occupied: 0 }
  private value: Smoothed = { ...this.target }
  private personTarget: {
    pos: THREE.Vector3
    confidence: number
    ghosts: THREE.Vector3[]
  } | null = null
  private activity: ActivityKind | null = null
  private link: LinkState = "off"
  private alarm = false
  private showFigure = true
  private anchorKey = ""
  private time = 0
  private last = performance.now()
  private walk = 0
  private phase = 0
  private heading = Math.atan2(HOME.position.x, HOME.position.z)
  private interacting = false
  private idleSince = 0
  private homing = false
  private quality: number
  private readonly fixedQuality: boolean
  private readonly gpu: string
  private readonly software: boolean
  private readonly onStats?: (stats: SceneStats) => void
  /** suma odstępów klatek i ich liczba w bieżącym oknie pomiaru (1 s) */
  private perf = { sum: 0, n: 0 }

  /**
   * `quality`: indeks w QUALITY wymuszający poziom (bez niego scena dobiera go sama),
   * `onStats`: co sekundę płynność i nazwa układu, który rysuje.
   */
  constructor(
    host: HTMLElement,
    options: { quality?: number; onStats?: (stats: SceneStats) => void } = {}
  ) {
    this.host = host
    this.onStats = options.onStats
    this.fixedQuality = options.quality !== undefined
    const last = QUALITY.length - 1
    this.quality = clamp(Math.round(options.quality ?? 0), 0, last)
    let renderer = createRenderer(this.quality < last)
    this.gpu = rendererName(renderer)
    this.software = SOFTWARE_RENDERER.test(this.gpu)
    if (this.software) {
      // bez GPU każdy piksel liczy procesor: bez MSAA i od razu najniższa rozdzielczość
      if (!this.fixedQuality) this.quality = last
      renderer.dispose()
      renderer.forceContextLoss()
      renderer = createRenderer(false)
    }
    this.renderer = renderer
    host.appendChild(this.renderer.domElement)
    this.labels.domElement.className = "pointer-events-none absolute inset-0"
    host.appendChild(this.labels.domElement)

    this.scene.fog = new THREE.Fog(0x000000, 18, 45)
    this.camera.position.copy(HOME.position)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.target.copy(HOME.target)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.07
    this.controls.enablePan = false
    this.controls.minDistance = 3
    this.controls.maxDistance = 35
    this.controls.maxPolarAngle = Math.PI * 0.47
    this.controls.addEventListener("start", this.onInteractStart)
    this.controls.addEventListener("end", this.onInteractEnd)

    this.buildFloor()
    this.dotValues = this.buildDots()
    this.devices = [
      this.device(TX_POS, "TX", "nadajnik"),
      this.device(RX_POS, "RX", "odbiornik"),
    ]
    this.linkMaterial = this.buildLink()
    this.person = this.buildPerson(false)
    this.ghosts = Array.from({ length: MAX_GHOSTS }, () =>
      this.buildPerson(true)
    )
    this.scene.add(this.anchors)
    this.learn = this.buildLearnMarker()

    this.observer = new ResizeObserver(this.resize)
    this.observer.observe(host)
    this.resize()
    this.renderer.domElement.addEventListener("dblclick", this.onDoubleClick)
    this.renderer.setAnimationLoop(this.frame)
  }

  /** Nowa paczka danych z silnika (~10/s): tylko cele, płynne przejścia liczy `frame`. */
  setData(tick: Tick | null, state: ViewState) {
    const live = !state.noData && state.calibrated
    const presence = tick?.presence
    const estimate = live ? (presence?.estimate ?? null) : null
    const occupied = state.alarm || state.present

    this.link = linkState(tick, state)
    this.alarm = state.alarm
    this.target.live = state.noData ? 0.35 : 1
    this.target.heat = !estimate
      ? 0
      : occupied
        ? 0.35 + 0.65 * Math.min(1, estimate.confidence / 0.6)
        : 0.12
    this.target.occupied = occupied ? 1 : 0
    this.activity = live ? (tick?.activity.kind ?? null) : null

    if (estimate) this.heatTarget.set(estimate.heatmap)
    else this.heatTarget.fill(0)

    this.personTarget =
      occupied && estimate
        ? {
            pos: toWorld(estimate),
            confidence: estimate.confidence,
            ghosts: mirrors(estimate, estimate.ambiguous).map((m) =>
              toWorld(m)
            ),
          }
        : null

    // rogatki opuszczone, gdy system jest uzbrojony (alert pociągu)
    this.crossing.setArmed(tick?.decision.armed ?? true)
    this.updateAnchors(presence?.anchors ?? [])
    const learning = presence?.learning ?? null
    this.learn.group.visible = !!learning
    if (learning) {
      this.learn.group.position.copy(toWorld(learning))
      setText(
        this.learn.label,
        learning.phase === "go"
          ? `idź tu… ${learning.remainingS}`
          : `stój… ${learning.remainingS}`
      )
    }
  }

  /** Przełącznik w HUD: sylwetki (i lustra) znikają, rozkład na podłodze zostaje. */
  setFigureVisible(show: boolean) {
    this.showFigure = show
  }

  dispose() {
    this.renderer.setAnimationLoop(null)
    this.observer.disconnect()
    this.controls.removeEventListener("start", this.onInteractStart)
    this.controls.removeEventListener("end", this.onInteractEnd)
    this.controls.dispose()
    this.renderer.domElement.removeEventListener("dblclick", this.onDoubleClick)
    this.person.figure.dispose()
    this.ghosts.forEach((g) => g.figure.dispose())
    this.scene.traverse((object) => {
      const mesh = object as THREE.Mesh
      mesh.geometry?.dispose()
      const material = mesh.material
      if (Array.isArray(material)) material.forEach((m) => m.dispose())
      else material?.dispose()
    })
    this.glowTexture.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
    this.labels.domElement.remove()
  }

  private frame = () => {
    const now = performance.now()
    this.watchPerformance(now - this.last)
    const dt = Math.min(0.05, (now - this.last) / 1000)
    this.last = now
    this.time += dt
    const v = this.value
    const t = this.target
    v.live = damp(v.live, t.live, 3, dt)
    v.heat = damp(v.heat, t.heat, 3, dt)
    v.occupied = damp(v.occupied, t.occupied, 3, dt)
    // linia tylko zmienia kolor (płynnie, ~0,3 s)
    this.linkMaterial.color.lerp(LINK_COLORS[this.link], 1 - Math.exp(-8 * dt))
    this.linkMaterial.opacity = this.link === "off" ? 0.5 : 0.95

    this.animateDots(dt)
    this.animateDevices(dt)
    this.animatePeople(dt)
    const pulse = 1 + 0.35 * Math.sin(this.time * 5)
    this.learn.ring.scale.setScalar(pulse)
    this.learn.ring.material.opacity = 0.9 - 0.3 * pulse
    this.crossing.update(dt, this.time)
    this.animateCamera(dt)

    this.controls.update(dt)
    this.renderer.render(this.scene, this.camera)
    this.labels.render(this.scene, this.camera)
  }

  private resize = () => {
    const width = this.host.clientWidth
    const height = this.host.clientHeight
    if (!width || !height) return
    const q = QUALITY[this.quality]
    const ratio = Math.max(
      0.5,
      Math.min(
        window.devicePixelRatio || 1,
        q.ratio,
        Math.sqrt(q.pixels / (width * height))
      )
    )
    this.renderer.setPixelRatio(ratio)
    this.renderer.setSize(width, height, false)
    this.labels.setSize(width, height)
    const aspect = width / height
    this.camera.aspect = aspect
    // Na wąskim (pionowym) ekranie szersze pole widzenia, żeby całe łącze mieściło się w kadrze.
    this.camera.fov = aspect < 1 ? Math.min(68, 40 / aspect ** 0.65) : 40
    this.camera.updateProjectionMatrix()
    this.dotUniforms.uPixelRatio.value = ratio
    this.linkMaterial.resolution.set(width, height)
    for (const p of [this.person, ...this.ghosts]) p.figure.setPixelRatio(ratio)
  }

  /** Średni odstęp klatek z 1 s: do HUD, a za wolno = poziom jakości niżej (tylko w dół, żeby nie migało). */
  private watchPerformance(intervalMs: number) {
    // pierwsza sekunda (kompilacja shaderów) i powrót z ukrytej karty (requestAnimationFrame stoi) to nie wolne klatki
    if (this.time < 1 || intervalMs > 250) {
      this.perf = { sum: 0, n: 0 }
      return
    }
    this.perf.sum += intervalMs
    this.perf.n++
    if (this.perf.sum < 1000) return
    const average = this.perf.sum / this.perf.n
    this.perf = { sum: 0, n: 0 }
    this.onStats?.({
      fps: Math.round(1000 / average),
      quality: this.quality,
      levels: QUALITY.length,
      gpu: this.gpu,
      software: this.software,
    })
    if (
      this.fixedQuality ||
      this.quality >= QUALITY.length - 1 ||
      average <= SLOW_FRAME_MS
    )
      return
    this.quality++
    this.resize()
    console.info(
      `[widok 3D] średnia klatka ${average.toFixed(0)} ms: jakość ${this.quality + 1}/${QUALITY.length}`
    )
  }

  private onInteractStart = () => {
    this.interacting = true
    this.homing = false
  }

  private onInteractEnd = () => {
    this.interacting = false
    this.idleSince = this.time
  }

  private onDoubleClick = () => {
    this.homing = true
  }

  /** Po 8 s bez dotykania kamera powoli kołysze się wokół sceny (±20°), więc widać głębię, a kierunki zostają czytelne. */
  private animateCamera(dt: number) {
    if (this.homing) {
      const k = 1 - Math.exp(-4 * dt)
      this.camera.position.lerp(HOME.position, k)
      this.controls.target.lerp(HOME.target, k)
      if (this.camera.position.distanceTo(HOME.position) < 0.01) {
        this.homing = false
        this.idleSince = this.time
      }
    }
    const idle =
      !this.interacting && !this.homing && this.time - this.idleSince > 8
    this.controls.autoRotate = idle
    this.controls.autoRotateSpeed = 0.4 * Math.cos(this.time * 0.12)
  }

  private buildFloor() {
    const grid = new THREE.GridHelper(80, 80, 0x161618, 0x0e0e10)
    grid.position.y = -0.002
    this.scene.add(grid, this.crossing.group)
  }

  /** Kropki na podłodze strefy: jasność = prawdopodobieństwo, że obiekt stoi w tym miejscu (rozkład z lokalizacji). */
  private buildDots() {
    const positions = new Float32Array(DOTS * DOTS * 3)
    for (let j = 0; j < DOTS; j++)
      for (let i = 0; i < DOTS; i++) {
        const p = toWorld({ x: i / (DOTS - 1), y: j / (DOTS - 1) }, 0.02)
        positions.set([p.x, p.y, p.z], (j * DOTS + i) * 3)
      }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3))
    const values = new THREE.BufferAttribute(new Float32Array(DOTS * DOTS), 1)
    values.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute("aValue", values)
    const dots = new THREE.Points(
      geometry,
      new THREE.ShaderMaterial({
        uniforms: this.dotUniforms,
        vertexShader: POINTS_VERTEX,
        fragmentShader: DOTS_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    )
    this.scene.add(dots)
    return values
  }

  private device(at: THREE.Vector3, name: string, role: string): Device {
    const group = new THREE.Group()
    group.position.copy(at)
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.045, 32, 16),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true })
    )
    const ico = new THREE.IcosahedronGeometry(0.15, 1)
    const shell = new THREE.LineSegments(
      new THREE.WireframeGeometry(ico),
      new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.2,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    )
    ico.dispose()
    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: 0xffffff,
        transparent: true,
        opacity: 0.35,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    )
    halo.scale.setScalar(0.32)
    const label = new CSS2DObject(
      labelElement(
        name,
        role,
        "font-mono text-[11px] tracking-[0.25em] text-white/85 uppercase whitespace-nowrap"
      )
    )
    // podpis nad słupkiem: między płytką a szczytem słupka są sygnalizator i krzyż św. Andrzeja
    label.position.set(0, 2.8 - at.y, 0)
    label.center.set(0.5, 1)
    group.add(core, shell, halo, label)
    this.scene.add(group)
    return { core, shell, halo }
  }

  /** Łącze: jedna linia o stałej grubości na ekranie (Line2), kolor zmienia `frame`. */
  private buildLink() {
    const geometry = new LineGeometry()
    geometry.setPositions([
      TX_POS.x,
      TX_POS.y,
      TX_POS.z,
      RX_POS.x,
      RX_POS.y,
      RX_POS.z,
    ])
    const material = new LineMaterial({
      color: LINK_COLORS.off.getHex(),
      linewidth: LINK_WIDTH,
      worldUnits: false,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    })
    this.scene.add(new Line2(geometry, material))
    return material
  }

  private buildPerson(ghost: boolean): Person {
    const figure = new NetworkFigure(ghost ? 11 : 7)
    this.scene.add(figure.root)
    const ground = new THREE.Mesh(
      new THREE.RingGeometry(0.33, 0.345, 64),
      new THREE.MeshBasicMaterial({
        color: COLORS.human,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    )
    ground.rotation.x = -Math.PI / 2
    ground.position.y = 0.02
    const label = new CSS2DObject(
      labelElement(
        ghost ? "albo tu?" : "człowiek",
        null,
        ghost
          ? "font-mono text-[10px] tracking-[0.2em] text-blue-300/50 uppercase whitespace-nowrap"
          : "font-mono text-[11px] tracking-[0.2em] text-blue-300 uppercase whitespace-nowrap"
      )
    )
    label.position.set(0, 1.98, 0)
    label.center.set(0.5, 1)
    figure.root.add(ground, label)
    figure.setLook(0, -0.2)
    return {
      figure,
      ground,
      label,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      opacity: 0,
      reveal: -0.2,
      shown: false,
    }
  }

  private buildLearnMarker() {
    const group = new THREE.Group()
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.22, 0.24, 64),
      new THREE.MeshBasicMaterial({
        color: COLORS.learn,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.y = 0.025
    const column = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 2.1, 0),
      ]),
      new THREE.LineBasicMaterial({
        color: COLORS.learn,
        transparent: true,
        opacity: 0.35,
      })
    )
    const label = new CSS2DObject(
      labelElement(
        "",
        null,
        "font-mono text-[11px] tracking-[0.2em] text-sky-300 uppercase whitespace-nowrap"
      )
    )
    label.position.set(0, 2.2, 0)
    label.center.set(0.5, 1)
    group.add(ring, column, label)
    group.visible = false
    this.scene.add(group)
    return { group, ring, label }
  }

  /** Nauczone punkty mapy: małe krzyżyki na podłodze z numerem. */
  private updateAnchors(anchors: { id: number; x: number; y: number }[]) {
    const key = anchors.map((a) => `${a.id}:${a.x}:${a.y}`).join("|")
    if (key === this.anchorKey) return
    this.anchorKey = key
    for (const child of [...this.anchors.children]) {
      this.anchors.remove(child)
      const line = child as THREE.LineSegments
      line.geometry?.dispose()
      ;(line.material as THREE.Material | undefined)?.dispose()
    }
    const s = 0.07
    for (const a of anchors) {
      const cross = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-s, 0, -s),
          new THREE.Vector3(s, 0, s),
          new THREE.Vector3(-s, 0, s),
          new THREE.Vector3(s, 0, -s),
        ]),
        new THREE.LineBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.45,
        })
      )
      cross.position.copy(toWorld(a, 0.025))
      const label = new CSS2DObject(
        labelElement(
          String(a.id),
          null,
          "font-mono text-[9px] text-white/40 whitespace-nowrap"
        )
      )
      label.position.set(0.12, 0, 0)
      cross.add(label)
      this.anchors.add(cross)
    }
  }

  private animateDots(dt: number) {
    const v = this.value
    this.dotUniforms.uOpacity.value = v.heat
    this.dotUniforms.uTint.value = v.occupied
    for (let i = 0; i < this.heat.length; i++)
      this.heat[i] = damp(this.heat[i], this.heatTarget[i], 4, dt)
    const out = this.dotValues.array as Float32Array
    // próbkowanie dwuliniowe rozkładu GRID × GRID w kropkach DOTS × DOTS
    for (let j = 0; j < DOTS; j++) {
      const gy = clamp((j / (DOTS - 1)) * GRID - 0.5, 0, GRID - 1)
      const y0 = Math.floor(gy)
      const y1 = Math.min(GRID - 1, y0 + 1)
      const fy = gy - y0
      for (let i = 0; i < DOTS; i++) {
        const gx = clamp((i / (DOTS - 1)) * GRID - 0.5, 0, GRID - 1)
        const x0 = Math.floor(gx)
        const x1 = Math.min(GRID - 1, x0 + 1)
        const fx = gx - x0
        const top =
          this.heat[y0 * GRID + x0] * (1 - fx) + this.heat[y0 * GRID + x1] * fx
        const bottom =
          this.heat[y1 * GRID + x0] * (1 - fx) + this.heat[y1 * GRID + x1] * fx
        out[j * DOTS + i] = (top * (1 - fy) + bottom * fy) ** 1.5
      }
    }
    this.dotValues.needsUpdate = true
  }

  private animateDevices(dt: number) {
    const live = this.value.live
    this.devices.forEach((d, i) => {
      d.core.material.opacity = 0.4 + 0.6 * live
      d.halo.material.opacity = 0.04 + 0.06 * live
      d.shell.rotation.y += dt * (i ? -0.25 : 0.25) * (0.3 + live)
      d.shell.rotation.x += dt * 0.07
    })
  }

  private animatePeople(dt: number) {
    const target = this.personTarget
    const main = this.person
    const visible = !!target && this.showFigure
    if (target) {
      if (!main.shown) {
        // pojawia się w nowym miejscu, zamiast przyjeżdżać z poprzedniego
        main.pos.copy(target.pos)
        main.vel.set(0, 0, 0)
        main.shown = true
      }
      smoothDamp(main.pos, target.pos, main.vel, 0.5, dt, 3)
    }
    const speed = Math.hypot(main.vel.x, main.vel.z)
    const moving = this.alarm || this.activity === "fast"
    const walkTarget = visible
      ? Math.max(clamp(speed / 0.9, 0, 1), moving ? 0.4 : 0)
      : 0
    this.walk = damp(this.walk, walkTarget, 4, dt)
    // krok ~0,7 m: faza rośnie z przebytą drogą, a w miejscu z kadencją ~0,75 cyklu/s
    this.phase +=
      dt *
      2 *
      Math.PI *
      Math.max(speed / 1.4, this.walk > 0.05 ? 0.75 * this.walk : 0)
    if (speed > 0.15) {
      const want = Math.atan2(main.vel.x, main.vel.z)
      this.heading += wrapAngle(want - this.heading) * (1 - Math.exp(-6 * dt))
    }

    const confident = (target?.confidence ?? 0) >= MIN_CONFIDENCE
    this.updatePerson(main, visible, visible ? (confident ? 1 : 0.55) : 0, dt)
    if (!visible && main.opacity < 0.01) main.shown = false
    setText(
      main.label,
      !target
        ? "człowiek"
        : confident
          ? `człowiek · ${Math.round(target.confidence * 100)}%`
          : `człowiek · miejsce niepewne`
    )

    this.ghosts.forEach((ghost, i) => {
      const at = this.showFigure ? target?.ghosts[i] : undefined
      if (at) {
        if (!ghost.shown) {
          ghost.pos.copy(at)
          ghost.shown = true
        }
        ghost.pos.lerp(at, 1 - Math.exp(-3 * dt))
      }
      this.updatePerson(ghost, !!at, at ? 0.28 : 0, dt)
      if (!at && ghost.opacity < 0.01) ghost.shown = false
    })
  }

  private updatePerson(
    p: Person,
    visible: boolean,
    opacity: number,
    dt: number
  ) {
    p.opacity = damp(p.opacity, opacity, visible ? 4 : 3, dt)
    // skan od stóp do głowy przy pojawieniu się, w dół przy zniknięciu
    p.reveal = visible
      ? Math.min(2.6, p.reveal + dt * 2.3)
      : Math.max(-0.2, p.reveal - dt * 3)
    p.figure.root.position.copy(p.pos)
    p.figure.root.rotation.y = this.heading
    p.figure.pose(this.time, this.walk, this.phase)
    p.figure.setLook(p.opacity * this.value.live, p.reveal)
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 2.2)
    p.ground.material.opacity = p.opacity * (0.35 + 0.25 * pulse)
    p.ground.scale.setScalar(1 + 0.08 * pulse)
    // zapis do DOM tylko przy zmianie (etykiety odświeżają się w każdej klatce)
    const labelOpacity = String(
      Math.round(
        clamp((p.reveal - 1.6) / 0.4, 0, 1) * Math.min(1, p.opacity * 1.5) * 50
      ) / 50
    )
    if (p.label.element.style.opacity !== labelOpacity)
      p.label.element.style.opacity = labelOpacity
  }
}

function createRenderer(antialias: boolean) {
  const renderer = new THREE.WebGLRenderer({
    antialias,
    powerPreference: "high-performance",
  })
  renderer.setClearColor(0x000000, 1)
  renderer.domElement.className = "block h-full w-full"
  return renderer
}

/** Nazwa układu, na którym rysuje przeglądarka, np. „ANGLE (Intel, Mesa Intel(R) Iris(R) Xe Graphics …)”. */
function rendererName(renderer: THREE.WebGLRenderer) {
  const gl = renderer.getContext()
  const info = gl.getExtension("WEBGL_debug_renderer_info")
  return String(
    gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ""
  )
}

function labelElement(title: string, sub: string | null, className: string) {
  const element = document.createElement("div")
  element.className = `select-none ${className}`
  const main = document.createElement("span")
  main.textContent = title
  element.append(main)
  if (sub) {
    const second = document.createElement("span")
    second.className = "ml-2 text-white/40"
    second.textContent = sub
    element.append(second)
  }
  return element
}

function setText(label: CSS2DObject, text: string) {
  const span = label.element.firstElementChild
  if (span && span.textContent !== text) span.textContent = text
}

function glowTexture() {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 128
  const ctx = canvas.getContext("2d")
  if (ctx) {
    const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
    gradient.addColorStop(0, "rgba(255,255,255,1)")
    gradient.addColorStop(0.25, "rgba(255,255,255,0.35)")
    gradient.addColorStop(1, "rgba(255,255,255,0)")
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 128, 128)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function clamp(x: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, x))
}

/** Wykładnicze dążenie do celu niezależne od liczby klatek na sekundę. */
function damp(current: number, target: number, lambda: number, dt: number) {
  return current + (target - current) * (1 - Math.exp(-lambda * dt))
}

function wrapAngle(a: number) {
  return Math.atan2(Math.sin(a), Math.cos(a))
}

/** Sprężyna krytycznie tłumiona (jak SmoothDamp w silnikach gier) w płaszczyźnie podłogi; zwraca prędkość w `vel`. */
function smoothDamp(
  pos: THREE.Vector3,
  target: THREE.Vector3,
  vel: THREE.Vector3,
  smoothTime: number,
  dt: number,
  maxSpeed: number
) {
  const omega = 2 / smoothTime
  const x = omega * dt
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
  let cx = pos.x - target.x
  let cz = pos.z - target.z
  const maxChange = maxSpeed * smoothTime
  const len = Math.hypot(cx, cz)
  if (len > maxChange) {
    cx *= maxChange / len
    cz *= maxChange / len
  }
  const tx = (vel.x + omega * cx) * dt
  const tz = (vel.z + omega * cz) * dt
  vel.x = (vel.x - omega * tx) * exp
  vel.z = (vel.z - omega * tz) * exp
  pos.x = pos.x - cx + (cx + tx) * exp
  pos.z = pos.z - cz + (cz + tz) * exp
}
