import * as THREE from "three"

// „Sieciowy” model człowieka bez plików z zewnątrz (zero modeli i licencji do opisania): kilkanaście brył o przekroju
// eliptycznym zszytych w siatkę trójkątów, rysowanych jako krawędzie, węzły i delikatny kontur (fresnel).
// Stawy to zagnieżdżone grupy, więc model chodzi, gdy przesuwa się wskazana pozycja.
// Wymiary w metrach: wzrost ~1,8 m, stopy na y = 0, przodem do +Z.

/** Przekrój bryły: położenie wzdłuż osi (0..1), półosie przekroju w x i z, przesunięcie przekroju w z. */
type Section = readonly [t: number, rx: number, rz: number, dz?: number]

const HIP_Y = 0.95

const TORSO: Section[] = [
  [0, 0.13, 0.09],
  [0.1, 0.165, 0.105],
  [0.25, 0.155, 0.1],
  [0.4, 0.14, 0.092],
  [0.58, 0.155, 0.1],
  [0.74, 0.178, 0.11, 0.008],
  [0.87, 0.19, 0.1],
  [0.95, 0.15, 0.085],
  [1, 0.07, 0.06],
]
const NECK: Section[] = [
  [0, 0.056, 0.052],
  [0.5, 0.05, 0.048],
  [1, 0.052, 0.05],
]
const HEAD: Section[] = [
  [0, 0.035, 0.04, 0.02],
  [0.14, 0.07, 0.085, 0.015],
  [0.32, 0.088, 0.1, 0.006],
  [0.52, 0.095, 0.105],
  [0.72, 0.09, 0.1, -0.005],
  [0.88, 0.07, 0.08, -0.008],
  [1, 0.035, 0.04, -0.005],
]
const UPPER_ARM: Section[] = [
  [0, 0.055, 0.055],
  [0.2, 0.05, 0.048],
  [0.55, 0.043, 0.042],
  [1, 0.037, 0.036],
]
const FOREARM: Section[] = [
  [0, 0.038, 0.037],
  [0.25, 0.04, 0.036],
  [0.7, 0.032, 0.028],
  [1, 0.027, 0.022],
]
/** dłoń płasko wzdłuż z (wnętrzem do uda) */
const HAND: Section[] = [
  [0, 0.017, 0.028],
  [0.35, 0.019, 0.04],
  [0.7, 0.016, 0.037],
  [1, 0.01, 0.016],
]
const THIGH: Section[] = [
  [0, 0.08, 0.082],
  [0.18, 0.078, 0.075],
  [0.6, 0.06, 0.058],
  [1, 0.046, 0.046],
]
const SHIN: Section[] = [
  [0, 0.05, 0.05],
  [0.22, 0.053, 0.052, -0.008],
  [0.65, 0.04, 0.038],
  [1, 0.03, 0.03],
]
/** stopa budowana wzdłuż -y i obracana do przodu: rz to tu wysokość */
const FOOT: Section[] = [
  [0, 0.035, 0.03],
  [0.2, 0.042, 0.035],
  [0.55, 0.046, 0.028],
  [0.85, 0.045, 0.02],
  [1, 0.03, 0.014],
]

const LINE_VERTEX = /* glsl */ `
varying float vH;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vH = wp.y;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`

// Odsłanianie: widać tylko część poniżej uReveal, a na krawędzi świeci pas skanu.
const LINE_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uReveal;
varying float vH;
void main() {
  float shown = step(vH, uReveal);
  float band = exp(-pow((vH - uReveal) * 16.0, 2.0));
  gl_FragColor = vec4(uColor * (1.0 + 2.0 * band), (0.4 * shown + 0.9 * band) * uOpacity);
  #include <colorspace_fragment>
}`

const POINT_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uSize;
uniform float uPixelRatio;
attribute float aSeed;
varying float vH;
varying float vTwinkle;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec4 mv = viewMatrix * wp;
  vH = wp.y;
  vTwinkle = 0.55 + 0.45 * sin(uTime * (1.2 + 2.0 * aSeed) + aSeed * 40.0);
  gl_PointSize = uSize * uPixelRatio * (0.75 + 0.5 * vTwinkle) * (5.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}`

const POINT_FRAGMENT = /* glsl */ `
uniform vec3 uPointColor;
uniform float uOpacity;
uniform float uReveal;
varying float vH;
varying float vTwinkle;
void main() {
  float d = length(gl_PointCoord - 0.5);
  if (d > 0.5) discard;
  float shown = step(vH, uReveal);
  float band = exp(-pow((vH - uReveal) * 16.0, 2.0));
  float a = (smoothstep(0.5, 0.05, d) * vTwinkle * shown + band) * uOpacity;
  gl_FragColor = vec4(uPointColor, a);
  #include <colorspace_fragment>
}`

const SHELL_VERTEX = /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
varying float vH;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vH = wp.y;
  vNormal = normalize(mat3(modelMatrix) * normal);
  vView = normalize(cameraPosition - wp.xyz);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`

// Delikatny kontur (fresnel): jaśniej tam, gdzie powierzchnia jest prawie równoległa do linii wzroku.
const SHELL_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uReveal;
varying vec3 vNormal;
varying vec3 vView;
varying float vH;
void main() {
  float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.4);
  gl_FragColor = vec4(uColor, rim * 0.12 * uOpacity * step(vH, uReveal));
  #include <colorspace_fragment>
}`

export class NetworkFigure {
  readonly root = new THREE.Group()
  private readonly uniforms = {
    uColor: { value: new THREE.Color("#3b82f6") },
    uPointColor: { value: new THREE.Color("#bfdbfe") },
    uOpacity: { value: 0 },
    uReveal: { value: -0.2 },
    uTime: { value: 0 },
    uSize: { value: 3 },
    uPixelRatio: { value: 1 },
  }
  private readonly materials: THREE.ShaderMaterial[]
  private readonly geometries: THREE.BufferGeometry[] = []
  private readonly pelvis: THREE.Group
  private readonly head: THREE.Group
  private readonly shoulder: [THREE.Group, THREE.Group]
  private readonly elbow: [THREE.Group, THREE.Group]
  private readonly hip: [THREE.Group, THREE.Group]
  private readonly knee: [THREE.Group, THREE.Group]
  private readonly ankle: [THREE.Group, THREE.Group]

  constructor(seed = 7) {
    const rand = mulberry32(seed)
    const common = {
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }
    const line = new THREE.ShaderMaterial({
      ...common,
      vertexShader: LINE_VERTEX,
      fragmentShader: LINE_FRAGMENT,
    })
    const point = new THREE.ShaderMaterial({
      ...common,
      vertexShader: POINT_VERTEX,
      fragmentShader: POINT_FRAGMENT,
    })
    const shell = new THREE.ShaderMaterial({
      ...common,
      vertexShader: SHELL_VERTEX,
      fragmentShader: SHELL_FRAGMENT,
    })
    this.materials = [line, point, shell]

    const add = (
      parent: THREE.Object3D,
      y0: number,
      y1: number,
      sections: Section[],
      segments: number
    ) => {
      const geometry = tube(y0, y1, sections, segments, rand)
      const edges = new THREE.WireframeGeometry(geometry)
      const nodes = new THREE.BufferGeometry()
      const count = geometry.getAttribute("position").count
      nodes.setAttribute("position", geometry.getAttribute("position"))
      nodes.setAttribute(
        "aSeed",
        new THREE.Float32BufferAttribute(
          Array.from({ length: count }, () => rand()),
          1
        )
      )
      this.geometries.push(geometry, edges, nodes)
      const group = new THREE.Group()
      group.add(new THREE.Mesh(geometry, shell))
      group.add(new THREE.LineSegments(edges, line))
      group.add(new THREE.Points(nodes, point))
      parent.add(group)
      return group
    }
    const joint = (parent: THREE.Object3D, x: number, y: number, z = 0) => {
      const group = new THREE.Group()
      group.position.set(x, y, z)
      parent.add(group)
      return group
    }

    this.pelvis = joint(this.root, 0, HIP_Y)
    add(this.pelvis, -0.07, 0.53, TORSO, 12)
    add(this.pelvis, 0.5, 0.64, NECK, 8)
    this.head = joint(this.pelvis, 0, 0.73, 0.012)
    add(this.head, -0.12, 0.12, HEAD, 10)

    const side = (sign: 1 | -1) => {
      const shoulder = joint(this.pelvis, 0.19 * sign, 0.47)
      shoulder.rotation.z = 0.09 * sign
      add(shoulder, 0, -0.29, UPPER_ARM, 8)
      const elbow = joint(shoulder, 0, -0.29)
      add(elbow, 0, -0.255, FOREARM, 7)
      const wrist = joint(elbow, 0, -0.255)
      add(wrist, 0, -0.17, HAND, 6)

      const hip = joint(this.pelvis, 0.095 * sign, -0.02)
      hip.rotation.z = 0.025 * sign
      add(hip, 0, -0.43, THIGH, 9)
      const knee = joint(hip, 0, -0.43)
      add(knee, 0, -0.42, SHIN, 8)
      const ankle = joint(knee, 0, -0.42)
      // Stopa leży wzdłuż +Z: bryła wzdłuż -y obrócona o -90° wokół x (pięta trochę za kostką).
      const foot = add(ankle, 0.06, -0.19, FOOT, 7)
      foot.rotation.x = -Math.PI / 2
      foot.position.y = -0.045
      return { shoulder, elbow, hip, knee, ankle }
    }
    const left = side(1)
    const right = side(-1)
    this.shoulder = [left.shoulder, right.shoulder]
    this.elbow = [left.elbow, right.elbow]
    this.hip = [left.hip, right.hip]
    this.knee = [left.knee, right.knee]
    this.ankle = [left.ankle, right.ankle]
    this.pose(0, 0, 0)
  }

  /** Jawność (0..1) i wysokość odsłonięcia w metrach (powyżej niej modelu nie widać). */
  setLook(opacity: number, reveal: number) {
    this.uniforms.uOpacity.value = opacity
    this.uniforms.uReveal.value = reveal
    this.root.visible = opacity > 0.002
  }

  setPixelRatio(ratio: number) {
    this.uniforms.uPixelRatio.value = ratio
  }

  /**
   * Postawa: `walk` 0 = stoi (oddech, rozglądanie się), 1 = pełny krok; `phase` to faza cyklu chodu (2π = dwa kroki).
   * Lewa noga do przodu, gdy sin(phase) > 0; ręce idą przeciwnie do nóg.
   */
  pose(time: number, walk: number, phase: number) {
    this.uniforms.uTime.value = time
    const s = Math.sin(phase)
    const c = Math.cos(phase)
    const breathe = Math.sin(time * 1.6)
    this.pelvis.position.y =
      HIP_Y - 0.03 * walk + 0.03 * walk * Math.abs(c) + 0.003 * breathe
    this.pelvis.rotation.y = 0.07 * walk * s
    this.hip[0].rotation.x = -0.42 * walk * s
    this.hip[1].rotation.x = 0.42 * walk * s
    // kolano zgina się w fazie przenoszenia nogi (udo idzie do przodu)
    this.knee[0].rotation.x = walk * (0.06 + 0.9 * Math.max(0, c) ** 2)
    this.knee[1].rotation.x = walk * (0.06 + 0.9 * Math.max(0, -c) ** 2)
    for (const i of [0, 1])
      this.ankle[i].rotation.x =
        -(this.hip[i].rotation.x + this.knee[i].rotation.x) * 0.8
    this.shoulder[0].rotation.x = 0.34 * walk * s + 0.015 * breathe
    this.shoulder[1].rotation.x = -0.34 * walk * s + 0.015 * breathe
    this.elbow[0].rotation.x = -0.12 - 0.3 * walk * Math.max(0, -s)
    this.elbow[1].rotation.x = -0.12 - 0.3 * walk * Math.max(0, s)
    this.head.rotation.x = 0.03 * Math.sin(time * 0.5)
    this.head.rotation.y = 0.14 * Math.sin(time * 0.23) * (1 - walk)
  }

  dispose() {
    this.geometries.forEach((g) => g.dispose())
    this.materials.forEach((m) => m.dispose())
  }
}

/**
 * Bryła wzdłuż osi y od y0 do y1: pierścienie o przekroju eliptycznym, co drugi obrócony o pół kroku (siatka wygląda
 * jak sieć trójkątów), zamknięta na końcach węzłem na osi. Lekkie losowe odchyłki promieni dają wygląd low-poly.
 * Normalne liczone z przekroju, bo do konturu wystarczy kierunek od osi.
 */
function tube(
  y0: number,
  y1: number,
  sections: Section[],
  segments: number,
  rand: () => number
) {
  const position: number[] = []
  const normal: number[] = []
  const index: number[] = []
  const length = y1 - y0
  const dir = Math.sign(length)
  sections.forEach(([t, rx, rz, dz = 0], i) => {
    for (let j = 0; j < segments; j++) {
      const a = ((j + (i % 2) * 0.5) / segments) * Math.PI * 2
      const k = 1 + (rand() - 0.5) * 0.14
      position.push(
        Math.cos(a) * rx * k,
        y0 + t * length,
        Math.sin(a) * rz * k + dz
      )
      const nx = Math.cos(a) / rx
      const nz = Math.sin(a) / rz
      const n = Math.hypot(nx, nz)
      normal.push(nx / n, 0, nz / n)
    }
  })
  for (let i = 0; i + 1 < sections.length; i++)
    for (let j = 0; j < segments; j++) {
      const a = i * segments + j
      const b = i * segments + ((j + 1) % segments)
      index.push(a, a + segments, b, b, a + segments, b + segments)
    }
  const cap = (ring: number, outward: number) => {
    const [t, rx, rz, dz = 0] = sections[ring]
    const center = position.length / 3
    position.push(0, y0 + t * length + outward * Math.min(rx, rz) * 0.6, dz)
    normal.push(0, outward, 0)
    for (let j = 0; j < segments; j++)
      index.push(
        center,
        ring * segments + j,
        ring * segments + ((j + 1) % segments)
      )
  }
  cap(0, -dir)
  cap(sections.length - 1, dir)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(position, 3)
  )
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3))
  geometry.setIndex(index)
  return geometry
}

/** Powtarzalny generator liczb losowych, żeby sylwetka wyglądała tak samo po każdym odświeżeniu. */
function mulberry32(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
