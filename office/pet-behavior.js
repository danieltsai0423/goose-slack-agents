// What the office pets do, frame by frame. Pure and clock-driven like behavior.js, so tests can step it.
// Each pet runs its own loop: wander to a nearby spot, sit or nap there, or go and see a member it likes
// (weighted by bond). Cats nap more, dogs visit more, the goose charges at someone and honks. Hungry or bored pets
// sit and wait; at night most of them sleep. A "call" (陪玩 from the panel) sends the pet straight to that member.

const between = (random, [low, high]) => low + random() * (high - low);

function weighted(list, random) {
  const total = list.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [value, weight] of list) if ((roll -= weight) < 0) return value;
  return list.at(-1)?.[0] ?? null;
}

// Position and heading along a route of tile-centre points at progress 0..1.
export function alongRoute(points, progress) {
  const segments = points.slice(1).map((to, i) => ({ from: points[i], to, length: Math.hypot(to[0] - points[i][0], to[1] - points[i][1]) })).filter(s => s.length);
  if (!segments.length) return { x: points[0][0], y: points[0][1], heading: null };
  let remaining = segments.reduce((sum, s) => sum + s.length, 0) * Math.min(1, Math.max(0, progress));
  for (const { from, to, length } of segments) {
    if (remaining <= length) {
      const f = remaining / length;
      return { x: from[0] + (to[0] - from[0]) * f, y: from[1] + (to[1] - from[1]) * f, heading: Math.atan2(to[1] - from[1], to[0] - from[0]) };
    }
    remaining -= length;
  }
  const last = segments.at(-1);
  return { x: last.to[0], y: last.to[1], heading: Math.atan2(last.to[1] - last.from[1], last.to[0] - last.from[0]) };
}
const routeLength = points => points.slice(1).reduce((sum, to, i) => sum + Math.hypot(to[0] - points[i][0], to[1] - points[i][1]), 0);

export function createPetBehaviors(random = Math.random) {
  const pets = new Map();

  // ctx: pets [{ uid, species: { pace, visit, nap, chases }, content, hungry, bond: { id: n } }], night,
  // spawn() → [x, y] tile, nearby([x, y]) → [x, y] tile, path(fromTile, toTile) → [[x, y]…] tiles or null,
  // visitSpot(memberId) → { tile, face: [x, y] } or null, members (ids at their desks), calls Map uid → memberId.
  function plan(uid, me, now, ctx, info) {
    const here = [Math.floor(me.x), Math.floor(me.y)];
    const go = (tile, extra) => {
      if (tile && tile[0] === here[0] && tile[1] === here[1]) return { ...extra, route: null, start: now, walk: 0, until: now + extra.stay };
      const tiles = tile && ctx.path(here, tile);
      if (!tiles || tiles.length < 2) return null;
      const route = [[me.x, me.y], ...tiles.slice(1).map(([x, y]) => [x + 0.5, y + 0.5])];
      const pace = info.species.pace * (extra.rush ? 0.7 : 1);
      const walk = Math.max(600, routeLength(route) * pace);
      return { ...extra, route, start: now, walk, until: now + walk + extra.stay };
    };
    const call = ctx.calls?.get(uid);
    if (call) {
      ctx.calls.delete(uid);
      const spot = ctx.visitSpot(call);
      const act = spot && go(spot.tile, { mode: 'visit', with: call, face: spot.face, play: true, rush: true, stay: 7000, emote: 'heart' });
      if (act) return act;
    }
    const rest = (mode, stay, emote = null) => ({ mode, route: null, start: now, walk: 0, until: now + stay, emote });
    if (ctx.night && random() < 0.75) return rest('sleep', between(random, [14000, 26000]), 'zz');
    if (info.hungry) return random() < 0.6 ? rest('sit', between(random, [6000, 10000]), 'question') : go(ctx.nearby(here), { mode: 'walk', stay: 2500, pose: 'sit' }) || rest('sit', 5000, 'question');
    if (!info.content) return random() < 0.5 ? rest('sleep', between(random, [9000, 15000]), 'zz') : rest('sit', between(random, [5000, 9000]), 'dots');
    const roll = random();
    if (roll < info.species.nap) return rest('sleep', between(random, [9000, 18000]), 'zz');
    if (roll < info.species.nap + info.species.visit && ctx.members.length) {
      const who = weighted(ctx.members.map(id => [id, 2 + (info.bond?.[id] || 0) / 10]), random);
      const spot = who && ctx.visitSpot(who);
      const chase = Boolean(info.species.chases);
      const act = spot && go(spot.tile, { mode: 'visit', with: who, face: spot.face, chase, rush: chase, stay: chase ? 2600 : between(random, [5000, 9000]),
        emote: chase ? null : 'heart' });
      if (act) return act;
    }
    const act = go(ctx.nearby(here), { mode: 'walk', stay: between(random, [2000, 5000]), pose: random() < 0.5 ? 'sit' : 'stand' });
    return act || rest('stand', between(random, [2000, 4000]));
  }

  return {
    step(now, ctx) {
      const out = new Map();
      const live = new Set(ctx.pets.map(pet => pet.uid));
      for (const uid of pets.keys()) if (!live.has(uid)) pets.delete(uid);
      for (const info of ctx.pets) {
        let me = pets.get(info.uid);
        if (!me) {
          const [x, y] = ctx.spawn(info.uid);
          me = { x: x + 0.5, y: y + 0.5, heading: Math.PI / 2, act: null };
          pets.set(info.uid, me);
        }
        // A call interrupts whatever the pet is doing.
        if (ctx.calls?.has(info.uid) && me.act) { settle(me, now); me.act = null; }
        if (me.act && now >= me.act.until) { settle(me, now); me.act = null; }
        if (!me.act) me.act = plan(info.uid, me, now, ctx, info);
        out.set(info.uid, poseOf(me, now));
      }
      return out;
    },
    reset() { pets.clear(); },
    // Where a pet is (for tests and for placing it after a floor change).
    position(uid) { const me = pets.get(uid); return me ? [me.x, me.y] : null; }
  };
}

// Leave the pet wherever its current walk has brought it.
function settle(me, now) {
  const act = me.act;
  if (!act?.route) return;
  const at = alongRoute(act.route, act.walk ? (now - act.start) / act.walk : 1);
  me.x = at.x; me.y = at.y;
  if (at.heading != null) me.heading = at.heading;
}

// The drawable state: position, heading, which model pose, an emote, and who it is with.
function poseOf(me, now) {
  const act = me.act;
  if (act.route && now < act.start + act.walk) {
    const at = alongRoute(act.route, (now - act.start) / act.walk);
    if (at.heading != null) me.heading = at.heading;
    const frame = Math.floor((now - act.start) / (act.rush ? 140 : 190)) % 2;
    return { x: at.x, y: at.y, heading: me.heading, pose: frame ? 'walkA' : 'walkB', moving: true, mode: act.mode, with: act.with ?? null, emote: null };
  }
  if (act.route) { const end = act.route.at(-1); me.x = end[0]; me.y = end[1]; }
  if (act.face) me.heading = Math.atan2(act.face[1] - me.y, act.face[0] - me.x);
  const arrived = act.route ? now - act.start - act.walk : now - act.start;
  const pose = act.mode === 'sleep' ? 'sleep' : act.mode === 'sit' ? 'sit' : act.mode === 'visit' ? (act.chase ? 'stand' : 'sit') : act.pose || 'stand';
  // Playing: a little hop every half second.
  const hop = act.play && Math.floor(arrived / 260) % 2 === 0 ? 2 : 0;
  return { x: me.x, y: me.y, heading: me.heading, pose, moving: false, mode: act.mode, with: act.with ?? null, play: Boolean(act.play),
    chase: Boolean(act.chase), emote: act.chase ? (arrived < 1600 ? 'alert' : null) : act.emote, hop };
}
