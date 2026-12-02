import * as THREE from "three"

import {
  ARM_Y,
  BARRIER_Z,
  GAUGE,
  POSTS,
  ROAD_HALF,
} from "@/components/dashboard-3d/layout"

// Przejazd kolejowy w stylu sceny: ciemne bryły z jasnym konturem, czerwień tylko na rogatkach i sygnalizatorach.
// Jednotorowa linia wzdłuż X, droga dwupasowa wzdłuż Z, dwie półrogatki po skosie (layout.ts). Ramiona są opuszczone,
// gdy system jest uzbrojony (alert pociągu), a światła migają wtedy na przemian; bez alertu ramiona się podnoszą.

const LENGTH = 60
const SLEEPER_STEP = 0.6
const ARM_LENGTH = 3.4
const ARM_SEGMENTS = 7
/** ramię podniesione prawie pionowo */
const ARM_OPEN = Math.PI / 2 - 0.08

const COLORS = {
  asphalt: 0x151518,
  ballast: 0x0d0d10,
  sleeper: 0x212126,
  rail: 0x4b4f58,
  marking: 0xd4d4d8,
  body: 0x111113,
  edge: 0x71717a,
  red: 0xdc2626,
  white: 0xd4d4d8,
}
const LAMP_ON = new THREE.Color(0xff3b3b)
const LAMP_OFF = new THREE.Color(0x2a0b0b)

type Barrier = {
  pivot: THREE.Group
  arm: -1 | 1
  lamps: [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial]
}

export class Crossing {
  readonly group = new THREE.Group()
  private readonly barriers: Barrier[]
  private armedTarget = true
  /** 1 = ramiona opuszczone */
  private closed = 1

  constructor() {
    this.group.add(this.road(), this.track())
    this.barriers = POSTS.map((p) => this.post(p))
  }

  /** Alert pociągu (decision.armed): rogatki opuszczone i migające światła. */
  setArmed(armed: boolean) {
    this.armedTarget = armed
  }

  update(dt: number, time: number) {
    // ramię rusza się ze stałą prędkością (~4 s na pełny ruch), jak napęd rogatki
    const target = this.armedTarget ? 1 : 0
    const step = dt / 4
    this.closed += Math.max(-step, Math.min(step, target - this.closed))
    const blink = this.armedTarget ? Math.sin(time * Math.PI * 2) : 0
    for (const b of this.barriers) {
      b.pivot.rotation.z = b.arm * ARM_OPEN * (1 - this.closed)
      b.lamps[0].color.lerpColors(LAMP_OFF, LAMP_ON, Math.max(0, blink))
      b.lamps[1].color.lerpColors(LAMP_OFF, LAMP_ON, Math.max(0, -blink))
    }
  }

  private road() {
    const group = new THREE.Group()
    const asphalt = flat(ROAD_HALF * 2, LENGTH, COLORS.asphalt)
    asphalt.position.y = 0.004
    group.add(asphalt)
    // linie krawędziowe, przerywana oś (bez niej nad torem) i linie zatrzymania przed rogatkami
    const rects: [number, number, number, number][] = []
    const w = 0.12
    for (const x of [-ROAD_HALF + 0.2, ROAD_HALF - 0.2])
      rects.push([x - w / 2, -LENGTH / 2, x + w / 2, LENGTH / 2])
    for (let z = -LENGTH / 2; z < LENGTH / 2; z += 6)
      if (Math.abs(z + 1.5) > 2.6) rects.push([-w / 2, z, w / 2, z + 3])
    rects.push([0.2, BARRIER_Z + 0.5, ROAD_HALF - 0.2, BARRIER_Z + 0.8])
    rects.push([-ROAD_HALF + 0.2, -BARRIER_Z - 0.8, -0.2, -BARRIER_Z - 0.5])
    const markings = new THREE.Mesh(
      quads(rects, 0.006),
      new THREE.MeshBasicMaterial({
        color: COLORS.marking,
        transparent: true,
        opacity: 0.32,
      })
    )
    group.add(markings)
    return group
  }

  private track() {
    const group = new THREE.Group()
    const ballast = flat(LENGTH, 3.4, COLORS.ballast)
    ballast.position.y = 0.002
    group.add(ballast)
    // podkłady poza jezdnią (na przejeździe tor przykrywa nawierzchnia)
    const xs: number[] = []
    for (let x = -LENGTH / 2; x <= LENGTH / 2; x += SLEEPER_STEP)
      if (Math.abs(x) > ROAD_HALF + 0.3) xs.push(x)
    const sleepers = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.24, 0.05, 2.5),
      new THREE.MeshBasicMaterial({ color: COLORS.sleeper }),
      xs.length
    )
    const m = new THREE.Matrix4()
    xs.forEach((x, i) =>
      sleepers.setMatrixAt(i, m.makeTranslation(x, 0.025, 0))
    )
    group.add(sleepers)
    for (const z of [-GAUGE / 2, GAUGE / 2]) {
      const rail = new THREE.Mesh(
        new THREE.BoxGeometry(LENGTH, 0.06, 0.06),
        new THREE.MeshBasicMaterial({ color: COLORS.rail })
      )
      rail.position.set(0, 0.075, z)
      group.add(rail)
    }
    return group
  }

  /**
   * Słupek półrogatki: napęd z ramieniem w biało-czerwone pasy, sygnalizator z dwiema lampami i krzyż św. Andrzeja,
   * zwrócone do nadjeżdżających (`face`), ramię w stronę środka jezdni (`arm`).
   */
  private post(p: (typeof POSTS)[number]): Barrier {
    const group = new THREE.Group()
    group.position.set(p.x, 0, p.z)
    group.add(box(0.12, 2.5, 0.12, 0, 1.25, 0, COLORS.body, true))
    group.add(box(0.36, 1, 0.3, -p.arm * 0.12, 0.5, 0, COLORS.body, true))

    const pivot = new THREE.Group()
    pivot.position.set(p.arm * 0.12, ARM_Y, 0)
    const segment = ARM_LENGTH / ARM_SEGMENTS
    for (let i = 0; i < ARM_SEGMENTS; i++)
      pivot.add(
        box(
          segment,
          0.07,
          0.05,
          p.arm * (0.1 + segment * (i + 0.5)),
          0,
          0,
          i % 2 ? COLORS.white : COLORS.red,
          false
        )
      )
    pivot.add(box(0.3, 0.12, 0.08, -p.arm * 0.22, 0, 0, COLORS.body, true))
    group.add(pivot)

    // sygnalizator: belka i dwie lampy zwrócone do nadjeżdżających
    group.add(box(0.7, 0.08, 0.05, 0, 1.85, p.face * 0.06, COLORS.body, true))
    const lamps = [-0.22, 0.22].map((dx) => {
      const material = new THREE.MeshBasicMaterial({ color: LAMP_OFF })
      const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.09, 24), material)
      lamp.position.set(dx, 1.85, p.face * 0.09)
      if (p.face < 0) lamp.rotation.y = Math.PI
      group.add(lamp)
      return material
    }) as [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial]

    // krzyż św. Andrzeja
    for (const angle of [0.72, -0.72]) {
      const bar = box(0.95, 0.09, 0.02, 0, 0, 0, COLORS.white, false)
      const outline = new THREE.LineSegments(
        new THREE.EdgesGeometry(bar.geometry),
        new THREE.LineBasicMaterial({ color: COLORS.red })
      )
      const cross = new THREE.Group()
      cross.add(bar, outline)
      cross.position.set(0, 2.32, p.face * 0.07)
      cross.rotation.z = angle
      group.add(cross)
    }
    this.group.add(group)
    return { pivot, arm: p.arm, lamps }
  }
}

/** Prostokąt na podłodze. */
function flat(width: number, depth: number, color: number) {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, depth),
    new THREE.MeshBasicMaterial({ color })
  )
  mesh.rotation.x = -Math.PI / 2
  return mesh
}

/** Prostopadłościan, opcjonalnie z jasnym konturem krawędzi. */
function box(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  color: number,
  outlined: boolean
) {
  const geometry = new THREE.BoxGeometry(w, h, d)
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color }))
  mesh.position.set(x, y, z)
  if (outlined)
    mesh.add(
      new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry),
        new THREE.LineBasicMaterial({
          color: COLORS.edge,
          transparent: true,
          opacity: 0.7,
        })
      )
    )
  return mesh
}

/** Wiele prostokątów [x0, z0, x1, z1] na wysokości `y` w jednej geometrii (oznakowanie poziome). */
function quads(rects: [number, number, number, number][], y: number) {
  const position: number[] = []
  const index: number[] = []
  rects.forEach(([x0, z0, x1, z1], i) => {
    position.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1)
    const v = i * 4
    index.push(v, v + 2, v + 1, v, v + 3, v + 2)
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(position, 3)
  )
  geometry.setIndex(index)
  return geometry
}
