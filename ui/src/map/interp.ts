// [cheesecake] pose interpolation by at most one update period, never extrapolates
import type { Pose } from '../api';

const MAX_PERIOD = 500;

export class PoseTrack {
  private from: Pose;
  private to: Pose;
  private start: number;
  private period = 0;
  constructor(pose: Pose, now: number) { this.from = this.to = pose; this.start = now; }
  push(pose: Pose, now: number): void {
    this.from = this.at(now);
    this.to = pose;
    this.period = Math.min(now - this.start, MAX_PERIOD);
    this.start = now;
  }
  moving(now: number): boolean {
    const a = this.from, b = this.to;
    return now - this.start < this.period && (a.x !== b.x || a.y !== b.y || a.yaw !== b.yaw);
  }
  at(now: number): Pose {
    const k = this.period > 0 ? Math.min(1, Math.max(0, (now - this.start) / this.period)) : 1;
    const a = this.from, b = this.to, turn = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
    return k === 1 ? b : { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, yaw: a.yaw + turn * k };
  }
}
