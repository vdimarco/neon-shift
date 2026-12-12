import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { City, District, roadCenter } from "../city/city";
import { Game } from "../sim/game";

const DISTRICT_TINT: Record<District, number> = {
  downtown: 0x8fa3c4,
  port: 0x9c7b62,
  residential: 0xa88f7c,
  ravine: 0x6f7378,
};

/** A wall texture with windows. Lit windows also drive the glow map. */
function windowTextures(seed: number): { map: THREE.CanvasTexture; glow: THREE.CanvasTexture } {
  const size = 256;
  const wall = document.createElement("canvas");
  const glow = document.createElement("canvas");
  wall.width = wall.height = glow.width = glow.height = size;
  const w = wall.getContext("2d")!;
  const g = glow.getContext("2d")!;
  w.fillStyle = "#3a3d45";
  w.fillRect(0, 0, size, size);
  g.fillStyle = "#000";
  g.fillRect(0, 0, size, size);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const cols = 8;
  const rows = 8;
  const cw = size / cols;
  const rh = size / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * cw + cw * 0.22;
      const y = r * rh + rh * 0.25;
      const ww = cw * 0.56;
      const wh = rh * 0.5;
      w.fillStyle = "#1b1d22";
      w.fillRect(x, y, ww, wh);
      const roll = rnd();
      if (roll < 0.34) {
        const warm = rnd() < 0.75;
        g.fillStyle = warm ? `rgba(255, ${190 + Math.floor(rnd() * 40)}, 120, 1)` : "rgba(150, 200, 255, 1)";
        g.fillRect(x, y, ww, wh);
        w.fillStyle = warm ? "#6b5a3a" : "#3f5468";
        w.fillRect(x, y, ww, wh);
      }
    }
  }
  const map = new THREE.CanvasTexture(wall);
  const glowTex = new THREE.CanvasTexture(glow);
  for (const t of [map, glowTex]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
  }
  return { map, glow: glowTex };
}

/** A soft round spot, used for street light pools and the helicopter beam. */
function radialTexture(inner: string, outer: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d")!;
  const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, inner);
  grad.addColorStop(1, outer);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Box geometry whose side UVs repeat every 4 metres, so windows keep their size. */
function buildingBox(w: number, h: number, d: number): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const uv = geo.getAttribute("uv") as THREE.BufferAttribute;
  // Face order: +x, -x, +y, -y, +z, -z. Four vertices each.
  const faceSize: Array<[number, number] | null> = [[d, h], [d, h], null, null, [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    const fs = faceSize[f];
    for (let k = 0; k < 4; k++) {
      const i = f * 4 + k;
      if (!fs) uv.setXY(i, 0.01, 0.01);
      else uv.setXY(i, uv.getX(i) * (fs[0] / 4), uv.getY(i) * (fs[1] / 4));
    }
  }
  return geo;
}

function tintGeometry(geo: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  const n = geo.getAttribute("position").count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = color.r;
    arr[i * 3 + 1] = color.g;
    arr[i * 3 + 2] = color.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return geo;
}

interface CarMesh {
  group: THREE.Group;
  lightA?: THREE.MeshStandardMaterial;
  lightB?: THREE.MeshStandardMaterial;
}

function makeCar(body: number, police: boolean): CarMesh {
  const group = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: body, roughness: 0.45, metalness: 0.4 });
  const lower = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.8, 2.0), bodyMat);
  lower.position.y = 0.6;
  group.add(lower);
  const cabinMat = new THREE.MeshStandardMaterial({ color: police ? 0x111111 : 0x1d2530, roughness: 0.2, metalness: 0.6 });
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.65, 1.75), cabinMat);
  cabin.position.set(-0.3, 1.3, 0);
  group.add(cabin);
  const head = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2c8, emissiveIntensity: 2 });
  const tail = new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff2020, emissiveIntensity: 1.4 });
  for (const s of [-0.65, 0.65]) {
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.22, 0.4), head);
    h.position.set(2.22, 0.7, s);
    group.add(h);
    const t = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.2, 0.45), tail);
    t.position.set(-2.22, 0.7, s);
    group.add(t);
  }
  const mesh: CarMesh = { group };
  if (police) {
    mesh.lightA = new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff1030, emissiveIntensity: 3 });
    mesh.lightB = new THREE.MeshStandardMaterial({ color: 0x000022, emissive: 0x2050ff, emissiveIntensity: 3 });
    const a = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 0.7), mesh.lightA);
    a.position.set(-0.3, 1.72, -0.45);
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 0.7), mesh.lightB);
    b.position.set(-0.3, 1.72, 0.45);
    group.add(a, b);
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(4.42, 0.25, 2.02),
      new THREE.MeshStandardMaterial({ color: 0x1f3ea8, roughness: 0.5 }),
    );
    stripe.position.y = 0.75;
    group.add(stripe);
  }
  return mesh;
}

export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private city: City;
  private player: CarMesh;
  private playerAlt: CarMesh;
  private headlight: THREE.SpotLight;
  private police = new Map<number, CarMesh>();
  private roadblocks = new Map<string, THREE.Group>();
  private jobMarker: THREE.Group;
  private safeMarkers: THREE.Group[] = [];
  private heliBeam: THREE.Mesh;
  private heliBody: THREE.Group;
  private snow: THREE.Points;
  private camTarget = new THREE.Vector3();
  private camPos = new THREE.Vector3();
  private time = 0;

  constructor(canvas: HTMLCanvasElement, city: City) {
    this.city = city;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene.background = new THREE.Color(0x0a0f1c);
    this.scene.fog = new THREE.FogExp2(0x0d1424, 0.0042);
    this.camera = new THREE.PerspectiveCamera(50, 1, 1, 2000);

    this.scene.add(new THREE.HemisphereLight(0x7d8fc0, 0x1a1820, 0.9));
    const moon = new THREE.DirectionalLight(0xb8c8ff, 0.7);
    moon.position.set(-200, 300, -100);
    this.scene.add(moon);

    this.buildWorld();

    this.player = makeCar(0xe8752a, false);
    this.playerAlt = makeCar(0x3f7d5c, false);
    this.playerAlt.group.visible = false;
    this.scene.add(this.player.group, this.playerAlt.group);
    this.headlight = new THREE.SpotLight(0xfff1d0, 220, 70, 0.55, 0.6, 1.6);
    this.headlight.position.set(0, 2, 0);
    this.scene.add(this.headlight, this.headlight.target);

    this.jobMarker = this.makeBeacon(0xffb020);
    this.scene.add(this.jobMarker);
    for (const s of city.safehouses) {
      const m = this.makeBeacon(0x3ee07a);
      m.position.set(s.x, 0, s.z);
      this.safeMarkers.push(m);
      this.scene.add(m);
    }

    const beamTex = radialTexture("rgba(255,255,240,0.9)", "rgba(255,255,240,0)");
    this.heliBeam = new THREE.Mesh(
      new THREE.CircleGeometry(36, 40),
      new THREE.MeshBasicMaterial({ map: beamTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.heliBeam.rotation.x = -Math.PI / 2;
    this.heliBeam.position.y = 0.3;
    this.heliBeam.visible = false;
    this.scene.add(this.heliBeam);
    this.heliBody = new THREE.Group();
    const hb = new THREE.Mesh(new THREE.BoxGeometry(6, 2, 2.2), new THREE.MeshStandardMaterial({ color: 0x222831 }));
    const rotor = new THREE.Mesh(new THREE.BoxGeometry(12, 0.1, 0.4), new THREE.MeshStandardMaterial({ color: 0x111111 }));
    rotor.position.y = 1.4;
    rotor.name = "rotor";
    this.heliBody.add(hb, rotor);
    this.heliBody.visible = false;
    this.scene.add(this.heliBody);

    this.snow = this.makeSnow();
    this.scene.add(this.snow);
  }

  private makeBeacon(color: number): THREE.Group {
    const g = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(5.5, 7, 40),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.25;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(1.2, 2.5, 60, 16, 1, true),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
    beam.position.y = 30;
    g.add(ring, beam);
    return g;
  }

  private makeSnow(): THREE.Points {
    const count = 3500;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 220;
      pos[i * 3 + 1] = Math.random() * 90;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 220;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.5, transparent: true, opacity: 0.85, depthWrite: false });
    return new THREE.Points(geo, mat);
  }

  private buildWorld() {
    const city = this.city;
    const S = city.size;

    // Ground (asphalt) and the frozen lake to the south.
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(S + 600, S + 600),
      new THREE.MeshStandardMaterial({ color: 0x23262e, roughness: 0.9 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(S / 2, 0, S / 2);
    this.scene.add(ground);
    const lake = new THREE.Mesh(
      new THREE.PlaneGeometry(S + 600, 300),
      new THREE.MeshStandardMaterial({ color: 0x14243a, roughness: 0.25, metalness: 0.3, emissive: 0x050b16 }),
    );
    lake.rotation.x = -Math.PI / 2;
    lake.position.set(S / 2, 0.05, S + 150 + 4);
    this.scene.add(lake);

    // Snowy sidewalks and park blocks.
    const plates: THREE.BufferGeometry[] = [];
    const parks: THREE.BufferGeometry[] = [];
    for (const b of city.blocks) {
      const w = b.rect.maxX - b.rect.minX;
      const d = b.rect.maxZ - b.rect.minZ;
      const g = new THREE.BoxGeometry(w, 0.25, d);
      g.translate(b.rect.minX + w / 2, 0.12, b.rect.minZ + d / 2);
      (b.district === "ravine" ? parks : plates).push(g);
      if (b.alley) {
        const a = b.alley;
        const ag = new THREE.BoxGeometry(a.maxX - a.minX, 0.27, a.maxZ - a.minZ);
        ag.translate((a.minX + a.maxX) / 2, 0.13, (a.minZ + a.maxZ) / 2);
        parks.push(tintGeometry(ag, new THREE.Color(0x2b2e36)));
      }
    }
    this.scene.add(new THREE.Mesh(mergeGeometries(plates), new THREE.MeshStandardMaterial({ color: 0x9aa3b4, roughness: 0.95 })));
    const parkGeos = parks.map((g) => (g.getAttribute("color") ? g : tintGeometry(g, new THREE.Color(0xbfc8c4))));
    this.scene.add(new THREE.Mesh(mergeGeometries(parkGeos), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 })));

    // Lane markings.
    const dashes: THREE.BufferGeometry[] = [];
    for (let i = 0; i <= city.n; i++) {
      const c = roadCenter(city, i);
      for (let t = 4; t < S; t += 8) {
        const a = new THREE.BoxGeometry(0.25, 0.05, 3.5);
        a.translate(c, 0.03, t);
        const b = new THREE.BoxGeometry(3.5, 0.05, 0.25);
        b.translate(t, 0.03, c);
        dashes.push(a, b);
      }
    }
    this.scene.add(new THREE.Mesh(mergeGeometries(dashes), new THREE.MeshBasicMaterial({ color: 0x8a7a48 })));

    // Buildings, merged into one mesh with window textures.
    const { map, glow } = windowTextures(city.seed + 7);
    const walls: THREE.BufferGeometry[] = [];
    const roofs: THREE.BufferGeometry[] = [];
    const rocks: THREE.BufferGeometry[] = [];
    const tint = new THREE.Color();
    for (const b of city.buildings) {
      const w = b.rect.maxX - b.rect.minX;
      const d = b.rect.maxZ - b.rect.minZ;
      const cx = b.rect.minX + w / 2;
      const cz = b.rect.minZ + d / 2;
      if (b.district === "ravine") {
        const g = new THREE.DodecahedronGeometry(Math.max(w, d) / 2, 0);
        g.scale(1, b.height / (Math.max(w, d) / 2), 1);
        g.translate(cx, b.height / 2, cz);
        rocks.push(g);
        continue;
      }
      const g = buildingBox(w, b.height, d);
      g.translate(cx, b.height / 2, cz);
      tint.setHex(DISTRICT_TINT[b.district]).offsetHSL(0, 0, (((b.rect.minX * 13 + b.rect.minZ * 7) % 20) - 10) / 200);
      walls.push(tintGeometry(g, tint.clone()));
      const r = new THREE.BoxGeometry(w + 0.2, 0.4, d + 0.2);
      r.translate(cx, b.height + 0.2, cz);
      roofs.push(r);
    }
    const wallMat = new THREE.MeshStandardMaterial({
      map,
      emissiveMap: glow,
      emissive: 0xffffff,
      emissiveIntensity: 1.25,
      vertexColors: true,
      roughness: 0.85,
    });
    this.scene.add(new THREE.Mesh(mergeGeometries(walls), wallMat));
    this.scene.add(new THREE.Mesh(mergeGeometries(roofs), new THREE.MeshStandardMaterial({ color: 0x8e97a8, roughness: 1 })));
    if (rocks.length) {
      this.scene.add(new THREE.Mesh(mergeGeometries(rocks), new THREE.MeshStandardMaterial({ color: 0x5d6168, flatShading: true })));
    }

    // Pine trees in the ravine.
    const ravineBlocks = city.blocks.filter((b) => b.district === "ravine");
    const treeCount = ravineBlocks.length * 10;
    const trunk = new THREE.InstancedMesh(new THREE.ConeGeometry(2.2, 7, 7), new THREE.MeshStandardMaterial({ color: 0x1e3a2c, flatShading: true }), treeCount);
    const cap = new THREE.InstancedMesh(new THREE.ConeGeometry(1.2, 2.4, 7), new THREE.MeshStandardMaterial({ color: 0xf2f5fa, flatShading: true }), treeCount);
    const m = new THREE.Matrix4();
    let k = 0;
    let s = city.seed;
    const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647);
    for (const b of ravineBlocks) {
      for (let t = 0; t < 10; t++) {
        const x = b.rect.minX + 3 + rnd() * (b.rect.maxX - b.rect.minX - 6);
        const z = b.rect.minZ + 3 + rnd() * (b.rect.maxZ - b.rect.minZ - 6);
        const sc = 0.7 + rnd() * 0.7;
        m.makeScale(sc, sc, sc).setPosition(x, 3.5 * sc, z);
        trunk.setMatrixAt(k, m);
        m.makeScale(sc, sc, sc).setPosition(x, 6.6 * sc, z);
        cap.setMatrixAt(k, m);
        k++;
      }
    }
    this.scene.add(trunk, cap);

    // Street lights at every intersection: a pole, a lamp and a pool of light.
    const nodes = (city.n + 1) * (city.n + 1);
    const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.12, 0.15, 7, 6), new THREE.MeshStandardMaterial({ color: 0x2a2d33 }), nodes);
    const lamps = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.45, 8, 6),
      new THREE.MeshStandardMaterial({ color: 0xffe0a0, emissive: 0xffc070, emissiveIntensity: 3 }),
      nodes,
    );
    const pool = new THREE.InstancedMesh(
      new THREE.CircleGeometry(11, 24),
      new THREE.MeshBasicMaterial({
        map: radialTexture("rgba(255,190,110,0.55)", "rgba(255,190,110,0)"),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      nodes,
    );
    let q = 0;
    const rot = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    for (let i = 0; i <= city.n; i++) {
      for (let j = 0; j <= city.n; j++) {
        const x = roadCenter(city, i) + city.roadWidth / 2 + 0.6;
        const z = roadCenter(city, j) + city.roadWidth / 2 + 0.6;
        m.makeTranslation(x, 3.5, z);
        poles.setMatrixAt(q, m);
        m.makeTranslation(x, 7.1, z);
        lamps.setMatrixAt(q, m);
        m.copy(rot).setPosition(x - 3, 0.28, z - 3);
        pool.setMatrixAt(q, m);
        q++;
      }
    }
    this.scene.add(poles, lamps, pool);
  }

  resize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render(game: Game, dt: number) {
    this.time += dt;
    const p = game.player;

    const active = game.swapped ? this.playerAlt : this.player;
    const other = game.swapped ? this.player : this.playerAlt;
    active.group.visible = true;
    other.group.visible = false;
    active.group.position.set(p.pos.x, 0, p.pos.z);
    active.group.rotation.y = -p.heading;
    const fx = Math.cos(p.heading);
    const fz = Math.sin(p.heading);
    this.headlight.position.set(p.pos.x + fx * 2, 1.6, p.pos.z + fz * 2);
    this.headlight.target.position.set(p.pos.x + fx * 25, 0, p.pos.z + fz * 25);

    // Police cars.
    const seen = new Set<number>();
    for (const u of game.units) {
      seen.add(u.id);
      let mesh = this.police.get(u.id);
      if (!mesh) {
        mesh = makeCar(0xf2f2f2, true);
        this.police.set(u.id, mesh);
        this.scene.add(mesh.group);
      }
      mesh.group.position.set(u.car.pos.x, 0, u.car.pos.z);
      mesh.group.rotation.y = -u.car.heading;
      const flash = Math.sin(this.time * 14 + u.id) > 0;
      mesh.lightA!.emissiveIntensity = flash ? 4 : 0.3;
      mesh.lightB!.emissiveIntensity = flash ? 0.3 : 4;
    }
    for (const [id, mesh] of this.police) {
      if (!seen.has(id)) {
        this.scene.remove(mesh.group);
        this.police.delete(id);
      }
    }

    // Roadblocks.
    const liveBlocks = new Set<string>();
    for (const r of game.roadblocks) {
      const key = `${r.node.i},${r.node.j}`;
      liveBlocks.add(key);
      if (!this.roadblocks.has(key)) {
        const g = new THREE.Group();
        const w = r.rect.maxX - r.rect.minX;
        const stripes = [new THREE.MeshStandardMaterial({ color: 0xff6a00, emissive: 0x401800 }), new THREE.MeshStandardMaterial({ color: 0xf5f5f5 })];
        for (let s = 0; s < 6; s++) {
          const bar = new THREE.Mesh(new THREE.BoxGeometry(w / 6, 1.1, 0.6), stripes[s % 2]);
          bar.position.set(r.rect.minX + (s + 0.5) * (w / 6), 0.8, (r.rect.minZ + r.rect.maxZ) / 2);
          g.add(bar);
          const bar2 = bar.clone();
          bar2.rotation.y = Math.PI / 2;
          bar2.position.set((r.rect.minX + r.rect.maxX) / 2, 0.8, r.rect.minZ + (s + 0.5) * (w / 6));
          g.add(bar2);
        }
        this.roadblocks.set(key, g);
        this.scene.add(g);
      }
    }
    for (const [key, g] of this.roadblocks) {
      if (!liveBlocks.has(key)) {
        this.scene.remove(g);
        this.roadblocks.delete(key);
      }
    }

    // Markers.
    const showJob = !!game.job && (game.phase === "drive" || game.phase === "robbing");
    this.jobMarker.visible = showJob;
    if (game.job) this.jobMarker.position.set(game.job.pos.x, 0, game.job.pos.z);
    this.jobMarker.rotation.y += dt;
    for (const m of this.safeMarkers) {
      m.visible = game.phase === "escape";
      const open = game.heat === 0;
      (m.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = open ? 0.9 : 0.25;
      (m.children[1] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = open ? 0.2 : 0.04;
    }

    // Helicopter.
    this.heliBeam.visible = this.heliBody.visible = !!game.heli;
    if (game.heli) {
      this.heliBeam.position.set(game.heli.pos.x, 0.3, game.heli.pos.z);
      this.heliBody.position.set(game.heli.pos.x - 10, 38, game.heli.pos.z - 14);
      this.heliBody.getObjectByName("rotor")!.rotation.y += dt * 30;
    }

    // Camera: above and a little south of the car, looking ahead of it.
    const speed = Math.hypot(p.vel.x, p.vel.z);
    const target = new THREE.Vector3(p.pos.x + p.vel.x * 0.5, 0, p.pos.z + p.vel.z * 0.5);
    const height = 72 + speed * 1.2;
    const desired = new THREE.Vector3(target.x, height, target.z + height * 0.3);
    const k = 1 - Math.exp(-dt * 4);
    if (this.camPos.lengthSq() === 0) {
      this.camPos.copy(desired);
      this.camTarget.copy(target);
    }
    this.camPos.lerp(desired, k);
    this.camTarget.lerp(target, k);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);

    // Snow falls around the camera target.
    const sp = this.snow.geometry.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < sp.count; i++) {
      let y = sp.getY(i) - dt * 7;
      const x = sp.getX(i) + Math.sin(this.time * 0.7 + i) * dt * 0.8;
      if (y < 0) y += 90;
      sp.setXY(i, x, y);
    }
    sp.needsUpdate = true;
    this.snow.position.set(this.camTarget.x, 0, this.camTarget.z);

    this.renderer.render(this.scene, this.camera);
  }
}
