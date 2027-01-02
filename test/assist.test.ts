import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateCity, roadCenter } from "../src/city/city";
import { setWarp, toWorld, worldHeading } from "../src/core/warp";
import { PLAYER_CAR, newCar, stepCar } from "../src/sim/car";
import { assistSteer } from "../src/sim/game";

describe("touch steering help", () => {
  beforeAll(() => setWarp(12));
  afterAll(() => setWarp(0));

  const drive = (assist: boolean) => {
    const city = generateCity(2027, { style: { works: 0, ice: 0, ramps: 0, sky: 0, towers: 0, port: 0, parks: 0 } });
    const step = city.blockSize + city.roadWidth;
    const x = roadCenter(city, 4) + 2;
    const pos = { x, z: roadCenter(city, 1) + step * 0.3 };
    const car = newCar(pos, worldHeading(pos, { x: 0, z: 1 }) + 0.15);
    car.vel = { x: 0, z: 0 };
    let worst = 0;
    for (let i = 0; i < 180; i++) {
      const steer = assist ? assistSteer(city, car, 0) : 0;
      stepCar(car, { throttle: 0.6, steer, handbrake: false }, PLAYER_CAR, 1 / 60, city, []);
      worst = Math.max(worst, Math.abs(car.pos.x - roadCenter(city, 4)));
    }
    return { car, worst, centre: roadCenter(city, 4), half: city.roadWidth / 2 };
  };

  it("keeps a car on the street through the bend with the stick in the middle", () => {
    const helped = drive(true);
    expect(helped.worst).toBeLessThan(helped.half - 1);
    expect(Math.abs(helped.car.pos.x - helped.centre)).toBeLessThan(2.5);
  });

  it("drifts further off the middle without it", () => {
    const plain = drive(false);
    const helped = drive(true);
    expect(Math.abs(plain.car.pos.x - plain.centre)).toBeGreaterThan(Math.abs(helped.car.pos.x - helped.centre));
  });

  it("leaves a firm turn alone", () => {
    const city = generateCity(2027);
    const pos = { x: roadCenter(city, 4), z: roadCenter(city, 1) + 20 };
    const car = newCar(pos, worldHeading(pos, { x: 0, z: 1 }));
    car.vel = { x: 0, z: 0 };
    void toWorld;
    for (let i = 0; i < 30; i++) stepCar(car, { throttle: 1, steer: 0, handbrake: false }, PLAYER_CAR, 1 / 60, city, []);
    expect(assistSteer(city, car, 0.8)).toBe(0.8);
  });
});
