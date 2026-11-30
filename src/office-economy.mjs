import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  FUNDS_PER_PERCENT, STARTING_FUNDS, consumedSince, emotionOf, floorById, floors, furnitureById, incomeMultiplier,
  firstFloorFor, fits, itemById, itemEffect, moraleMultiplier, perkById, rates, settle, slotById, slotsFor, staffIds, strain
} from '../office/economy.js';
import { agePets, petsHere } from '../office/economy.js';
import { cleanName, defaultNames, FEED, PLAY, playEffect, speciesById } from '../office/pets.js';

function problem(statusCode, message) { return Object.assign(new Error(message), { statusCode }); }
const clamp = value => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

// Keep only placements that exist and fit on this floor, then put stored pieces into any free spot that fits.
// Anything left over stays owned but in storage until the office has room for it.
function arrange(state) {
  const spots = slotsFor(state.floor);
  const kept = {};
  for (const [slot, id] of Object.entries(state.placed || {})) {
    const target = spots.find(spot => spot.id === slot);
    if (target && fits(furnitureById[id], target) && state.owned.includes(id)) kept[slot] = id;
  }
  const placedIds = new Set(Object.values(kept));
  for (const id of state.owned) {
    if (placedIds.has(id)) continue;
    const free = spots.find(spot => !kept[spot.id] && fits(furnitureById[id], spot));
    if (free) { kept[free.id] = id; placedIds.add(id); }
  }
  state.placed = kept;
}

function fresh(now) {
  return {
    version: 1, funds: STARTING_FUNDS, earned: 0, spent: 0, floor: 1, floorsOwned: [1],
    inventory: {}, owned: [], perks: [], placed: {}, meters: {}, pets: [], petSerial: 0,
    agents: Object.fromEntries(staffIds.map(id => [id, { mood: 64, energy: 78 }])),
    ledger: [{ at: now, kind: 'grant', amount: STARTING_FUNDS, note: '開業資金' }], settledAt: now
  };
}

function load(file, now) {
  if (!file) return fresh(now);
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (data?.version !== 1) return fresh(now);
    const base = fresh(now);
    return {
      ...base, ...data,
      agents: Object.fromEntries(staffIds.map(id => [id, data.agents?.[id] ?? base.agents[id]])),
      owned: Array.isArray(data.owned) ? data.owned.filter(id => furnitureById[id]) : [],
      perks: Array.isArray(data.perks) ? data.perks.filter(id => perkById[id]) : [],
      floorsOwned: Array.isArray(data.floorsOwned) ? data.floorsOwned.filter(id => floorById[id]) : [1],
      pets: Array.isArray(data.pets) ? data.pets.filter(pet => speciesById[pet?.species] && typeof pet.uid === 'string').map(pet => ({
        uid: pet.uid, species: pet.species, name: cleanName(pet.name) || defaultNames[pet.species][0],
        fullness: Number.isFinite(pet.fullness) ? pet.fullness : 80, happiness: Number.isFinite(pet.happiness) ? pet.happiness : 70,
        bond: Object.fromEntries(Object.entries(pet.bond || {}).filter(([id, value]) => staffIds.includes(id) && Number.isFinite(value))),
        playedAt: Number.isFinite(pet.playedAt) ? pet.playedAt : 0, adoptedAt: pet.adoptedAt || 0
      })) : [],
      petSerial: Number.isFinite(data.petSerial) ? data.petSerial : 0,
      // Older saves placed furniture in spots this floor may no longer have.
      placed: Object.fromEntries(Object.entries(data.placed || {}).filter(([slot, id]) => fits(furnitureById[id], slotById[slot]) &&
        slotsFor(floorById[data.floor] ? data.floor : 1).some(spot => spot.id === slot)))
    };
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('office economy reset:', error.name);
    return fresh(now);
  }
}

export function openOfficeEconomy({ file = null, now = Date.now } = {}) {
  let state = load(file, now());
  function save() {
    if (!file) return;
    const temp = file + '.tmp';
    writeFileSync(temp, JSON.stringify(state));
    renameSync(temp, file);
  }
  function record(kind, amount, note) {
    state.ledger = [{ at: now(), kind, amount, note }, ...state.ledger].slice(0, 40);
  }
  function tick() {
    const at = now();
    const hours = (at - (state.settledAt || at)) / 3600000;
    if (hours > 0) {
      state.agents = settle(state.agents, state, hours);
      state.pets = agePets(state.pets, petsHere(state), hours);
    }
    state.settledAt = at;
  }
  function spend(price, note) {
    if (state.funds < price) throw problem(409, `資金不足，還差 $${(price - state.funds).toLocaleString('en-US')}。`);
    state.funds -= price;
    state.spent += price;
    record('spend', -price, note);
  }
  function view(event = null) {
    tick();
    return {
      funds: state.funds, earned: state.earned, spent: state.spent, floor: state.floor, floorsOwned: state.floorsOwned,
      inventory: state.inventory, owned: state.owned, perks: state.perks, placed: state.placed, ledger: state.ledger.slice(0, 20),
      agents: Object.fromEntries(staffIds.map(id => [id, { ...state.agents[id], emotion: emotionOf(state.agents[id]) }])),
      morale: moraleMultiplier(state.agents), income: incomeMultiplier(state), rates: rates(state),
      meters: state.meters, pets: state.pets, petCapacity: petsHere(state), event
    };
  }

  return {
    snapshot: () => view(),
    // Feed a usage reading from /api/usage. Only the shortest window earns, so one unit of work is paid once.
    ingest(provider, snapshot) {
      if (!['claude', 'codex'].includes(provider) || snapshot?.status !== 'ready') return null;
      const window = snapshot.windows?.[0];
      tick();
      const { consumed, meter } = consumedSince(state.meters[provider], window);
      if (!meter) return null;
      state.meters[provider] = meter;
      let amount = 0;
      if (consumed > 0) {
        amount = Math.round(consumed * FUNDS_PER_PERCENT * incomeMultiplier(state));
        state.funds += amount;
        state.earned += amount;
        state.agents = strain(state.agents, provider, consumed);
        record('earn', amount, `${provider === 'claude' ? 'Claude' : 'Codex'} 用掉 ${Math.round(consumed * 10) / 10}% 額度`);
      }
      save();
      return amount;
    },
    buy({ kind, id } = {}) {
      tick();
      if (kind === 'item') {
        const item = itemById[id];
        if (!item) throw problem(400, '找不到這個道具。');
        spend(item.price, '購買' + item.name);
        state.inventory[id] = (state.inventory[id] || 0) + 1;
      } else if (kind === 'furniture') {
        const entry = furnitureById[id];
        if (!entry) throw problem(400, '找不到這件家具。');
        if (state.owned.includes(id)) throw problem(409, '已經擁有這件家具。');
        if (Math.max(...state.floorsOwned) < entry.floor) throw problem(409, `需要先解鎖 ${entry.floor}F。`);
        if (!firstFloorFor(entry)) throw problem(409, '這棟大樓沒有放得下它的位置。');
        spend(entry.price, '購買' + entry.name);
        state.owned.push(id);
        const free = slotsFor(state.floor).find(slot => fits(entry, slot) && !state.placed[slot.id]);
        if (free) state.placed[free.id] = id;
      } else if (kind === 'perk') {
        const perk = perkById[id];
        if (!perk) throw problem(400, '找不到這項福利。');
        if (state.perks.includes(id)) throw problem(409, '已經實施這項福利。');
        if (Math.max(...state.floorsOwned) < perk.floor) throw problem(409, `需要先解鎖 ${perk.floor}F。`);
        spend(perk.price, '實施' + perk.name);
        state.perks.push(id);
      } else throw problem(400, '請選擇道具、家具或福利。');
      save();
      return view({ type: 'buy', kind, id });
    },
    use({ item: id, target } = {}) {
      tick();
      const item = itemById[id];
      if (!item) throw problem(400, '找不到這個道具。');
      if (!(state.inventory[id] > 0)) throw problem(409, '背包裡沒有這個道具。');
      const targets = item.team ? staffIds : [target];
      if (!item.team && !staffIds.includes(target)) throw problem(400, '請選擇要給予的成員。');
      const effects = {};
      for (const person of targets) {
        const effect = itemEffect(item, person);
        const current = state.agents[person];
        state.agents[person] = { mood: clamp(current.mood + effect.mood), energy: clamp(current.energy + effect.energy) };
        effects[person] = effect;
      }
      state.inventory[id] -= 1;
      if (!state.inventory[id]) delete state.inventory[id];
      save();
      return view({ type: 'use', item: id, targets, effects });
    },
    // Pets: adopt, feed, play (with one member), rename or rehome. One endpoint, `op` picks the action.
    pet({ op, species: kindId, uid, member, name } = {}) {
      tick();
      const at = now();
      const find = () => {
        const pet = state.pets.find(entry => entry.uid === uid);
        if (!pet) throw problem(404, '找不到這隻寵物。');
        return pet;
      };
      const resident = pet => state.pets.indexOf(pet) < petsHere(state);
      let event = { type: 'pet', op, uid };
      if (op === 'adopt') {
        const kind = speciesById[kindId];
        if (!kind) throw problem(400, '找不到這個品種。');
        if (Math.max(...state.floorsOwned) < kind.floor) throw problem(409, `需要先解鎖 ${kind.floor}F。`);
        if (state.pets.length >= petsHere(state)) throw problem(409, '這層樓的寵物名額已滿。搬到更大的樓層或實施寵物友善福利，就能多養一隻。');
        spend(kind.price, '領養' + kind.name);
        const used = new Set(state.pets.map(pet => pet.name));
        const pick = defaultNames[kind.id].find(entry => !used.has(entry)) || defaultNames[kind.id][0] + (state.petSerial + 1);
        state.petSerial += 1;
        const pet = { uid: 'p' + state.petSerial, species: kind.id, name: cleanName(name) || pick, fullness: 80, happiness: 70, bond: {}, playedAt: 0, adoptedAt: at };
        state.pets.push(pet);
        event = { ...event, uid: pet.uid };
      } else if (op === 'feed') {
        const pet = find();
        if (!resident(pet)) throw problem(409, '牠住在寵物旅館，搬到放得下的樓層再餵。');
        if (pet.fullness >= 95) throw problem(409, `${pet.name}已經吃飽了。`);
        spend(speciesById[pet.species].food, `${pet.name}的飼料`);
        pet.fullness = clamp(pet.fullness + FEED.fullness);
        pet.happiness = clamp(pet.happiness + FEED.happiness);
      } else if (op === 'play') {
        const pet = find();
        if (!resident(pet)) throw problem(409, '牠住在寵物旅館，搬到放得下的樓層再陪牠玩。');
        if (!staffIds.includes(member)) throw problem(400, '請選擇陪玩的成員。');
        const wait = pet.playedAt + PLAY.cooldownMs - at;
        if (wait > 0) throw problem(409, `${pet.name}剛玩過，${Math.ceil(wait / 60000)} 分鐘後再找牠。`);
        if (state.agents[member].energy < -PLAY.energy) throw problem(409, '這位成員太累了，先休息一下再陪玩。');
        const effect = playEffect(pet, member);
        pet.happiness = clamp(pet.happiness + effect.happiness);
        pet.bond[member] = Math.min(100, (pet.bond[member] || 0) + effect.bond);
        pet.playedAt = at;
        const current = state.agents[member];
        state.agents[member] = { mood: clamp(current.mood + effect.mood), energy: clamp(current.energy + effect.energy) };
        event = { ...event, member, effect };
      } else if (op === 'rename') {
        const pet = find();
        const next = cleanName(name);
        if (!next) throw problem(400, '名字不能是空的。');
        pet.name = next;
      } else if (op === 'rehome') {
        const pet = find();
        state.pets = state.pets.filter(entry => entry !== pet);
      } else throw problem(400, '不支援這個寵物操作。');
      save();
      return view(event);
    },
    place({ furniture: id, slot } = {}) {
      tick();
      if (id && !state.owned.includes(id)) throw problem(409, '尚未擁有這件家具。');
      for (const [key, value] of Object.entries(state.placed)) if (value === id) delete state.placed[key];
      if (slot) {
        const target = slotsFor(state.floor).find(spot => spot.id === slot);
        if (!target) throw problem(400, '這層樓沒有這個位置。');
        if (id && furnitureById[id].kind !== target.kind) throw problem(400, target.kind === 'wall' ? '這是牆面位置。' : '這是地面位置。');
        if (id && !fits(furnitureById[id], target)) throw problem(400, target.size === 2 ? '這是大型設施的位置。' : '這件需要大型空位。');
        if (id) state.placed[slot] = id; else delete state.placed[slot];
      }
      save();
      return view({ type: 'place', id, slot });
    },
    moveTo({ floor } = {}) {
      tick();
      const target = floorById[floor];
      if (!target) throw problem(400, '找不到這個樓層。');
      if (!state.floorsOwned.includes(floor)) {
        const next = Math.max(...state.floorsOwned) + 1;
        if (floor !== next) throw problem(409, `請先解鎖 ${next}F。`);
        spend(target.price, `承租 ${floor}F ${target.name}`);
        state.floorsOwned.push(floor);
      }
      state.floor = floor;
      arrange(state);
      save();
      return view({ type: 'floor', floor });
    },
    floors
  };
}
