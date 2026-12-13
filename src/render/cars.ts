import * as THREE from "three";
import { beamTexture, radial } from "./textures";

export type CarLook = "player" | "alt" | "police" | "sedan" | "taxi" | "van" | "plow";

export interface CarMesh {
  group: THREE.Group;
  /** Brake lights brighten when the car slows. */
  tail: THREE.MeshBasicMaterial;
  /** Red and blue light bar (police) or amber beacon (plough). */
  flashA?: THREE.MeshBasicMaterial;
  flashB?: THREE.MeshBasicMaterial;
  /** Coloured glow the light bar throws on the road. */
  poolA?: THREE.Mesh;
  poolB?: THREE.Mesh;
}

const shared = {
  glass: new THREE.MeshStandardMaterial({ color: 0x0b1018, roughness: 0.08, metalness: 0.9, emissive: 0x05080d }),
  tyre: new THREE.MeshStandardMaterial({ color: 0x0d0d0f, roughness: 0.9 }),
  trim: new THREE.MeshStandardMaterial({ color: 0x18191c, roughness: 0.5, metalness: 0.6 }),
  head: Object.assign(new THREE.MeshBasicMaterial({ color: 0xfff3d6 }), { toneMapped: false }),
  wheel: new THREE.CylinderGeometry(0.42, 0.42, 0.32, 12).rotateX(Math.PI / 2),
  shadow: radial("rgba(0,0,0,0.7)", "rgba(0,0,0,0)"),
  beam: beamTexture(),
  red: radial("rgba(255,30,50,0.85)", "rgba(255,30,50,0)"),
  blue: radial("rgba(40,90,255,0.85)", "rgba(40,90,255,0)"),
  amber: radial("rgba(255,150,20,0.8)", "rgba(255,150,20,0)"),
  tailGlow: radial("rgba(255,20,20,0.5)", "rgba(255,20,20,0)"),
};

const BODY: Record<CarLook, number> = {
  player: 0xe8752a,
  alt: 0x3f7d5c,
  police: 0xf2f4f7,
  sedan: 0x8a1f2b,
  taxi: 0xf2b705,
  van: 0xd9d9d9,
  plow: 0xe86a10,
};

function decal(tex: THREE.Texture, w: number, l: number, x: number, color = 0xffffff, opacity = 1, along = false): THREE.Mesh {
  // `along`: the texture's bottom edge sits at the car end and its top runs forward (+x).
  const geo = along ? new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2).rotateY(-Math.PI / 2) : new THREE.PlaneGeometry(l, w).rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ map: tex, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  m.position.set(x, 0.06, 0);
  return m;
}

/** A low-poly car, nose along +x, with lights that glow and a soft shadow. */
export function makeCar(look: CarLook, color?: number): CarMesh {
  const g = new THREE.Group();
  const van = look === "van";
  const plow = look === "plow";
  const L = van ? 5.0 : 4.5;
  const W = 2.0;
  const bodyMat = new THREE.MeshStandardMaterial({ color: color ?? BODY[look], roughness: 0.3, metalness: 0.55 });

  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(L + 1.6, W + 1.4).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: shared.shadow, transparent: true, depthWrite: false }),
  );
  shadow.position.y = 0.04;
  g.add(shadow);

  const lower = new THREE.Mesh(new THREE.BoxGeometry(L, 0.65, W), bodyMat);
  lower.position.y = 0.62;
  g.add(lower);
  // Hood and boot slope in a little.
  const hood = new THREE.Mesh(new THREE.BoxGeometry(L * 0.28, 0.18, W * 0.92), bodyMat);
  hood.position.set(L * 0.34, 1.02, 0);
  g.add(hood);

  if (van) {
    const box = new THREE.Mesh(new THREE.BoxGeometry(L * 0.72, 1.4, W * 0.98), bodyMat);
    box.position.set(-L * 0.12, 1.6, 0);
    g.add(box);
    const ws = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.7, W * 0.85), shared.glass);
    ws.position.set(L * 0.25, 1.55, 0);
    g.add(ws);
  } else {
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(L * 0.46, 0.62, W * 0.86), shared.glass);
    cabin.position.set(-L * 0.06, 1.25, 0);
    g.add(cabin);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(L * 0.36, 0.1, W * 0.84), bodyMat);
    roof.position.set(-L * 0.08, 1.6, 0);
    g.add(roof);
  }

  for (const [x, z] of [
    [L * 0.32, W / 2],
    [L * 0.32, -W / 2],
    [-L * 0.3, W / 2],
    [-L * 0.3, -W / 2],
  ]) {
    const wheel = new THREE.Mesh(shared.wheel, shared.tyre);
    wheel.position.set(x, 0.42, z);
    g.add(wheel);
  }
  const bumperF = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.25, W), shared.trim);
  bumperF.position.set(L / 2 + 0.05, 0.42, 0);
  const bumperR = bumperF.clone();
  bumperR.position.x = -L / 2 - 0.05;
  g.add(bumperF, bumperR);

  const tail = new THREE.MeshBasicMaterial({ color: 0xff2020 });
  tail.toneMapped = false;
  for (const s of [-0.68, 0.68]) {
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.2, 0.42), shared.head);
    h.position.set(L / 2 + 0.01, 0.78, s);
    const t = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.2, 0.46), tail);
    t.position.set(-L / 2 - 0.01, 0.8, s);
    g.add(h, t);
  }
  // Headlight beams on the road and a red glow behind.
  g.add(decal(shared.beam, 9, 22, L / 2 + 11, 0xffffff, look === "player" || look === "alt" ? 0.85 : 0.55, true));
  const tg = decal(shared.tailGlow, 3, 3.2, -L / 2 - 1.2, 0xffffff, 0.8);
  g.add(tg);

  const mesh: CarMesh = { group: g, tail };

  if (look === "police") {
    const doors = new THREE.Mesh(new THREE.BoxGeometry(L * 0.5, 0.36, W + 0.02), new THREE.MeshStandardMaterial({ color: 0x14306e, roughness: 0.4, metalness: 0.4 }));
    doors.position.set(-0.1, 0.68, 0);
    g.add(doors);
    mesh.flashA = Object.assign(new THREE.MeshBasicMaterial({ color: 0xff1030 }), { toneMapped: false });
    mesh.flashB = Object.assign(new THREE.MeshBasicMaterial({ color: 0x2050ff }), { toneMapped: false });
    const a = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.18, 0.7), mesh.flashA);
    a.position.set(-0.3, 1.74, -0.42);
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.18, 0.7), mesh.flashB);
    b.position.set(-0.3, 1.74, 0.42);
    g.add(a, b);
    mesh.poolA = decal(shared.red, 14, 14, -1.5);
    mesh.poolA.position.z = -3;
    mesh.poolB = decal(shared.blue, 14, 14, -1.5);
    mesh.poolB.position.z = 3;
    g.add(mesh.poolA, mesh.poolB);
  }
  if (look === "taxi") {
    const signMat = Object.assign(new THREE.MeshBasicMaterial({ color: 0xffe9a0 }), { toneMapped: false });
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.3, 0.9), signMat);
    sign.position.set(-0.3, 1.8, 0);
    g.add(sign);
  }
  if (plow) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.9, W + 1.4), new THREE.MeshStandardMaterial({ color: 0xf0c020, roughness: 0.5, metalness: 0.4 }));
    blade.position.set(L / 2 + 0.6, 0.6, 0);
    blade.rotation.y = 0.35;
    g.add(blade);
    mesh.flashA = Object.assign(new THREE.MeshBasicMaterial({ color: 0xff9a10 }), { toneMapped: false });
    const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.3, 8), mesh.flashA);
    beacon.position.set(-0.4, 1.8, 0);
    g.add(beacon);
    mesh.poolA = decal(shared.amber, 16, 16, 0);
    g.add(mesh.poolA);
  }
  return mesh;
}

/** Animate the flashing lights of a car. */
export function flashCar(c: CarMesh, time: number, phase: number, braking: boolean) {
  c.tail.color.setRGB(braking ? 3 : 1, braking ? 0.1 : 0.05, braking ? 0.1 : 0.05);
  if (c.flashA && c.flashB && c.poolA && c.poolB) {
    const on = Math.sin(time * 15 + phase) > 0;
    c.flashA.color.setRGB(on ? 4 : 0.3, 0.05, 0.1);
    c.flashB.color.setRGB(0.05, 0.15, on ? 0.3 : 4);
    (c.poolA.material as THREE.MeshBasicMaterial).opacity = on ? 0.95 : 0.15;
    (c.poolB.material as THREE.MeshBasicMaterial).opacity = on ? 0.15 : 0.95;
  } else if (c.flashA && c.poolA) {
    const k = 0.5 + 0.5 * Math.sin(time * 8 + phase);
    c.flashA.color.setRGB(1 + k * 3, 0.5 + k, 0.05);
    (c.poolA.material as THREE.MeshBasicMaterial).opacity = 0.2 + k * 0.6;
  }
}
