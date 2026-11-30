// Office pets as sprite-stacked voxel models (stack.js, the same engine as the 3D furniture), so they turn
// smoothly through 32 headings like everything else in the room. Each species has a few poses: stand, two walk
// frames (diagonal legs swap), sit and sleep. Every (species, pose, heading) is baked once and cached.
import { bake, createModel, drawStack } from './stack.js';

const EYE = '#231f20', NOSE_DARK = '#2b2224', PINK = '#e88a98', ORANGE = '#f0952e';

// Fill an ellipsoid; color(x, y, z) picks each voxel's colour (null leaves it empty).
function ellipsoid(m, cx, cy, cz, rx, ry, rz, color) {
  for (let z = Math.floor(cz - rz); z <= Math.ceil(cz + rz); z++) for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 + ((z - cz) / rz) ** 2 > 1.05) continue;
      const c = color(x, y, z);
      if (c) m.set(x, y, z, c);
    }
  }
}
// A box with its four vertical edges rounded off at the top and bottom layer.
function soft(m, x0, y0, z0, x1, y1, z1, color) {
  for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const edgeX = x === x0 || x === x1, edgeY = y === y0 || y === y1, edgeZ = z === z0 || z === z1;
    if (edgeX && edgeY && edgeZ) continue;
    const c = color(x, y, z);
    if (c) m.set(x, y, z, c);
  }
}

/* Four-legged pets: cats, dogs and the pig share one builder with per-species proportions and markings. */
const quads = {
  tabby: { len: 11, wid: 5, body: 4, leg: 3, head: [5, 4, 5], snout: [3, 1, 2], ears: 'point', tail: 'up',
    paint: (part, x, y, z) => part === 'belly' ? '#f6d2a2' : (part === 'body' || part === 'head') && (y + z) % 3 === 0 ? '#c8702a' : '#e9963f',
    nose: PINK },
  calico: { len: 11, wid: 5, body: 4, leg: 3, head: [5, 4, 5], snout: [3, 1, 2], ears: 'point', tail: 'up',
    paint: (part, x, y, z) => {
      if (part === 'belly' || part === 'leg' || part === 'snout') return '#f7f1e6';
      const h = Math.floor((x + 9) / 3) * 7 + Math.floor((y + 9) / 3) * 3 + Math.floor(z / 3);
      return h % 5 === 0 ? '#2e2a2a' : h % 5 === 2 ? '#e08a3a' : '#f7f1e6';
    }, nose: PINK },
  'black-cat': { len: 11, wid: 5, body: 4, leg: 3, head: [5, 4, 5], snout: [3, 1, 2], ears: 'point', tail: 'up',
    paint: (part, x, y, z) => z % 4 === 3 && part === 'body' ? '#45404a' : '#33303a', eye: '#f2c230', nose: '#5a4a52' },
  siamese: { len: 11, wid: 5, body: 4, leg: 3, head: [5, 4, 5], snout: [3, 1, 2], ears: 'point', tail: 'up',
    paint: part => part === 'leg' || part === 'ear' || part === 'tail' || part === 'snout' ? '#5a4234' : part === 'head' ? '#c8ad8a' : '#efe2c8',
    eye: '#3f8ad0', nose: '#3a2a24' },
  shiba: { len: 12, wid: 5, body: 5, leg: 4, head: [5, 4, 5], snout: [3, 2, 2], ears: 'point', tail: 'curl',
    paint: (part, x, y, z) => part === 'belly' || part === 'snout' || (part === 'leg' && z < 2) ? '#f6e6c8' : '#d9843a', nose: NOSE_DARK },
  corgi: { len: 12, wid: 6, body: 4, leg: 2, head: [6, 4, 5], snout: [4, 2, 2], ears: 'big', tail: 'stub',
    paint: (part, x, y, z) => part === 'belly' || part === 'snout' || part === 'leg' || (part === 'head' && x === 0) ? '#f8f2e6' : '#e3923e', nose: NOSE_DARK },
  dachshund: { len: 15, wid: 4, body: 3, leg: 2, head: [4, 4, 4], snout: [2, 3, 2], ears: 'flop', tail: 'long',
    paint: part => part === 'ear' ? '#5a2c18' : '#8a4422', nose: NOSE_DARK },
  golden: { len: 15, wid: 6, body: 5, leg: 5, head: [6, 5, 6], snout: [4, 2, 3], ears: 'flop', tail: 'long',
    paint: (part, x, y, z) => part === 'belly' ? '#f2d28a' : part === 'ear' ? '#c98a3a' : (x + y + z) % 5 === 0 ? '#d8a04c' : '#e6b25c', nose: NOSE_DARK },
  pig: { len: 12, wid: 7, body: 6, leg: 2, head: [6, 4, 5], snout: [4, 1, 3], ears: 'pig', tail: 'curl',
    paint: (part, x, y, z) => part === 'snout' ? '#e47a8e' : part === 'ear' ? '#e48a9a' : z % 4 === 0 && part === 'body' ? '#f3a6b2' : '#f6b8c2', nose: '#b04a5e' }
};

function quadruped(spec, pose) {
  const { len, wid, body, leg, head: [hw, hd, hh], snout: [sw, sd, sh] } = spec;
  const m = createModel(len + 12, len + 12, leg + body + hh + 8);
  const x0 = -Math.floor(wid / 2), x1 = x0 + wid - 1;
  const yBack = -Math.floor(len / 2), yFront = yBack + len - 1;
  const lying = pose === 'sleep', sitting = pose === 'sit';
  const legTop = lying ? 0 : leg;
  const paint = (part, x, y, z) => spec.paint(part, x, y, z);

  // Legs: front pair and back pair. Walking lifts one diagonal pair and swings it forward a voxel.
  if (!lying) {
    const legs = [[x0, yFront - 2, 'fl'], [x1 - (wid > 4 ? 1 : 0), yFront - 2, 'fr'], [x0, yBack + 1, 'bl'], [x1 - (wid > 4 ? 1 : 0), yBack + 1, 'br']];
    for (const [lx, ly, name] of legs) {
      const back = name[0] === 'b';
      if (sitting && back) { soft(m, lx, ly - 1, 0, lx + 1, ly + 2, 1, (x, y, z) => paint('leg', x, y, z)); continue; }
      const lifted = (pose === 'walkA' && (name === 'fl' || name === 'br')) || (pose === 'walkB' && (name === 'fr' || name === 'bl'));
      const shift = lifted ? (back ? -1 : 1) : 0;
      m.box(lx, ly + shift, lifted ? 1 : 0, lx + (wid > 4 ? 1 : 0), ly + shift + 1, leg - 1, paint('leg', lx, ly, 0));
    }
  }
  // Body. Sitting tilts it: the back half sits low on the folded hind legs.
  const bz = lying ? 0 : legTop;
  const bh = lying ? Math.max(2, body - 1) : body;
  const bodyColor = (x, y, z) => paint(z === bz && !lying ? 'belly' : 'body', x, y, z);
  if (sitting) {
    const mid = yBack + Math.floor(len / 2);
    soft(m, x0, mid, bz, x1, yFront, bz + bh - 1, bodyColor);
    soft(m, x0, yBack + 1, 1, x1, mid, Math.max(2, bz + bh - 2), bodyColor);
  } else soft(m, x0, yBack, bz, x1, yFront, bz + bh - 1, bodyColor);

  // Head sits on the front end; sleeping pets rest it on their paws.
  const hx0 = -Math.floor(hw / 2), hx1 = hx0 + hw - 1;
  const hy1 = yFront + (lying ? 2 : 1), hy0 = hy1 - hd + 1;
  const hz0 = lying ? 0 : bz + bh - 2 + (sitting ? 2 : 0), hz1 = hz0 + hh - 1;
  soft(m, hx0, hy0, hz0, hx1, hy1, hz1, (x, y, z) => paint('head', x, y, z));
  // Snout and nose, on the lower half of the face.
  const sx0 = -Math.floor(sw / 2), sx1 = sx0 + sw - 1;
  m.box(sx0, hy1 + 1, hz0, sx1, hy1 + sd, hz0 + sh - 1, paint('snout', 0, hy1 + 1, hz0));
  m.box(-Math.floor(sw / 2) + Math.floor((sw - 1) / 2), hy1 + sd, hz0 + sh - 1, -Math.floor(sw / 2) + Math.floor(sw / 2), hy1 + sd, hz0 + sh - 1, spec.nose);
  // Eyes on the face; closed (a darker line of fur) while asleep.
  const ez = hz0 + sh + (hh - sh > 2 ? 1 : 0);
  for (const ex of [hx0 + 1, hx1 - 1]) m.set(ex, hy1, Math.min(ez, hz1 - 1), lying ? '#6a5048' : spec.eye || EYE);
  // Ears.
  for (const side of [-1, 1]) {
    const ex = side < 0 ? hx0 : hx1;
    if (spec.ears === 'point') { m.set(ex, hy0 + 1, hz1 + 1, paint('ear', ex, 0, 0)).set(ex - side, hy0 + 1, hz1 + 1, paint('ear', ex, 0, 0)).set(ex, hy0 + 1, hz1 + 2, paint('ear', ex, 0, 0)); }
    else if (spec.ears === 'big') m.box(ex - (side < 0 ? 0 : 1), hy0 + 1, hz1 + 1, ex + (side < 0 ? 1 : 0), hy0 + 1, hz1 + 3, paint('ear', ex, 0, 0)).set(ex, hy0 + 2, hz1 + 1, '#f2b8a8');
    else if (spec.ears === 'flop') m.box(ex + side, hy0 + 1, hz1 - 3, ex + side, hy0 + 2, hz1, paint('ear', ex, 0, 0));
    else if (spec.ears === 'pig') m.box(ex, hy1 - 1, hz1 + 1, ex - side, hy1, hz1 + 1, paint('ear', ex, 0, 0));
  }
  // Tail, from the top of the back end. Walk frames sway it.
  const tz = bz + bh - 1, sway = pose === 'walkA' ? -1 : pose === 'walkB' ? 1 : 0;
  const tail = (x, y, z) => m.set(x, y, z, paint('tail', x, y, z));
  if (lying) for (let i = 0; i < Math.min(6, len - 2); i++) tail(x1 + 1, yBack + i, 0);
  else if (spec.tail === 'up') for (let i = 0; i < 6; i++) tail(sway * (i > 3 ? 1 : 0), yBack - 1 - (i < 2 ? i : 1), tz + i);
  else if (spec.tail === 'curl') { tail(0, yBack, tz + 1); tail(0, yBack, tz + 2); tail(0, yBack + 1, tz + 2); tail(sway, yBack + 1, tz + 1); }
  else if (spec.tail === 'stub') tail(0, yBack - 1, tz);
  else for (let i = 0; i < 5; i++) tail(sway * (i > 2 ? 1 : 0), yBack - 1 - i, tz - Math.floor(i / 2));
  return m;
}

/* Birds: the goose (long neck, orange beak and knob) and the round little call duck. */
const birds = {
  goose: { rx: 3, ry: 5, rz: 3, leg: 3, neck: 9, head: [3, 4, 3], beak: 2, body: '#f6f4ee', wing: '#dcd8ce', knob: true },
  duck: { rx: 3, ry: 4, rz: 2.5, leg: 1, neck: 2, head: [4, 4, 4], beak: 2, body: '#fbf8ef', wing: '#e8e2d2', knob: false }
};

function bird(spec, pose) {
  const { rx, ry, rz, leg, neck, head: [hw, hd, hh], beak } = spec;
  const m = createModel(ry * 2 + 10, ry * 2 + 10, leg + rz * 2 + neck + hh + 6);
  const resting = pose === 'sleep' || pose === 'sit';
  const cz = (resting ? 0 : leg) + rz;
  // Feet and legs; walking puts one foot forward.
  if (!resting) {
    for (const [lx, name] of [[-1, 'l'], [1, 'r']]) {
      const step = (pose === 'walkA' && name === 'l') || (pose === 'walkB' && name === 'r') ? 1 : (pose === 'walkA' || pose === 'walkB') ? -1 : 0;
      m.box(lx, step, 0, lx, step, leg - 1, ORANGE).box(lx, step, 0, lx, step + 1, 0, ORANGE);
    }
  }
  ellipsoid(m, 0, 0, cz, rx, ry, rz, (x, y, z) => (Math.abs(x) === rx || Math.abs(x) === rx - 1) && z >= cz - 1 && y < ry - 1 ? spec.wing : spec.body);
  // Tail feathers, a little point at the back.
  m.box(0, -ry - 1, Math.round(cz + rz - 2), 0, -ry - 1, Math.round(cz + rz - 1), spec.wing);
  // Neck and head. Asleep, the head tucks onto the back.
  const sleeping = pose === 'sleep';
  const ny = sleeping ? -1 : ry - 2, top = Math.round(cz + rz) + (sleeping ? 0 : neck);
  if (!sleeping) m.box(0, ny, Math.round(cz + rz - 2), 1, ny + 1, top, spec.body);
  const hx0 = -Math.floor((hw - 1) / 2), hx1 = hx0 + hw - 1, hy0 = ny - 1, hy1 = hy0 + hd - 1, hz0 = top, hz1 = top + hh - 1;
  soft(m, hx0, hy0, hz0, hx1 + (hw % 2 ? 0 : 0), hy1, hz1, () => spec.body);
  // Beak (and the goose's knob above it); eyes on the sides of the head.
  m.box(Math.max(hx0, 0), hy1 + 1, hz0, Math.min(hx1, 1), hy1 + beak, hz0 + (spec.knob ? 0 : 1), ORANGE);
  if (spec.knob) m.box(Math.max(hx0, 0), hy1 + 1, hz0 + 1, Math.min(hx1, 1), hy1 + 1, hz0 + 2, '#e07a1e');
  for (const ex of [hx0 - 0, hx1]) m.set(ex, hy1 - 1, hz1 - 1, sleeping ? spec.wing : EYE);
  return m;
}

export const petPoses = ['stand', 'walkA', 'walkB', 'sit', 'sleep'];
export function buildPet(speciesId, pose = 'stand') {
  if (quads[speciesId]) return quadruped(quads[speciesId], pose);
  if (birds[speciesId]) return bird(birds[speciesId], pose);
  return null;
}
export const hasPetModel = id => Boolean(quads[id] || birds[id]);

export function petSprite(speciesId, pose = 'stand', heading = Math.PI / 2) {
  if (!hasPetModel(speciesId)) return null;
  return bake(`pet:${speciesId}:${pose}`, () => buildPet(speciesId, pose), heading);
}

// Draw a pet with its feet at tile (tx, ty). Returns the screen y of the top of the sprite.
export function drawPet(p, speciesId, pose, tx, ty, heading, lift = 0) {
  const sprite = petSprite(speciesId, pose, heading);
  if (!sprite) return null;
  const [sx, sy] = p.at(tx, ty);
  return drawStack(p, sprite, sx, sy - lift);
}
