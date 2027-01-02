import { describe, expect, it } from "vitest";
import { generateCity } from "../src/city/city";
import { blockFurniture } from "../src/city/furniture";
import { PLAYER_CAR, newCar } from "../src/sim/car";
import { Street, carImpulse } from "../src/sim/street";

function lampAhead() {
  const city = generateCity(7);
  const street = new Street(city);
  street.sync();
  const b = city.blocks[10];
  const lamp = blockFurniture(city, b).find((f) => f.kind === "lamp")!;
  return { street, lamp };
}

function drive(street: Street, car: ReturnType<typeof newCar>, seconds: number) {
  let worst = 0;
  for (let k = 0; k < seconds * 60; k++) {
    car.pos = { x: car.pos.x + car.vel.x / 60, z: car.pos.z + car.vel.z / 60 };
    worst = Math.max(worst, street.collide(car, PLAYER_CAR.radius, PLAYER_CAR.half));
  }
  return worst;
}

describe("street furniture", () => {
  it("stops a slow car dead at a lamp post", () => {
    const { street, lamp } = lampAhead();
    const car = newCar({ x: lamp.x - 6, z: lamp.z }, 0);
    car.vel = { x: 7, z: 0 };
    drive(street, car, 1.5);
    expect(street.down.has(lamp.id)).toBe(false);
    expect(car.pos.x).toBeLessThan(lamp.x);
    expect(Math.abs(car.vel.x)).toBeLessThan(2);
  });

  it("snaps a lamp post in a fast hit, and the car goes on slower", () => {
    const { street, lamp } = lampAhead();
    const car = newCar({ x: lamp.x - 6, z: lamp.z }, 0);
    car.vel = { x: 22, z: 0 };
    drive(street, car, 0.5);
    expect(street.down.has(lamp.id)).toBe(true);
    expect(street.hits.some((h) => h.id === lamp.id && h.how === "fall")).toBe(true);
    expect(car.vel.x).toBeLessThan(22);
    expect(car.vel.x).toBeGreaterThan(12);
  });

  it("spins a car that hits a pole off centre", () => {
    const { street, lamp } = lampAhead();
    const car = newCar({ x: lamp.x - 6, z: lamp.z + 0.8 }, 0);
    car.vel = { x: 8, z: 0 };
    drive(street, car, 1);
    expect(Math.abs(car.spin ?? 0)).toBeGreaterThan(0.2);
  });
});

describe("car against car", () => {
  it("shoves and spins a car struck in the side", () => {
    const a = newCar({ x: 0, z: 0 }, 0);
    const b = newCar({ x: 2.2, z: 1.2 }, Math.PI / 2);
    a.vel = { x: 15, z: 0 };
    // A's nose meets B's side, behind B's centre.
    const rel = carImpulse(a, b, 2.3, 0.2, 1, 0);
    expect(rel).toBeGreaterThan(10);
    expect(b.vel.x).toBeGreaterThan(5);
    expect(a.vel.x).toBeLessThan(10);
    expect(Math.abs(b.spin ?? 0)).toBeGreaterThan(0.3);
  });
});
