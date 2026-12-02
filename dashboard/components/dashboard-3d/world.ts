import * as THREE from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import {
  CSS2DObject,
  CSS2DRenderer,
} from "three/addons/renderers/CSS2DRenderer.js"

import { NetworkFigure } from "@/components/dashboard-3d/figure"
import type { ViewState } from "@/components/dashboard-3d/state"
import type { ActivityKind } from "@/lib/csi/activity"
import type { Tick } from "@/lib/csi/engine"
import { SUBCARRIER_COUNT } from "@/lib/csi/parse"
import {
  GRID,
  LINK_LENGTH,
  linkCoords,
  MIN_CONFIDENCE,
  mirrors,
  RX,
  TX,
} from "@/lib/csi/zone"

// Scena 3D dashboardu: te same dane co mapa strefy i kafle klasycznego widoku, bez nowych detektorów.
// - Podłoga to mapa strefy (lib/csi/zone.ts) z lotu ptaka: x mapy → X świata, y mapy → Z świata. Kropki na podłodze
//   to rozkład pozycji z modelu lokalizacji (ten sam heatmap co na mapie 2D).
// - Łącze nadajnik → odbiornik to wiązka 52 nici (po jednej na podnośną CSI) w pierwszej strefie Fresnela.
//   Wybrzuszenie nici = obecność (kształt z odchyłki amplitud od pustej strefy), drganie = ruch (detektor ruchu
//   widzi całe łącze, więc drga cała wiązka, mocniej tam, gdzie rozkład pozycji ma masę przy linii).
// - Niebieska sylwetka stoi tam, gdzie model widzi obiekt, gdy działa detektor obecności albo ruchu; przezroczyste
//   sylwetki to miejsca lustrzane, których jedno łącze nie odróżnia (jak przerywane znaczniki na mapie 2D).

/** Bok strefy w metrach. Łącze ma 0,86 boku, czyli ~3,4 m (punkty trasy „przy płytce” wypadają ~0,5 m od niej). */
const ZONE_M = 4
const BOARD_Y = 0.9
const LINK_M = LINK_LENGTH * ZONE_M
const STRANDS = SUBCARRIER_COUNT
const STRAND_SEGMENTS = 140
const FOCUS_BINS = 32
const DOTS = 41
const MAX_PACKETS = 48
const PACKET_TRAVEL_S = 1.1
const MAX_GHOSTS = 3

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
  calm: new THREE.Color("#e4e4e7"),
  motion: new THREE.Color("#f43f5e"),
  human: new THREE.Color("#3b82f6"),
  learn: new THREE.Color("#38bdf8"),
  dot: new THREE.Color("#3f3f46"),
}

const HOME = {
  position: new THREE.Vector3(4.5, 3.15, 3.15),
  target: new THREE.Vector3(0, 0.75, 0),
}

const toWorld = (p: { x: number; y: number }, y = 0) =>
  new THREE.Vector3((p.x - 0.5) * ZONE_M, y, (p.y - 0.5) * ZONE_M)

const TX_POS = toWorld(TX, BOARD_Y)
const RX_POS = toWorld(RX, BOARD_Y)
const LINK_DIR = RX_POS.clone().sub(TX_POS).normalize()
const LINK_SIDE = new THREE.Vector3()
  .crossVectors(LINK_DIR, new THREE.Vector3(0, 1, 0))
  .normalize()
const LINK_UP = new THREE.Vector3().crossVectors(LINK_SIDE, LINK_DIR)

/** Długość fali kanału 2,4 GHz (jak w components/dashboard/fresnel.tsx). */
function wavelength(channel: number) {
  const mhz = channel === 14 ? 2484 : 2407 + 5 * channel
  return 299_792_458 / (mhz * 1e6)
}

/** Największy promień pierścienia pierwszej strefy Fresnela (w połowie łącza): √(λ·d) / 2. */
const fresnelRadius = (channel: number) =>
  Math.sqrt(wavelength(channel) * LINK_M) / 2

const LINK_UNIFORMS_GLSL = /* glsl */ `
uniform vec3 uTx;
uniform vec3 uRx;
uniform float uTime;
uniform float uR;
uniform float uMotion;
uniform float uPresence;
uniform float uFocus[${FOCUS_BINS}];

float focusAt(float t) {
  float f = clamp(t, 0.0, 1.0) * ${FOCUS_BINS - 1}.0;
  int i = int(f);
  int j = min(i + 1, ${FOCUS_BINS - 1});
  return mix(uFocus[i], uFocus[j], f - float(i));
}

// promień strefy Fresnela w punkcie łącza (0 przy płytkach, 1 w połowie): r ∝ √(t·(1 − t))
float envelope(float t) {
  return 2.0 * sqrt(max(t * (1.0 - t), 0.0));
}

void basis(out vec3 u, out vec3 v) {
  vec3 dir = normalize(uRx - uTx);
  u = normalize(cross(dir, vec3(0.0, 1.0, 0.0)));
  v = cross(u, dir);
}`

const STRAND_VERTEX = /* glsl */ `
${LINK_UNIFORMS_GLSL}
uniform float uBulge[${STRANDS}];
uniform float uJitter[${STRANDS}];
attribute float aT;
attribute float aK;
varying float vT;
varying float vM;
varying float vP;
void main() {
  vec3 u;
  vec3 v;
  basis(u, v);
  int k = int(aK + 0.5);
  float env = envelope(aT);
  float w = focusAt(aT);
  float ang = aK * 2.39996;
  float wave = 0.65 * sin(6.2831 * (aT * 2.5 - uTime * 1.3) + aK * 1.31)
             + 0.35 * sin(6.2831 * (aT * 6.0 + uTime * 2.1) + aK * 0.57);
  float motion = uMotion * (0.55 + 0.45 * w) * (0.35 + 0.65 * uJitter[k]);
  float presence = uPresence * w * uBulge[k];
  float radial = 0.02 + 0.05 * fract(aK * 0.618) + 0.9 * presence + 0.85 * motion * wave;
  float swirl = 0.5 * motion * sin(6.2831 * (aT * 3.0 + uTime * 0.9) + aK);
  vec3 offset = (cos(ang) * u + sin(ang) * v) * radial + (cos(ang) * v - sin(ang) * u) * swirl;
  vT = aT;
  vM = motion * env;
  vP = presence * env;
  gl_Position = projectionMatrix * viewMatrix * vec4(mix(uTx, uRx, aT) + offset * uR * env, 1.0);
}`

const STRAND_FRAGMENT = /* glsl */ `
uniform vec3 uCalm;
uniform vec3 uMotionColor;
uniform vec3 uHuman;
uniform float uOpacity;
uniform float uAlarm;
varying float vT;
varying float vM;
varying float vP;
void main() {
  float ends = smoothstep(0.0, 0.05, vT) * smoothstep(1.0, 0.95, vT);
  float m = clamp(abs(vM) * 1.4 + uAlarm * 0.35, 0.0, 1.0);
  float p = clamp(vP * 1.6, 0.0, 1.0);
  vec3 c = mix(mix(uCalm, uHuman, p), uMotionColor, m);
  gl_FragColor = vec4(c, (0.05 + 0.4 * m + 0.25 * p) * uOpacity * (0.3 + 0.7 * ends));
  #include <colorspace_fragment>
}`

const FRESNEL_VERTEX = /* glsl */ `
${LINK_UNIFORMS_GLSL}
attribute float aT;
attribute float aA;
varying float vGlow;
void main() {
  vec3 u;
  vec3 v;
  basis(u, v);
  float w = focusAt(aT);
  float ripple = sin(6.2831 * (aT * 4.0 - uTime * 1.1) + aA * 3.0) * uMotion * (0.5 + 0.5 * w);
  float r = uR * envelope(aT) * (1.0 + 0.22 * ripple + 0.12 * uPresence * w);
  // fala biegnąca od nadajnika do odbiornika: kierunek transmisji
  float sweep = exp(-pow((aT - fract(uTime * 0.35)) * 9.0, 2.0));
  vGlow = uMotion * (0.4 + 0.6 * w) + 0.5 * uPresence * w + 0.25 * sweep;
  gl_Position = projectionMatrix * viewMatrix * vec4(mix(uTx, uRx, aT) + (cos(aA) * u + sin(aA) * v) * r, 1.0);
}`

const FRESNEL_FRAGMENT = /* glsl */ `
uniform vec3 uCalm;
uniform vec3 uMotionColor;
uniform vec3 uHuman;
uniform float uOpacity;
uniform float uAlarm;
uniform float uPresence;
varying float vGlow;
void main() {
  vec3 c = mix(mix(uCalm, uHuman, clamp(uPresence * 0.8, 0.0, 1.0)), uMotionColor, clamp(uAlarm, 0.0, 1.0));
  gl_FragColor = vec4(c, (0.04 + 0.35 * vGlow) * uOpacity);
  #include <colorspace_fragment>
}`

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
  gl_FragColor = vec4(c, smoothstep(0.5, 0.1, d) * (0.16 + 1.1 * vValue * uOpacity));
  #include <colorspace_fragment>
}`

const PACKET_FRAGMENT = /* glsl */ `
uniform vec3 uCalm;
uniform vec3 uMotionColor;
uniform float uAlarm;
varying float vValue;
void main() {
  float d = length(gl_PointCoord - 0.5);
  if (d > 0.5) discard;
  gl_FragColor = vec4(mix(uCalm, uMotionColor, uAlarm), smoothstep(0.5, 0.0, d) * vValue);
  #include <colorspace_fragment>
}`

type Smoothed = {
  live: number
  motion: number
  presence: number
  alarm: number
  heat: number
  /** ktoś w strefie (ruch albo obecność): kolor rozkładu na podłodze */
  occupied: number
  packets: number
  radius: number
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
  private readonly camera = new THREE.PerspectiveCamera(40, 1, 0.05, 60)
  private readonly controls: OrbitControls
  private readonly observer: ResizeObserver
  private readonly glowTexture = glowTexture()

  private readonly linkUniforms = {
    uTx: { value: TX_POS.clone() },
    uRx: { value: RX_POS.clone() },
    uTime: { value: 0 },
    uR: { value: fresnelRadius(13) },
    uMotion: { value: 0 },
    uPresence: { value: 0 },
    uFocus: { value: new Float32Array(FOCUS_BINS).fill(1) },
    uCalm: { value: COLORS.calm },
    uMotionColor: { value: COLORS.motion },
    uHuman: { value: COLORS.human },
    uOpacity: { value: 1 },
    uAlarm: { value: 0 },
  }
  private readonly bulge = new Float32Array(STRANDS).fill(1)
  private readonly jitter = new Float32Array(STRANDS).fill(1)
  private readonly bulgeTarget = new Float32Array(STRANDS).fill(1)
  private readonly jitterTarget = new Float32Array(STRANDS).fill(1)
  private readonly deviation = new Float32Array(STRANDS)
  private readonly variability = new Float32Array(STRANDS)
  private readonly focusTarget = new Float32Array(FOCUS_BINS).fill(1)
  private readonly heat = new Float32Array(GRID * GRID)
  private readonly heatTarget = new Float32Array(GRID * GRID)
  private readonly dotValues: THREE.BufferAttribute
  private readonly dotUniforms = {
    uBase: { value: COLORS.dot },
    uColor: { value: COLORS.human },
    uOpacity: { value: 0 },
    uTint: { value: 0 },
    uPixelRatio: { value: 1 },
    uSize: { value: 1.6 },
    uGrow: { value: 5 },
  }
  private readonly packetUniforms = {
    uCalm: { value: COLORS.calm },
    uMotionColor: { value: COLORS.motion },
    uAlarm: this.linkUniforms.uAlarm,
    uPixelRatio: { value: 1 },
    uSize: { value: 1.9 },
    uGrow: { value: 0.7 },
  }
  private readonly packets = Array.from({ length: MAX_PACKETS }, () => ({
    t: -1,
    angle: 0,
    seed: 0,
  }))
  private readonly packetPositions: THREE.BufferAttribute
  private readonly packetAlpha: THREE.BufferAttribute
  private readonly devices: Device[]
  private readonly waves: THREE.Mesh<
    THREE.RingGeometry,
    THREE.MeshBasicMaterial
  >[] = []
  private readonly waveState: { age: number; along: number }[] = []
  private readonly person: Person
  private readonly ghosts: Person[]
  private readonly anchors = new THREE.Group()
  private readonly learn: {
    group: THREE.Group
    ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>
    label: CSS2DObject
  }

  private target: Smoothed = {
    live: 0,
    motion: 0,
    presence: 0,
    alarm: 0,
    heat: 0,
    occupied: 0,
    packets: 0,
    radius: fresnelRadius(13),
  }
  private value: Smoothed = { ...this.target }
  private personTarget: {
    pos: THREE.Vector3
    confidence: number
    ghosts: THREE.Vector3[]
  } | null = null
  private activity: ActivityKind | null = null
  private alarmOn = false
  private sinceWave = 0
  private anchorKey = ""
  private spawn = 0
  private rxFlash = 0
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
  private readonly tmp = new THREE.Vector3()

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

    this.scene.fog = new THREE.Fog(0x000000, 8, 17)
    this.camera.position.copy(HOME.position)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.target.copy(HOME.target)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.07
    this.controls.enablePan = false
    this.controls.minDistance = 2.5
    this.controls.maxDistance = 13
    this.controls.maxPolarAngle = Math.PI * 0.47
    this.controls.addEventListener("start", this.onInteractStart)
    this.controls.addEventListener("end", this.onInteractEnd)

    this.buildFloor()
    this.dotValues = this.buildDots()
    this.devices = [
      this.device(TX_POS, "TX", "nadajnik"),
      this.device(RX_POS, "RX", "odbiornik"),
    ]
    this.buildLink()
    const packets = this.buildPackets()
    this.packetPositions = packets.positions
    this.packetAlpha = packets.alpha
    this.buildWaves()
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
    const motion = tick?.motion
    const presence = tick?.presence
    const estimate = live ? (presence?.estimate ?? null) : null
    const occupied = state.alarm || state.present

    this.target.live = state.noData ? 0.35 : 1
    this.target.motion = live
      ? clamp(((motion?.score ?? 0) - 0.3) / 1.17, 0, 1.5)
      : 0
    this.target.alarm = state.alarm ? 1 : 0
    this.target.presence = state.present
      ? clamp(0.55 + 0.25 * ((presence?.score ?? 1) - 1), 0.55, 1)
      : 0
    this.target.packets = state.noData
      ? 0
      : clamp((tick?.stats.rate ?? 0) / 5, 0, 14)
    this.target.radius = fresnelRadius(tick?.stats.channel ?? 13)
    this.target.heat = !estimate
      ? 0
      : occupied
        ? 0.35 + 0.65 * Math.min(1, estimate.confidence / 0.6)
        : 0.12
    this.target.occupied = occupied ? 1 : 0
    this.activity = live ? (tick?.activity.kind ?? null) : null

    if (estimate) this.heatTarget.set(estimate.heatmap)
    else this.heatTarget.fill(0)
    this.updateFocus(occupied ? (estimate?.heatmap ?? null) : null)
    this.updateSubcarriers(tick)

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
    // ruch narasta szybko, a gaśnie wolniej, żeby krótki alarm był widoczny
    v.motion = damp(v.motion, t.motion, t.motion > v.motion ? 8 : 2.5, dt)
    v.alarm = damp(v.alarm, t.alarm, t.alarm > v.alarm ? 8 : 2, dt)
    v.presence = damp(v.presence, t.presence, 3, dt)
    v.heat = damp(v.heat, t.heat, 3, dt)
    v.occupied = damp(v.occupied, t.occupied, 3, dt)
    v.packets = damp(v.packets, t.packets, 4, dt)
    v.radius = damp(v.radius, t.radius, 2, dt)

    const u = this.linkUniforms
    u.uTime.value = this.time
    u.uMotion.value = v.motion
    u.uPresence.value = v.presence
    u.uAlarm.value = v.alarm
    u.uOpacity.value = v.live
    u.uR.value = v.radius
    const focus = u.uFocus.value
    for (let i = 0; i < FOCUS_BINS; i++)
      focus[i] = damp(focus[i], this.focusTarget[i], 3, dt)
    for (let k = 0; k < STRANDS; k++) {
      this.bulge[k] = damp(this.bulge[k], this.bulgeTarget[k], 2, dt)
      this.jitter[k] = damp(this.jitter[k], this.jitterTarget[k], 3, dt)
    }

    this.animateDots(dt)
    this.animateDevices(dt)
    this.animatePackets(dt)
    this.animateWaves(dt)
    this.animatePeople(dt)
    const pulse = 1 + 0.35 * Math.sin(this.time * 5)
    this.learn.ring.scale.setScalar(pulse)
    this.learn.ring.material.opacity = 0.9 - 0.3 * pulse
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
    this.packetUniforms.uPixelRatio.value = ratio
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
    const grid = new THREE.GridHelper(18, 36, 0x27272a, 0x161618)
    grid.position.y = -0.002
    this.scene.add(grid)

    const h = ZONE_M / 2
    const border = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-h, 0, -h),
        new THREE.Vector3(h, 0, -h),
        new THREE.Vector3(h, 0, h),
        new THREE.Vector3(-h, 0, h),
      ]),
      new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.12,
      })
    )
    this.scene.add(border)
    // narożniki strefy
    const corners: THREE.Vector3[] = []
    const c = 0.28
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      const x = sx * h
      const z = sz * h
      corners.push(
        new THREE.Vector3(x, 0, z),
        new THREE.Vector3(x - sx * c, 0, z),
        new THREE.Vector3(x, 0, z),
        new THREE.Vector3(x, 0, z - sz * c)
      )
    }
    this.scene.add(
      new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(corners),
        new THREE.LineBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.55,
        })
      )
    )
    // „Lewo” i „prawo” jak na mapie 2D: patrząc od nadajnika w stronę odbiornika.
    for (const [text, x, z] of [
      ["lewo", -h - 0.3, -0.6],
      ["prawo", h + 0.3, -0.6],
    ] as const) {
      const label = new CSS2DObject(
        labelElement(
          text,
          null,
          "font-mono text-[10px] tracking-[0.3em] text-white/30 uppercase"
        )
      )
      label.position.set(x, 0, z)
      this.scene.add(label)
    }
  }

  /** Kropki na podłodze strefy: jasność = prawdopodobieństwo, że obiekt stoi w tym miejscu (rozkład z lokalizacji). */
  private buildDots() {
    const positions = new Float32Array(DOTS * DOTS * 3)
    for (let j = 0; j < DOTS; j++)
      for (let i = 0; i < DOTS; i++) {
        const p = toWorld({ x: i / (DOTS - 1), y: j / (DOTS - 1) }, 0.004)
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
    const pole = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, -at.y, 0),
        new THREE.Vector3(0, -0.08, 0),
      ]),
      new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.16,
      })
    )
    const base = new THREE.Mesh(
      new THREE.RingGeometry(0.16, 0.17, 64),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.25,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    )
    base.rotation.x = -Math.PI / 2
    base.position.y = -at.y + 0.003
    const label = new CSS2DObject(
      labelElement(
        name,
        role,
        "font-mono text-[11px] tracking-[0.25em] text-white/85 uppercase whitespace-nowrap"
      )
    )
    label.position.set(0, 0.24, 0)
    label.center.set(0.5, 1)
    group.add(core, shell, halo, pole, base, label)
    this.scene.add(group)
    return { core, shell, halo }
  }

  private buildLink() {
    // nici: po jednej na podnośną, każda to łamana z nadajnika do odbiornika
    const n = STRANDS * (STRAND_SEGMENTS + 1)
    const position = new Float32Array(n * 3)
    const aT = new Float32Array(n)
    const aK = new Float32Array(n)
    const index: number[] = []
    for (let k = 0; k < STRANDS; k++)
      for (let i = 0; i <= STRAND_SEGMENTS; i++) {
        const v = k * (STRAND_SEGMENTS + 1) + i
        const t = i / STRAND_SEGMENTS
        const p = TX_POS.clone().lerp(RX_POS, t)
        position.set([p.x, p.y, p.z], v * 3)
        aT[v] = t
        aK[v] = k
        if (i < STRAND_SEGMENTS) index.push(v, v + 1)
      }
    const strands = new THREE.BufferGeometry()
    strands.setAttribute("position", new THREE.BufferAttribute(position, 3))
    strands.setAttribute("aT", new THREE.BufferAttribute(aT, 1))
    strands.setAttribute("aK", new THREE.BufferAttribute(aK, 1))
    strands.setIndex(index)
    const strandLines = new THREE.LineSegments(
      strands,
      new THREE.ShaderMaterial({
        uniforms: {
          ...this.linkUniforms,
          uBulge: { value: this.bulge },
          uJitter: { value: this.jitter },
        },
        vertexShader: STRAND_VERTEX,
        fragmentShader: STRAND_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    )
    strandLines.frustumCulled = false
    this.scene.add(strandLines)

    // elipsoida pierwszej strefy Fresnela: południki i pierścienie
    const ft: number[] = []
    const fa: number[] = []
    const fi: number[] = []
    const push = (t: number, a: number) => {
      ft.push(t)
      fa.push(a)
      return ft.length - 1
    }
    const MERIDIANS = 24
    const SEGMENTS = 90
    for (let m = 0; m < MERIDIANS; m++) {
      const a = (m / MERIDIANS) * Math.PI * 2
      let prev = push(0, a)
      for (let i = 1; i <= SEGMENTS; i++) {
        const next = push(i / SEGMENTS, a)
        fi.push(prev, next)
        prev = next
      }
    }
    const RINGS = 13
    const AROUND = 64
    for (let r = 1; r <= RINGS; r++) {
      const t = r / (RINGS + 1)
      const first = push(t, 0)
      let prev = first
      for (let i = 1; i < AROUND; i++) {
        const next = push(t, (i / AROUND) * Math.PI * 2)
        fi.push(prev, next)
        prev = next
      }
      fi.push(prev, first)
    }
    const fresnel = new THREE.BufferGeometry()
    fresnel.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(ft.length * 3), 3)
    )
    fresnel.setAttribute("aT", new THREE.Float32BufferAttribute(ft, 1))
    fresnel.setAttribute("aA", new THREE.Float32BufferAttribute(fa, 1))
    fresnel.setIndex(fi)
    const ellipsoid = new THREE.LineSegments(
      fresnel,
      new THREE.ShaderMaterial({
        uniforms: this.linkUniforms,
        vertexShader: FRESNEL_VERTEX,
        fragmentShader: FRESNEL_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    )
    ellipsoid.frustumCulled = false
    this.scene.add(ellipsoid)
  }

  /** Paczki CSI lecące od nadajnika do odbiornika (1 kropka na 5 ramek): gdy nadajnik milczy, strumień staje. */
  private buildPackets() {
    const geometry = new THREE.BufferGeometry()
    const positions = new THREE.BufferAttribute(
      new Float32Array(MAX_PACKETS * 3),
      3
    )
    const alpha = new THREE.BufferAttribute(new Float32Array(MAX_PACKETS), 1)
    positions.setUsage(THREE.DynamicDrawUsage)
    alpha.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute("position", positions)
    geometry.setAttribute("aValue", alpha)
    const points = new THREE.Points(
      geometry,
      new THREE.ShaderMaterial({
        uniforms: this.packetUniforms,
        vertexShader: POINTS_VERTEX,
        fragmentShader: PACKET_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    )
    points.frustumCulled = false
    this.scene.add(points)
    return { positions, alpha }
  }

  /** Fale alarmu: pierścienie rozchodzące się od łącza w miejscu ruchu. */
  private buildWaves() {
    for (let i = 0; i < 4; i++) {
      const wave = new THREE.Mesh(
        new THREE.RingGeometry(0.97, 1, 96),
        new THREE.MeshBasicMaterial({
          color: COLORS.motion,
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      )
      wave.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), LINK_DIR)
      wave.visible = false
      this.scene.add(wave)
      this.waves.push(wave)
      this.waveState.push({ age: 1, along: 0.5 })
    }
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
    ground.position.y = 0.006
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
    ring.position.y = 0.008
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
      cross.position.copy(toWorld(a, 0.01))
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

  /**
   * Gdzie wzdłuż łącza jest obiekt: masa rozkładu pozycji zrzutowana na linię nadajnik–odbiornik (z wagą malejącą
   * z odległością od linii), wygładzona i przeskalowana do 1. Bez obiektu: cała linia jednakowo.
   */
  private updateFocus(heatmap: number[] | null) {
    const bins = this.focusTarget
    if (!heatmap) {
      bins.fill(1)
      return
    }
    bins.fill(0)
    for (let i = 0; i < heatmap.length; i++) {
      const value = heatmap[i]
      if (!value) continue
      const x = ((i % GRID) + 0.5) / GRID
      const y = (Math.floor(i / GRID) + 0.5) / GRID
      const { along, across } = linkCoords(x, y)
      if (along < 0 || along > 1) continue
      const bin = Math.min(FOCUS_BINS - 1, Math.floor(along * FOCUS_BINS))
      bins[bin] += value * Math.exp(-(across * across) / (2 * 0.15 * 0.15))
    }
    for (let pass = 0; pass < 2; pass++) {
      const copy = bins.slice()
      for (let i = 0; i < FOCUS_BINS; i++)
        bins[i] =
          (copy[Math.max(0, i - 1)] +
            2 * copy[i] +
            copy[Math.min(FOCUS_BINS - 1, i + 1)]) /
          4
    }
    const max = Math.max(...bins)
    for (let i = 0; i < FOCUS_BINS; i++)
      bins[i] = max > 0 ? 0.25 + 0.75 * (bins[i] / max) : 1
  }

  /**
   * Kształt wiązki z CSI: o ile średnia amplituda każdej podnośnej w tej paczce odbiega od profilu pustej strefy
   * (wybrzuszenie) i jak bardzo zmienia się między kolejnymi ramkami (drganie). Siłę obu daje detektor, nie te liczby:
   * tu liczy się tylko to, które podnośne reagują najmocniej.
   */
  private updateSubcarriers(tick: Tick | null) {
    const frames = tick?.frames ?? []
    const baseline = tick?.baseline ?? null
    if (!frames.length || !baseline || baseline.length !== STRANDS) {
      if (!baseline) {
        this.bulgeTarget.fill(1)
        this.jitterTarget.fill(1)
      }
      return
    }
    for (let k = 0; k < STRANDS; k++) {
      let sum = 0
      let change = 0
      for (let f = 0; f < frames.length; f++) {
        sum += frames[f][k] ?? 0
        if (f > 0)
          change += Math.abs((frames[f][k] ?? 0) - (frames[f - 1][k] ?? 0))
      }
      const mean = sum / frames.length
      const dev = baseline[k] > 0 ? Math.abs(mean / baseline[k] - 1) : 0
      this.deviation[k] = 0.7 * this.deviation[k] + 0.3 * dev
      if (frames.length > 1)
        this.variability[k] =
          0.7 * this.variability[k] + (0.3 * change) / (frames.length - 1)
    }
    // pierwiastek: wybrzusza się więcej nici, a nie tylko kilka najsilniejszych podnośnych
    normalizeInto(this.bulgeTarget, this.deviation, 0.5)
    normalizeInto(this.jitterTarget, this.variability, 0.5)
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
    this.rxFlash = Math.max(0, this.rxFlash - dt * 4)
    this.devices.forEach((d, i) => {
      const flash = i === 1 ? this.rxFlash : 0
      d.core.material.opacity = 0.4 + 0.6 * live
      d.core.scale.setScalar(1 + 0.25 * flash)
      d.halo.material.opacity = (0.04 + 0.06 * live) * (1 + flash)
      d.shell.rotation.y += dt * (i ? -0.25 : 0.25) * (0.3 + live)
      d.shell.rotation.x += dt * 0.07
    })
  }

  private animatePackets(dt: number) {
    const v = this.value
    this.spawn += dt * v.packets
    while (this.spawn >= 1) {
      this.spawn -= 1
      const free = this.packets.find((p) => p.t < 0)
      if (free) {
        free.t = 0
        free.angle = Math.random() * Math.PI * 2
        free.seed = Math.random()
      }
    }
    const pos = this.packetPositions.array as Float32Array
    const alpha = this.packetAlpha.array as Float32Array
    const focus = this.linkUniforms.uFocus.value
    const p = this.tmp
    this.packets.forEach((packet, i) => {
      if (packet.t >= 0) {
        packet.t += dt / PACKET_TRAVEL_S
        if (packet.t > 1) {
          packet.t = -1
          this.rxFlash = 1
        }
      }
      if (packet.t < 0) {
        alpha[i] = 0
        return
      }
      const t = packet.t
      const env = 2 * Math.sqrt(t * (1 - t))
      const w = focus[Math.min(FOCUS_BINS - 1, Math.floor(t * FOCUS_BINS))]
      const r =
        v.radius *
        env *
        (0.03 +
          v.motion *
            (0.55 + 0.45 * w) *
            0.9 *
            Math.sin(packet.seed * 50 + this.time * 7))
      p.copy(TX_POS)
        .lerp(RX_POS, t)
        .addScaledVector(LINK_SIDE, Math.cos(packet.angle) * r)
        .addScaledVector(LINK_UP, Math.sin(packet.angle) * r)
      pos.set([p.x, p.y, p.z], i * 3)
      alpha[i] = (0.35 + 0.6 * v.live) * Math.min(1, t * 12, (1 - t) * 12)
    })
    this.packetPositions.needsUpdate = true
    this.packetAlpha.needsUpdate = true
  }

  /** Nowa fala przy włączeniu alarmu ruchu i co 1,3 s, dopóki trwa; środek tam, gdzie rozkład ma szczyt przy linii. */
  private animateWaves(dt: number) {
    const alarm = this.target.alarm > 0
    this.sinceWave += dt
    if (alarm && (!this.alarmOn || this.sinceWave > 1.3)) {
      const slot = this.waveState.findIndex((w) => w.age >= 1)
      if (slot >= 0) {
        const bins = this.focusTarget
        const peak = bins.indexOf(Math.max(...bins))
        this.waveState[slot] = {
          age: 0,
          along: bins.every((b) => b === 1) ? 0.5 : (peak + 0.5) / FOCUS_BINS,
        }
      }
      this.sinceWave = 0
    }
    this.alarmOn = alarm
    this.waves.forEach((wave, i) => {
      const state = this.waveState[i]
      state.age = Math.min(1, state.age + dt / 1.4)
      wave.visible = state.age < 1
      if (!wave.visible) return
      const along = state.along
      const r0 = this.value.radius * 2 * Math.sqrt(along * (1 - along))
      wave.position.copy(TX_POS).lerp(RX_POS, along)
      wave.scale.setScalar(r0 + state.age * 1.1)
      wave.material.opacity = 0.75 * (1 - state.age) ** 2
    })
  }

  private animatePeople(dt: number) {
    const target = this.personTarget
    const main = this.person
    const visible = !!target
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
    const moving = this.target.alarm > 0 || this.activity === "fast"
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
      const at = target?.ghosts[i]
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

/** Przeskalowanie do maksimum 1 (z wykładnikiem `gamma`); bez sygnału wszystkie jednakowo. */
function normalizeInto(out: Float32Array, values: Float32Array, gamma = 1) {
  let max = 0
  for (const v of values) max = Math.max(max, v)
  for (let i = 0; i < out.length; i++)
    out[i] = max > 1e-6 ? (values[i] / max) ** gamma : 1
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
