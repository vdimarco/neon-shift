import { gridToWorldVec } from "../core/warp";
import { City, roadPath } from "../city/city";
import { Vec2, clamp, dist, wrapAngle } from "../core/math";
import { CarInput, CarState, forwardSpeed } from "./car";

/**
 * A simple AI driver. It follows road-grid waypoints to a goal and drives
 * straight at the goal once it is close. Police and test bots both use it.
 */
export class Driver {
  goal: Vec2 | null = null;
  path: Vec2[] = [];
  private replanIn = 0;
  private stuckFor = 0;
  private reverseFor = 0;
  /** Speed limit for this driver, in m/s. */
  cruise = 30;

  setGoal(goal: Vec2 | null) {
    this.goal = goal ? { ...goal } : null;
    this.replanIn = 0;
  }

  /** Track a moving goal without replanning every frame. */
  setGoalIfFar(goal: Vec2, threshold: number) {
    if (!this.goal || dist(this.goal, goal) > threshold * 6) {
      this.setGoal(goal);
      return;
    }
    this.goal = { ...goal };
    if (this.path.length) this.path[this.path.length - 1] = { ...goal };
  }

  update(car: CarState, city: City, dt: number, directRange = 40, closed?: ReadonlySet<string>): CarInput {
    if (!this.goal) return { throttle: -0.3, steer: 0, handbrake: false };
    this.replanIn -= dt;
    const toGoal = dist(car.pos, this.goal);
    if (toGoal < directRange) {
      this.path = [this.goal];
    } else if (this.replanIn <= 0 || this.path.length === 0) {
      this.path = roadPath(city, car.pos, this.goal, closed);
      this.replanIn = 1;
    }
    // Drop waypoints that are reached or already behind the car.
    while (
      this.path.length > 1 &&
      (dist(car.pos, this.path[0]) < 8 || dist(car.pos, this.path[1]) <= dist(this.path[0], this.path[1]) + 1)
    ) {
      this.path.shift();
    }
    const target = this.path[0] ?? this.goal;

    const speed = forwardSpeed(car);
    // Stuck on a wall: back up and turn for a moment.
    if (Math.abs(speed) < 1.5 && toGoal > 6) this.stuckFor += dt;
    else this.stuckFor = 0;
    if (this.stuckFor > 1.2) {
      this.reverseFor = 1.0;
      this.stuckFor = 0;
    }
    // The target is on the grid; steer by its direction in the bent world.
    const d = gridToWorldVec(car.pos, { x: target.x - car.pos.x, z: target.z - car.pos.z });
    const want = wrapAngle(Math.atan2(d.z, d.x) - car.heading);
    if (this.reverseFor > 0) {
      this.reverseFor -= dt;
      return { throttle: -1, steer: -Math.sign(want), handbrake: false };
    }

    const steer = clamp(want * 2.2, -1, 1);
    const sharp = Math.abs(want);
    const nextTurnDist = dist(car.pos, target);
    let throttle = 1;
    if (speed > this.cruise) throttle = 0;
    if (sharp > 1.0) throttle = speed > 10 ? -0.6 : 0.5;
    else if (sharp > 0.5 && speed > 18) throttle = 0;
    if (this.path.length > 1 && nextTurnDist < 22 && speed > 20) throttle = -0.4;
    if (toGoal < 6) throttle = speed > 2 ? -1 : 0;
    const handbrake = sharp > 1.4 && speed > 14;
    return { throttle, steer, handbrake };
  }
}
