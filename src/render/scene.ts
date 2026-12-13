import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { City } from "../city/city";
import { Game } from "../sim/game";
import { CarLook, CarMesh, flashCar, makeCar } from "./cars";
import { Life } from "./life";
import { radial } from "./textures";
import { WorldInfo, buildWorld, cutaway } from "./world";

const TRAFFIC_LOOK: Record<string, CarLook> = { sedan: "sedan", taxi: "taxi", van: "van", plow: "plow" };

export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private world: WorldInfo;
  private life: Life;
  private player: CarMesh;
  private playerAlt: CarMesh;
  private headlight: THREE.SpotLight;
  private police = new Map<number, CarMesh>();
  private traffic = new Map<number, CarMesh>();
  private roadblocks = new Map<string, THREE.Group>();
  private jobMarker: THREE.Group;
  private safeMarkers: THREE.Group[] = [];
  private heliBeam: THREE.Mesh;
  private heliBody: THREE.Group;
  private heliCone: THREE.Mesh;
  private camTarget = new THREE.Vector3();
  private camPos = new THREE.Vector3();
  private lastFwd = 0;
  private time = 0;

  constructor(canvas: HTMLCanvasElement, city: City) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene.background = new THREE.Color(0x0b1222);
    this.scene.fog = new THREE.FogExp2(0x101a2e, 0.0048);
    this.camera = new THREE.PerspectiveCamera(46, 1, 1, 1500);

    // Cold moonlight from above, a warm bounce from the street lights below.
    this.scene.add(new THREE.HemisphereLight(0x7088c0, 0x2a2018, 0.6));
    const moon = new THREE.DirectionalLight(0xbfd0ff, 0.55);
    moon.position.set(-200, 400, -150);
    this.scene.add(moon);

    this.world = buildWorld(city);
    this.scene.add(this.world.group);
    this.life = new Life(this.world, city.seed + 5);
    this.scene.add(this.life.group);

    this.player = makeCar("player");
    this.playerAlt = makeCar("alt");
    this.playerAlt.group.visible = false;
    this.scene.add(this.player.group, this.playerAlt.group);
    this.headlight = new THREE.SpotLight(0xfff1d0, 260, 60, 0.6, 0.6, 1.5);
    this.scene.add(this.headlight, this.headlight.target);

    this.jobMarker = this.makeBeacon(0xffb020);
    this.scene.add(this.jobMarker);
    for (const s of city.safehouses) {
      const m = this.makeBeacon(0x3ee07a);
      m.position.set(s.x, 0, s.z);
      this.safeMarkers.push(m);
      this.scene.add(m);
    }

    this.heliBeam = new THREE.Mesh(
      new THREE.CircleGeometry(36, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: radial("rgba(235,245,255,0.95)", "rgba(235,245,255,0)"), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.heliBeam.visible = false;
    this.scene.add(this.heliBeam);
    this.heliBody = new THREE.Group();
    const hullMat = new THREE.MeshStandardMaterial({ color: 0x20242c, metalness: 0.6, roughness: 0.4 });
    const hull = new THREE.Mesh(new THREE.CapsuleGeometry(1.2, 4, 4, 10).rotateZ(Math.PI / 2), hullMat);
    const tailBoom = new THREE.Mesh(new THREE.BoxGeometry(5, 0.4, 0.4), hullMat);
    tailBoom.position.set(-4.5, 0.4, 0);
    const rotor = new THREE.Mesh(new THREE.BoxGeometry(13, 0.08, 0.5), new THREE.MeshStandardMaterial({ color: 0x0a0a0a }));
    rotor.position.y = 1.5;
    rotor.name = "rotor";
    this.heliBody.add(hull, tailBoom, rotor);
    this.heliBody.visible = false;
    // The searchlight cone: tip at the helicopter, open end on the ground.
    this.heliCone = new THREE.Mesh(
      new THREE.ConeGeometry(14, 1, 24, 1, true).translate(0, -0.5, 0),
      new THREE.MeshBasicMaterial({ color: 0xdfe9ff, transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.heliCone.visible = false;
    this.scene.add(this.heliBody, this.heliCone);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.6, 0.5, 0.88);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  private makeBeacon(color: number): THREE.Group {
    const g = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(5.5, 7, 48),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, toneMapped: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.35;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(1.4, 3, 80, 20, 1, true),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
    beam.position.y = 40;
    g.add(ring, beam);
    return g;
  }

  resize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w / 2, h / 2);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const px = (h * this.renderer.getPixelRatio()) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    this.life.setScale(px);
  }

  private syncCar(map: Map<number, CarMesh>, id: number, look: CarLook, color: number | undefined, pos: { x: number; z: number }, heading: number, braking: boolean, phase: number) {
    let mesh = map.get(id);
    if (!mesh) {
      mesh = makeCar(look, color);
      map.set(id, mesh);
      this.scene.add(mesh.group);
    }
    mesh.group.position.set(pos.x, 0, pos.z);
    mesh.group.rotation.y = -heading;
    flashCar(mesh, this.time, phase, braking);
  }

  private prune(map: Map<number, CarMesh>, live: Set<number>) {
    for (const [id, mesh] of map) {
      if (!live.has(id)) {
        this.scene.remove(mesh.group);
        map.delete(id);
      }
    }
  }

  private syncRoadblocks(game: Game) {
    const live = new Set<string>();
    for (const r of game.roadblocks) {
      const key = `${r.node.i},${r.node.j}`;
      live.add(key);
      let g = this.roadblocks.get(key);
      if (!g) {
        g = new THREE.Group();
        const w = r.rect.maxX - r.rect.minX;
        const cx = (r.rect.minX + r.rect.maxX) / 2;
        const cz = (r.rect.minZ + r.rect.maxZ) / 2;
        const stripes = [
          new THREE.MeshStandardMaterial({ color: 0xff6a00, emissive: 0x602000 }),
          new THREE.MeshStandardMaterial({ color: 0xf5f5f5, emissive: 0x202020 }),
        ];
        for (let s = 0; s < 6; s++) {
          for (const side of [-1, 1]) {
            const bar = new THREE.Mesh(new THREE.BoxGeometry(w / 6, 0.9, 0.5), stripes[s % 2]);
            bar.position.set(r.rect.minX + (s + 0.5) * (w / 6), 0.9, cz + side * (w / 2));
            const bar2 = bar.clone();
            bar2.rotation.y = Math.PI / 2;
            bar2.position.set(cx + side * (w / 2), 0.9, r.rect.minZ + (s + 0.5) * (w / 6));
            g.add(bar, bar2);
          }
        }
        const cars: CarMesh[] = [];
        for (const [dx, dz, h] of [[-2.5, -1.5, 0.6], [2.5, 1.5, 2.2]]) {
          const car = makeCar("police");
          car.group.position.set(cx + dx, 0, cz + dz);
          car.group.rotation.y = h;
          g.add(car.group);
          cars.push(car);
        }
        g.userData.cars = cars;
        this.roadblocks.set(key, g);
        this.scene.add(g);
      }
      (g.userData.cars as CarMesh[]).forEach((c, k) => flashCar(c, this.time, k * 2, false));
    }
    for (const [key, g] of this.roadblocks) {
      if (!live.has(key)) {
        this.scene.remove(g);
        this.roadblocks.delete(key);
      }
    }
  }

  render(game: Game, dt: number) {
    this.time += dt;
    const p = game.player;
    const speed = Math.hypot(p.vel.x, p.vel.z);

    const active = game.swapped ? this.playerAlt : this.player;
    const other = game.swapped ? this.player : this.playerAlt;
    active.group.visible = true;
    other.group.visible = false;
    active.group.position.set(p.pos.x, 0, p.pos.z);
    active.group.rotation.y = -p.heading;
    const fx = Math.cos(p.heading);
    const fz = Math.sin(p.heading);
    const fwd = p.vel.x * fx + p.vel.z * fz;
    flashCar(active, this.time, 0, fwd < this.lastFwd - 0.05 || Math.abs(fwd) < 0.5);
    this.lastFwd = fwd;
    this.headlight.position.set(p.pos.x + fx * 2, 1.4, p.pos.z + fz * 2);
    this.headlight.target.position.set(p.pos.x + fx * 25, 0, p.pos.z + fz * 25);

    // Police and city traffic.
    const livePolice = new Set<number>();
    for (const u of game.units) {
      livePolice.add(u.id);
      this.syncCar(this.police, u.id, "police", undefined, u.car.pos, u.car.heading, false, u.id * 1.7);
    }
    this.prune(this.police, livePolice);
    const liveTraffic = new Set<number>();
    for (const t of game.traffic.cars) {
      liveTraffic.add(t.id);
      this.syncCar(this.traffic, t.id, TRAFFIC_LOOK[t.kind], t.kind === "sedan" ? t.color : undefined, t.car.pos, t.car.heading, t.braking, t.id);
    }
    this.prune(this.traffic, liveTraffic);
    this.syncRoadblocks(game);

    // Markers.
    this.jobMarker.visible = !!game.job && (game.phase === "drive" || game.phase === "robbing");
    if (game.job) this.jobMarker.position.set(game.job.pos.x, 0, game.job.pos.z);
    const pulse = 1 + Math.sin(this.time * 4) * 0.08;
    this.jobMarker.children[0].scale.set(pulse, pulse, pulse);
    for (const m of this.safeMarkers) {
      m.visible = game.phase === "escape";
      const open = game.heat === 0;
      (m.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = open ? 0.95 : 0.25;
      (m.children[1] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = open ? 0.22 : 0.04;
    }

    // Helicopter and its searchlight.
    const heli = game.heli;
    this.heliBeam.visible = this.heliBody.visible = this.heliCone.visible = !!heli;
    if (heli) {
      const top = new THREE.Vector3(heli.pos.x - 10, 40, heli.pos.z - 14);
      const spot = new THREE.Vector3(heli.pos.x, 0, heli.pos.z);
      this.heliBeam.position.set(spot.x, 0.4, spot.z);
      this.heliBody.position.copy(top);
      this.heliBody.rotation.y = Math.sin(this.time * 0.5) * 0.3;
      this.heliBody.getObjectByName("rotor")!.rotation.y += dt * 30;
      const len = top.distanceTo(spot);
      this.heliCone.position.copy(top);
      this.heliCone.scale.set(1, len, 1);
      this.heliCone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), spot.clone().sub(top).normalize());
    }

    // Camera: tilted three-quarter view from the south, looking ahead of the car.
    const look = 0.45 + Math.min(1, speed / 30) * 0.35;
    const target = new THREE.Vector3(p.pos.x + p.vel.x * look, 0, p.pos.z + p.vel.z * look);
    const height = 46 + speed * 0.55;
    const desired = new THREE.Vector3(target.x, height, target.z + height * 0.62);
    const k = 1 - Math.exp(-dt * 3.5);
    if (this.camPos.lengthSq() === 0) {
      this.camPos.copy(desired);
      this.camTarget.copy(target);
    }
    this.camPos.lerp(desired, k);
    this.camTarget.lerp(target, k);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);
    const fov = 46 + Math.min(8, speed * 0.2);
    if (Math.abs(fov - this.camera.fov) > 0.05) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }

    // Fade the walls that stand between the camera and the car.
    cutaway.uFocus.value.set(p.pos.x, 0, p.pos.z);
    cutaway.uCam.value.copy(this.camPos);

    this.world.update(this.time);
    this.life.update(dt, this.time, { x: p.pos.x, z: p.pos.z, speed }, this.camTarget);

    this.composer.render(dt);
  }
}
