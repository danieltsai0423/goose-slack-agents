import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { rates, settle } from '../office/economy.js';
import { createPetBehaviors } from '../office/pet-behavior.js';
import { buildPet, petPoses } from '../office/pet-models.js';
import { PLAY, agePets, bestFriend, friendBonus, petCapacity, petRates, species, speciesById } from '../office/pets.js';
import { openOfficeEconomy } from '../src/office-economy.mjs';

function office(start = '2026-12-01T09:00:00Z') {
  const dir = mkdtempSync(join(tmpdir(), 'office-pets-'));
  const clock = { now: Date.parse(start) };
  const file = join(dir, 'economy.json');
  const open = () => openOfficeEconomy({ file, now: () => clock.now });
  return { dir, clock, file, open, economy: open() };
}
// Give the office money by pretending Claude used part of its window.
function fund(economy, percent) {
  economy.ingest('claude', { status: 'ready', windows: [{ label: '5 小時額度', used: 0, resetsAt: 1 }] });
  economy.ingest('claude', { status: 'ready', windows: [{ label: '5 小時額度', used: percent, resetsAt: 1 }] });
}

test('every species has a voxel model for every pose', () => {
  for (const entry of species) {
    for (const pose of petPoses) {
      const model = buildPet(entry.id, pose);
      assert.ok(model, `${entry.id} ${pose}`);
      assert.ok(model.cells.filter(Boolean).length > 40, `${entry.id} ${pose} has voxels`);
    }
  }
});

test('floors and the pet friendly perk decide how many pets live in the office', () => {
  assert.equal(petCapacity({ pets: 1 }, []), 1);
  assert.equal(petCapacity({ pets: 1 }, ['pet']), 2);
  assert.equal(petCapacity({ pets: 5 }, ['pet']), 6);
});

test('content pets add their effect, starving pets cost mood, boarded pets do nothing', () => {
  const pet = (kind, fullness, happiness) => ({ uid: kind, species: kind, fullness, happiness, bond: {} });
  assert.deepEqual(petRates([pet('golden', 80, 80)], 1), { mood: 3, energy: 0, decay: 0.1 });
  assert.deepEqual(petRates([pet('goose', 80, 80)], 1), { mood: -1, energy: 2, decay: 0 });
  assert.deepEqual(petRates([pet('tabby', 20, 80)], 1), { mood: 0, energy: 0, decay: 0 });
  assert.deepEqual(petRates([pet('tabby', 0, 80)], 1), { mood: -1, energy: 0, decay: 0 });
  assert.deepEqual(petRates([pet('tabby', 80, 80), pet('golden', 80, 80)], 1), { mood: 1, energy: 0, decay: 0 });
  // Hunger only for pets in the office.
  const aged = agePets([pet('pig', 80, 80), pet('duck', 80, 80)], 1, 2);
  assert.equal(aged[0].fullness, 80 - 2 * speciesById.pig.hunger);
  assert.equal(aged[1].fullness, 80);
});

test('a content pet makes its best friend happier than the rest of the team', () => {
  const pets = [{ uid: 'a', species: 'tabby', fullness: 90, happiness: 90, bond: { 'claude-research': 40, codex: 10 } }];
  assert.equal(bestFriend(pets[0]), 'claude-research');
  assert.deepEqual(friendBonus(pets, 1), { 'claude-research': 1 });
  const state = { floor: 1, perks: [], placed: {}, pets };
  assert.equal(rates(state).mood, 1);
  const agents = { 'claude-research': { mood: 50, energy: 50 }, codex: { mood: 50, energy: 50 } };
  const next = settle(agents, state, 1);
  assert.ok(next['claude-research'].mood > next.codex.mood);
});

test('adopting, feeding, playing, renaming and rehoming go through the ledger and persist', () => {
  const { dir, clock, open, economy } = office();
  try {
    assert.throws(() => economy.pet({ op: 'adopt', species: 'golden' }), /3F/);
    assert.throws(() => economy.pet({ op: 'adopt', species: 'tabby' }), /資金不足/);
    let view = economy.pet({ op: 'adopt', species: 'duck' });
    assert.equal(view.pets.length, 1);
    assert.equal(view.funds, 800 - speciesById.duck.price);
    const uid = view.event.uid;
    assert.equal(view.pets[0].name, '呱呱');
    // The 1F office has one place.
    fund(economy, 50);
    assert.throws(() => economy.pet({ op: 'adopt', species: 'goose' }), /名額已滿/);

    // Hunger over time, then food.
    clock.now += 5 * 3600000;
    view = economy.snapshot();
    assert.equal(view.pets[0].fullness, 80 - 5 * speciesById.duck.hunger);
    const funds = view.funds;
    view = economy.pet({ op: 'feed', uid });
    assert.equal(view.funds, funds - speciesById.duck.food);
    assert.equal(view.pets[0].fullness, 60 - 0 + 45 > 100 ? 100 : 60 + 45);

    // Play: mood and bond for the member, then a cooldown.
    const before = view.agents['claude-review'];
    view = economy.pet({ op: 'play', uid, member: 'claude-review' });
    assert.equal(view.event.effect.favorite, true); // claude-review loves birds
    assert.equal(view.agents['claude-review'].mood, Math.min(100, before.mood + PLAY.mood + PLAY.favoriteMood));
    assert.equal(view.pets[0].bond['claude-review'], PLAY.bond);
    assert.throws(() => economy.pet({ op: 'play', uid, member: 'codex' }), /分鐘後/);
    clock.now += PLAY.cooldownMs + 1000;
    assert.doesNotThrow(() => economy.pet({ op: 'play', uid, member: 'codex' }));
    assert.throws(() => economy.pet({ op: 'play', uid, member: 'nobody' }), /請選擇/);

    view = economy.pet({ op: 'rename', uid, name: '  湯圓   二號  ' });
    assert.equal(view.pets[0].name, '湯圓 二號');
    assert.throws(() => economy.pet({ op: 'rename', uid, name: '   ' }), /空/);
    assert.equal(open().snapshot().pets[0].name, '湯圓 二號');

    view = economy.pet({ op: 'rehome', uid });
    assert.equal(view.pets.length, 0);
    assert.equal(open().snapshot().pets.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('pets wander on open tiles and come when called', () => {
  // A 10 × 6 room with a wall of desks down the middle row except one gap.
  const blocked = new Set(['4,0', '4,1', '4,2', '4,4', '4,5']);
  const free = ([x, y]) => x >= 0 && y >= 0 && x < 10 && y < 6 && !blocked.has(x + ',' + y);
  const path = (from, to) => {
    const key = ([x, y]) => x + ',' + y, seen = new Map([[key(from), null]]), queue = [from];
    while (queue.length) {
      const at = queue.shift();
      if (key(at) === key(to)) { const out = [at]; let k = key(at); while (seen.get(k)) { k = seen.get(k); out.unshift(k.split(',').map(Number)); } return out; }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const next = [at[0] + dx, at[1] + dy];
        if (free(next) && !seen.has(key(next))) { seen.set(key(next), key(at)); queue.push(next); }
      }
    }
    return null;
  };
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const brains = createPetBehaviors(random);
  const calls = new Map();
  const ctx = {
    pets: [{ uid: 'p1', species: speciesById.corgi, bond: { codex: 40 }, content: true, hungry: false }],
    night: false, members: ['codex'], calls,
    spawn: () => [1, 1], nearby: ([x, y]) => free([x + 2, y]) ? [x + 2, y] : [1, 3], path,
    visitSpot: () => ({ tile: [8, 3], face: [9, 3] })
  };
  let now = 0;
  for (let i = 0; i < 400; i++, now += 120) {
    const pose = brains.step(now, ctx).get('p1');
    assert.ok(free([Math.floor(pose.x), Math.floor(pose.y)]), `stays on open tiles at ${pose.x},${pose.y}`);
  }
  calls.set('p1', 'codex');
  brains.step(now, ctx);
  assert.equal(calls.size, 0);
  let pose;
  for (let i = 0; i < 200; i++, now += 120) { pose = brains.step(now, ctx).get('p1'); if (!pose.moving && pose.with === 'codex') break; }
  assert.equal(pose.with, 'codex');
  assert.equal(pose.play, true);
  assert.deepEqual([Math.floor(pose.x), Math.floor(pose.y)], [8, 3]);
  // Night: the pet goes to sleep sooner or later.
  const sleepy = { ...ctx, night: true };
  let slept = false;
  for (let i = 0; i < 600 && !slept; i++, now += 200) slept = brains.step(now, sleepy).get('p1').pose === 'sleep';
  assert.ok(slept);
});
