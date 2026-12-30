#!/usr/bin/env node
// Recovers the camera, funnel profile and motion of the wormhole animation from
// the reference video. These measurements are where the constants in
// wormhole.html come from.
//
//   node extract-geometry.js path/to/team-tile-wormhole_vo679w.mp4
//
// Needs ffmpeg on PATH. Specific to that 700x700, 30 fps clip.
//
// World units: sheet half-side = 1, x right, y away from the viewer, z up.

const { execFileSync } = require('child_process');

const video = process.argv[2];
if (!video) { console.error('usage: extract-geometry.js VIDEO'); process.exit(1); }

const SIZE = 700, PIXELS = SIZE * SIZE, DEG = Math.PI / 180;

// Blurring widens the 1px lines, so a slightly misplaced guess still scores.
const frames = execFileSync('ffmpeg', ['-v', 'error', '-i', video,
  '-vf', 'gblur=sigma=2.5,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 2 ** 30 });
const frameCount = frames.length / PIXELS;

function sample(frame, x, y) {
  const X = Math.floor(x), Y = Math.floor(y), u = x - X, v = y - Y;
  if (X < 0 || Y < 0 || X >= SIZE - 1 || Y >= SIZE - 1) return 0;
  const o = frame * PIXELS + Y * SIZE + X;
  return (frames[o] * (1 - u) + frames[o + 1] * u) * (1 - v) +
         (frames[o + SIZE] * (1 - u) + frames[o + SIZE + 1] * u) * v;
}

// Nelder-Mead minimiser. Returns [error, parameters].
function minimise(f, start, step, iterations) {
  const n = start.length;
  const at = x => [f(x), x];
  let s = [at(start), ...start.map((_, i) => at(start.map((v, j) => i === j ? v + step[i] : v)))];
  for (let k = 0; k < iterations; k++) {
    s.sort((a, b) => a[0] - b[0]);
    const worst = s[n];
    const mid = start.map((_, j) => s.slice(0, n).reduce((a, q) => a + q[1][j], 0) / n);
    const along = t => at(mid.map((v, j) => v + t * (worst[1][j] - v)));
    const reflected = along(-1);
    if (reflected[0] < s[0][0]) {
      const expanded = along(-2);
      s[n] = expanded[0] < reflected[0] ? expanded : reflected;
    } else if (reflected[0] < s[n - 1][0]) {
      s[n] = reflected;
    } else {
      const contracted = along(reflected[0] < worst[0] ? -0.5 : 0.5);
      if (contracted[0] < worst[0]) s[n] = contracted;
      else s = s.map((p, i) => i ? at(p[1].map((v, j) => (v + s[0][1][j]) / 2)) : p);
    }
  }
  return s.sort((a, b) => a[0] - b[0])[0];
}

// ---------- 1. camera, from the eight sheet corners in frame 0 ----------

function project([pitch, dist, focal, centerY], x, y, z) {
  const d = dist + y * Math.cos(pitch) - z * Math.sin(pitch);
  return [SIZE / 2 + focal * x / d,
          centerY - focal * (y * Math.sin(pitch) + z * Math.cos(pitch)) / d];
}

// [x, y, sheet, pixel x, pixel y]; pixel positions read off the frame by eye.
const CORNERS = [
  [-1, 1, 1, 148, 90], [1, 1, 1, 551, 90], [1, -1, 1, 618, 283], [-1, -1, 1, 81, 283],
  [-1, 1, -1, 170, 358], [1, 1, -1, 529, 358], [1, -1, -1, 581, 602], [-1, -1, -1, 118, 602],
];
const [cameraError, fit] = minimise(p => CORNERS.reduce((sum, [x, y, sheet, u, v]) => {
  const q = project(p, x, y, sheet * p[4]);
  return sum + (q[0] - u) ** 2 + (q[1] - v) ** 2;
}, 0), [0.55, 5, 1200, 350, 0.6], [0.1, 1, 200, 5, 0.1], 20000);
const camera = fit.slice(0, 4), HEIGHT = fit[4];

console.log('# camera');
console.log(`pitch ${(camera[0] / DEG).toFixed(3)} deg, distance ${camera[1].toFixed(4)}, ` +
  `focal ${camera[2].toFixed(1)} px, centre y ${camera[3].toFixed(2)} px, sheet height ${HEIGHT.toFixed(4)}`);
console.log(`rms corner error ${Math.sqrt(cameraError / CORNERS.length).toFixed(2)} px`);

// ---------- 2. rings, as peaks in line brightness over radius ----------

// The turn is 1.125 deg per frame (section 4 measures it independently).
const RING_FRAMES = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22];

function ringScore(r, z) {
  let sum = 0, n = 0;
  for (const k of RING_FRAMES) {
    const th = 1.125 * k * DEG, c = Math.cos(th), s = Math.sin(th);
    for (let i = 0; i < 90; i++) {
      const a = (i + 0.5) / 90 * Math.PI, x = r * Math.cos(a), y = r * Math.sin(a);
      if (Math.max(Math.abs(x * c + y * s), Math.abs(y * c - x * s)) > 1) continue; // off the sheet
      // Only the far half of the upper funnel and near half of the lower one are visible.
      sum += sample(k, ...project(camera, x, y, z * c * c));
      sum += sample(k, ...project(camera, x, -y, -z * c * c));
      n += 2;
    }
  }
  return n > 40 ? sum / n : 0;
}

const scan = [];
for (let r = 0.1; r < 1.36; r += 0.004) {
  let best = { r, z: 0, score: 0 };
  for (let z = 0.2; z < 0.83; z += 0.004) {
    const score = ringScore(r, z);
    if (score > best.score) best = { r, z, score };
  }
  scan.push(best);
}
console.log('\n# rings: radius, height / sheet height, brightness');
console.log('# (low-brightness entries beyond r = 1 are noise from the corners)');
scan.forEach((p, i) => {
  const near = scan.slice(Math.max(0, i - 2), i + 3);
  if (near.length === 5 && near.every(q => p.score >= q.score))
    console.log(p.r.toFixed(3), (p.z / HEIGHT).toFixed(3), p.score.toFixed(1));
});

// ---------- 3. throat, from its silhouette in frame 0 ----------

// The rings there are too dense to separate, so measure the width per row instead.
console.log('\n# throat: approximate height / sheet height, radius');
for (let y = 286; y < 405; y += 6) {
  const row = x => frames[y * SIZE + x];
  let peak = 0;
  for (let x = 290; x <= 410; x++) peak = Math.max(peak, row(x));
  let left = 350, right = 350;
  while (left > 290 && row(left) > peak / 2) left--;
  while (right < 410 && row(right) > peak / 2) right++;
  const scale = camera[1] / camera[2];
  console.log(((camera[3] - y) * scale / Math.cos(camera[0]) / HEIGHT).toFixed(3),
              ((right - left) / 2 * scale).toFixed(4));
}

// ---------- 4. motion, by tracking the sheet outlines through every frame ----------

function outlineScore(frame, angle, height) {
  let sum = 0;
  for (const z of [height, -height])
    for (let side = 0; side < 4; side++) {
      const c = Math.cos(angle + side * Math.PI / 2), s = Math.sin(angle + side * Math.PI / 2);
      for (let i = 0; i < 60; i++) {
        const u = i / 30 - 1;
        sum += sample(frame, ...project(camera, c - u * s, s + u * c, z));
      }
    }
  return sum;
}

console.log('\n# motion: frame, angle (deg), height / sheet height, cos^2(angle)');
let angle = 0, height = HEIGHT;
const motion = [];
for (let k = 0; k < frameCount; k++) {
  let best = [-1];
  for (let da = -4; da <= 4; da += 0.1)
    for (let dh = -0.05; dh <= 0.05; dh += 0.0025) {
      const a = angle + da * DEG, h = Math.abs(height + dh), score = outlineScore(k, a, h);
      if (score > best[0]) best = [score, a, h];
    }
  [, angle, height] = best;
  motion.push([angle, height]);
  if (k % 6 === 0 || k === frameCount - 1)
    console.log(k, (angle / DEG).toFixed(1), (height / HEIGHT).toFixed(3), (Math.cos(angle) ** 2).toFixed(3));
}

// ---------- 5. twist, from the direction of the radial lines on each sheet ----------

// There are 32 of them, so an angle is only known modulo 11.25 deg. The upper
// grid stays put; the lower one follows twistAt() in wormhole.html. Near the
// middle of the clip the lower sheet is mostly hidden, so expect outliers there.
const SPACING = 360 / 32;
const PROFILE = [[0.385, 0.846], [0.48, 0.913], [0.588, 0.959], [0.708, 0.984], [0.845, 0.994], [1.02, 1], [1.5, 1]];
function heightAt(r) {
  const i = PROFILE.findIndex(p => p[0] >= r), [r0, z0] = PROFILE[i - 1], [r1, z1] = PROFILE[i];
  return z0 + (z1 - z0) * (r - r0) / (r1 - r0);
}

function gridOffset(frame, sheet) {
  const [turn, h] = motion[frame];
  let best = [-1];
  for (let offset = 0; offset < SPACING; offset += 0.25) {
    let sum = 0, n = 0;
    for (let m = 0; m < 32; m++) {
      const onSheet = (offset + m * SPACING) * DEG, a = onSheet + turn;
      if (Math.sin(a) * sheet < 0.17) continue; // far half above, near half below
      const edge = 0.97 / Math.max(Math.abs(Math.cos(onSheet)), Math.abs(Math.sin(onSheet)));
      for (let r = 0.4; r < edge; r += 0.01, n++)
        sum += sample(frame, ...project(camera, r * Math.cos(a), r * Math.sin(a), sheet * heightAt(r) * h));
    }
    if (sum / n > best[0]) best = [sum / n, offset];
  }
  return best[1];
}

console.log('\n# twist: frame, turn (deg), upper and lower grid offset (deg, modulo 11.25)');
for (let k = 0; k < frameCount; k += 4)
  console.log(k, (motion[k][0] / DEG).toFixed(1), gridOffset(k, 1).toFixed(2), gridOffset(k, -1).toFixed(2));
