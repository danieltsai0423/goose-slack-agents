// Office pets: the catalog and the pure rules, shared by the browser and the server ledger (src/office-economy.mjs).
// A pet only helps the team while it is fed and happy ("content"). Left hungry it sulks and drags the room's mood down.

// kind groups species for staff preferences: cat, dog, bird, pig.
// hunger: fullness lost per hour. pace: ms per tile when walking. visit: how often it goes to see someone (0 to 1).
// mood / energy: added to every member's hourly recovery while the pet is content. bond: multiplier on bond gained by play.
export const species = [
  { id: 'tabby', kind: 'cat', name: '橘貓', price: 1200, floor: 1, food: 40, hunger: 5, mood: 1, pace: 520, visit: 0.3, nap: 0.35, bond: 1,
    desc: '一隻愛睡午覺的橘色虎斑貓，最喜歡窩在有人的椅子旁。', trait: '常常睡午覺' },
  { id: 'calico', kind: 'cat', name: '三花貓', price: 1500, floor: 1, food: 50, hunger: 5, mood: 2, pace: 500, visit: 0.25, nap: 0.3, bond: 0.8,
    desc: '白底帶橘黑斑塊，挑食，但被選中的人會很得意。', trait: '挑食，親密度累積較慢' },
  { id: 'black-cat', kind: 'cat', name: '黑貓', price: 1800, floor: 2, food: 40, hunger: 5, mood: 1, decay: 0.1, pace: 480, visit: 0.3, nap: 0.25, bond: 1,
    desc: '一身黑毛和兩顆金色眼睛，晚上最有精神。', trait: '心情衰退 −10%' },
  { id: 'siamese', kind: 'cat', name: '暹羅貓', price: 2600, floor: 3, food: 50, hunger: 5, mood: 2, energy: 1, pace: 470, visit: 0.45, nap: 0.2, bond: 1.2,
    desc: '奶油色身體、深色臉和藍眼睛，很愛跟人說話。', trait: '常去找人聊天' },
  { id: 'shiba', kind: 'dog', name: '柴犬', price: 2000, floor: 1, food: 60, hunger: 6, mood: 1, energy: 1, pace: 400, visit: 0.35, nap: 0.15, bond: 0.8,
    desc: '捲尾巴、很有主見，叫牠不一定會來。', trait: '獨立，親密度累積較慢' },
  { id: 'corgi', kind: 'dog', name: '柯基', price: 2400, floor: 2, food: 60, hunger: 6, mood: 2, energy: 1, pace: 420, visit: 0.5, nap: 0.15, bond: 1.2,
    desc: '短腿、大耳朵，屁股一扭一扭地在座位之間巡邏。', trait: '常去找人' },
  { id: 'dachshund', kind: 'dog', name: '臘腸狗', price: 1800, floor: 2, food: 50, hunger: 6, mood: 1, pace: 460, visit: 0.45, nap: 0.2, bond: 1.2,
    desc: '身體很長，鑽到桌子底下就找不到。', trait: '常去找人' },
  { id: 'golden', kind: 'dog', name: '黃金獵犬', price: 4200, floor: 3, food: 80, hunger: 7, mood: 3, decay: 0.1, pace: 380, visit: 0.55, nap: 0.1, bond: 1.5,
    desc: '溫柔的大狗，誰心情不好牠就去誰旁邊坐著。', trait: '親密度 ×1.5，心情衰退 −10%' },
  { id: 'goose', kind: 'bird', name: '大白鵝', price: 900, floor: 1, food: 30, hunger: 4, mood: -1, energy: 2, pace: 360, visit: 0.4, nap: 0.1, bond: 1, chases: true,
    desc: '辦公室的守衛。會追著走動的人跑，大家都被嚇得很清醒。', trait: '會追人：精力 +2、心情 −1' },
  { id: 'pig', kind: 'pig', name: '迷你豬', price: 2200, floor: 2, food: 70, hunger: 8, mood: 2, energy: 1, pace: 560, visit: 0.35, nap: 0.3, bond: 1.2,
    desc: '粉紅色、很愛乾淨，吃得比誰都多。', trait: '餓得快' },
  { id: 'duck', kind: 'bird', name: '柯爾鴨', price: 700, floor: 1, food: 30, hunger: 4, mood: 1, pace: 600, visit: 0.3, nap: 0.25, bond: 1,
    desc: '圓滾滾的小白鴨，搖搖擺擺跟在人後面。', trait: '便宜好養' }
];
export const speciesById = Object.fromEntries(species.map(entry => [entry.id, entry]));
export const kindNames = { cat: '貓', dog: '狗', bird: '鳥類', pig: '豬' };

// Which kind of animal each member likes best: playing with one gives them extra mood.
export const petFavorites = {
  claude: 'cat', codex: 'dog', 'claude-research': 'cat', 'claude-review': 'bird', 'codex-build': 'pig', 'codex-test': 'bird'
};

export const defaultNames = {
  tabby: ['麻糬', '橘子', '肉鬆'], calico: ['花花', '三三', '豆花'], 'black-cat': ['煤球', '芝麻', '墨墨'], siamese: ['拿鐵', '可可', '奶茶'],
  shiba: ['小柴', '豆柴', '栗子'], corgi: ['吐司', '饅頭', '布丁'], dachshund: ['熱狗', '香腸', '長長'], golden: ['阿金', '蜂蜜', '奶油'],
  goose: ['鵝鵝', '大白', '警長'], pig: ['培根', '小粉', '珍珠'], duck: ['呱呱', '湯圓', '小黃']
};

export const PET_LIMITS = { name: 12 };
export const CONTENT_AT = 30;          // fullness and happiness both at least this: the pet helps the team
export const FEED = { fullness: 45, happiness: 5 };
export const PLAY = { happiness: 25, bond: 8, mood: 6, favoriteMood: 4, energy: -4, cooldownMs: 20 * 60 * 1000 };
export const HAPPINESS_DECAY = 3;      // per hour
export const BOND_LEVELS = [[70, '最要好'], [30, '熟悉'], [0, '認識']];
export const PERK_EXTRA_SLOTS = 1;     // the 寵物友善 perk

const clamp = (value, low = 0, high = 100) => Math.min(high, Math.max(low, value));
const round = value => Math.round(value * 10) / 10;

// How many pets live in the office on a floor; the rest stay at the pet hotel (no effect, no hunger).
export function petCapacity(floor, perks = []) {
  return (floor?.pets ?? 1) + (perks.includes('pet') ? PERK_EXTRA_SLOTS : 0);
}

export const bondLevel = value => BOND_LEVELS.find(([at]) => value >= at)[1];
export const isContent = pet => pet.fullness >= CONTENT_AT && pet.happiness >= CONTENT_AT;
export const isStarving = pet => pet.fullness <= 0;

export function petState(pet) {
  if (isStarving(pet)) return { key: 'starving', label: '餓壞了', tone: 'bad' };
  if (pet.fullness < CONTENT_AT) return { key: 'hungry', label: '肚子餓', tone: 'bad' };
  if (pet.happiness < CONTENT_AT) return { key: 'bored', label: '悶悶不樂', tone: 'bad' };
  if (pet.happiness >= 75 && pet.fullness >= 60) return { key: 'happy', label: '很開心', tone: 'good' };
  return { key: 'ok', label: '還不錯', tone: 'neutral' };
}

// The member this pet likes most, or null when nobody has played with it yet.
export function bestFriend(pet) {
  let best = null;
  for (const [id, value] of Object.entries(pet.bond || {})) if (value > 0 && (!best || value > pet.bond[best])) best = id;
  return best;
}

// Pets living in the office (the first `capacity` in adoption order).
export const residentPets = (pets = [], capacity = 1) => pets.slice(0, capacity);

// What the resident pets add to the hourly rates: content pets add their species effect, starving ones cost mood.
export function petRates(pets = [], capacity = 1) {
  const out = { mood: 0, energy: 0, decay: 0 };
  for (const pet of residentPets(pets, capacity)) {
    const kind = speciesById[pet.species];
    if (!kind) continue;
    if (isStarving(pet)) { out.mood -= 1; continue; }
    if (!isContent(pet)) continue;
    out.mood += kind.mood || 0; out.energy += kind.energy || 0; out.decay += kind.decay || 0;
  }
  return out;
}

// A content pet's best friend gets +1 mood per hour on top of the team rate.
export function friendBonus(pets = [], capacity = 1) {
  const bonus = {};
  for (const pet of residentPets(pets, capacity)) {
    const friend = bestFriend(pet);
    if (friend && isContent(pet) && pet.bond[friend] >= 30) bonus[friend] = (bonus[friend] || 0) + 1;
  }
  return bonus;
}

// Hunger and boredom over time, for resident pets only.
export function agePets(pets = [], capacity = 1, hours = 0) {
  if (!(hours > 0)) return pets;
  const used = Math.min(hours, 72);
  return pets.map((pet, index) => {
    if (index >= capacity) return pet;
    const kind = speciesById[pet.species];
    return { ...pet, fullness: round(clamp(pet.fullness - (kind?.hunger ?? 5) * used)), happiness: round(clamp(pet.happiness - HAPPINESS_DECAY * used)) };
  });
}

export function playEffect(pet, member) {
  const kind = speciesById[pet.species];
  const favorite = petFavorites[member] === kind?.kind;
  return {
    favorite,
    bond: Math.round(PLAY.bond * (kind?.bond ?? 1)),
    mood: PLAY.mood + (favorite ? PLAY.favoriteMood : 0),
    energy: PLAY.energy,
    happiness: PLAY.happiness
  };
}

export function cleanName(value) {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim();
  return [...name].slice(0, PET_LIMITS.name).join('');
}
