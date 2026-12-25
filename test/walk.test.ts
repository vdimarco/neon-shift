import { describe, expect, it } from "vitest";
import { Game, newCampaign, stepWalk, WALK_SPEED, SPRINT_SPEED } from "../src/sim/game";
import { generateCity } from "../src/city/city";
import { newCar } from "../src/sim/car";

const city = generateCity(7);
// The start spot is the middle of a road, so nothing blocks a short walk.
const open = () => ({ ...city.spawn });

describe("walking relative to the view", () => {
  it("walks the way the stick points, turned by the view", () => {
    const body = newCar(open(), 0);
    const view = Math.PI / 2; // looking along +z
    for (let i = 0; i < 30; i++) stepWalk(body, view, { x: 0, y: 1 }, false, 1 / 60, city, []);
    expect(body.vel.z).toBeGreaterThan(WALK_SPEED * 0.8);
    expect(Math.abs(body.vel.x)).toBeLessThan(0.5);
    // The body turns to face where it walks.
    expect(Math.abs(Math.atan2(Math.sin(body.heading - view), Math.cos(body.heading - view)))).toBeLessThan(0.05);
  });

  it("goes right with the stick pushed right, and runs when told to", () => {
    const body = newCar(open(), 0);
    for (let i = 0; i < 30; i++) stepWalk(body, 0, { x: 1, y: 0 }, true, 1 / 60, city, []);
    // View along +x: right on screen is +z.
    expect(body.vel.z).toBeGreaterThan(SPRINT_SPEED * 0.8);
  });

  it("stops when the stick is let go", () => {
    const body = newCar(open(), 0);
    for (let i = 0; i < 30; i++) stepWalk(body, 0, { x: 0, y: 1 }, false, 1 / 60, city, []);
    for (let i = 0; i < 30; i++) stepWalk(body, 0, { x: 0, y: 0 }, false, 1 / 60, city, []);
    expect(Math.hypot(body.vel.x, body.vel.z)).toBeLessThan(0.1);
  });
});

describe("the view on foot", () => {
  it("starts where the car pointed and turns with a drag", () => {
    const game = new Game(city, newCampaign());
    game.selectJob(game.jobs[0].id);
    const heading = game.player.heading;
    game.step(1 / 60, { throttle: 0, steer: 0, handbrake: false, swap: false, exit: true });
    expect(game.onFoot).toBe(true);
    expect(game.lookYaw).toBeCloseTo(heading, 5);
    game.step(1 / 60, { throttle: 0, steer: 0, handbrake: false, swap: false, look: 0.5 });
    expect(game.lookYaw).toBeCloseTo(heading + 0.5, 5);
    // Looking does not move the person.
    expect(Math.hypot(game.player.vel.x, game.player.vel.z)).toBeLessThan(0.01);
  });
});
