/**
 * ردیاب نسل (generation) بخش‌های dirty در همگام‌سازی push.
 * اگر کاربر هنگام درخواست شبکه همان بخش را دوباره تغییر دهد، نسل آن بخش افزایش می‌یابد
 * تا push فعلی آن را از dirtySections پاک نکند و تغییر تازه در push بعدی ارسال شود.
 */

const generations = new Map();
const activeSnaps = new Set();
let attachedStore = null;
let silentDepth = 0;

function sectionPrint(val) {
  if (val === undefined) return 'undef';
  try {
    return JSON.stringify(val);
  } catch {
    return `unserializable:${Math.random()}`;
  }
}

function readSectionPrint(store, sec) {
  const st = store.getState();
  return sectionPrint(sec === '*' ? st : st?.[sec]);
}

function ensureSubscribed(store) {
  if (attachedStore === store || typeof store?.subscribe !== 'function') return;
  attachedStore = store;
  store.subscribe(() => {
    if (silentDepth > 0 || activeSnaps.size === 0) return;
    for (const snap of activeSnaps) {
      for (const [sec, prevPrint] of snap.sentPrints.entries()) {
        const curPrint = readSectionPrint(store, sec);
        if (curPrint !== prevPrint) {
          generations.set(sec, (generations.get(sec) || 0) + 1);
          snap.sentPrints.set(sec, curPrint);
        }
      }
    }
  });
}

export function beginPush(store, pushedDirty = [], repos = {}) {
  ensureSubscribed(store);
  const sentGens = new Map();
  const sentPrints = new Map();
  for (const sec of pushedDirty) {
    if (!sec || typeof sec !== 'string') continue;
    if (sentGens.has(sec)) continue;
    sentGens.set(sec, generations.get(sec) || 0);
    sentPrints.set(sec, readSectionPrint(store, sec));
  }
  const sentRepoVersions = {
    crm: repos?.crm ? Number(repos.crm.version || 0) : null,
    acc: repos?.acc ? Number(repos.acc.version || 0) : null,
    ordersMeta: repos?.ordersMeta ? Number(repos.ordersMeta.version || 0) : null,
  };
  const snap = { store, sentGens, sentPrints, sentRepoVersions };
  activeSnaps.add(snap);
  return snap;
}

export function runSilent(fn) {
  silentDepth += 1;
  try {
    return fn();
  } finally {
    silentDepth -= 1;
    // Refresh fingerprints for sections that have NOT been mutated by the user mid-flight
    for (const snap of activeSnaps) {
      for (const [sec, sentGen] of snap.sentGens.entries()) {
        if ((generations.get(sec) || 0) === sentGen) {
          snap.sentPrints.set(sec, readSectionPrint(snap.store, sec));
        }
      }
    }
  }
}

export function getClearableSections(snap, extraSections = [], skipSet = null) {
  const out = [];
  const seen = new Set();
  const all = [...snap.sentGens.keys(), ...extraSections];
  for (const sec of all) {
    if (!sec || typeof sec !== 'string' || seen.has(sec)) continue;
    seen.add(sec);
    if (skipSet && skipSet.has(sec)) continue;
    if (snap.sentGens.has(sec)) {
      const sentGen = snap.sentGens.get(sec);
      const curGen = generations.get(sec) || 0;
      if (curGen !== sentGen) continue;
      // Guard against mutations that updated state without notifying subscribers
      const curPrint = readSectionPrint(snap.store, sec);
      if (curPrint !== snap.sentPrints.get(sec)) {
        generations.set(sec, curGen + 1);
        continue;
      }
    }
    out.push(sec);
  }
  return out;
}

export function commitPush(snap, pushedDirty, repos = {}, wm = {}, options = {}) {
  const skipClear = new Set(Array.isArray(options?.skipSections) || options?.skipSections instanceof Set ? options.skipSections : []);
  const checks = [
    ['crm', 'crmData'],
    ['acc', 'accData'],
    ['ordersMeta', 'ordersMeta'],
  ];
  for (const [k, sec] of checks) {
    const repo = repos?.[k];
    const sentV = snap?.sentRepoVersions?.[k];
    if (repo && sentV !== null && sentV !== undefined) {
      if (Number(repo.version || 0) === sentV) wm[k] = sentV;
      else skipClear.add(sec);
    }
  }
  const clearable = getClearableSections(snap, pushedDirty, skipClear);
  if (clearable.length) snap.store.clearDirtySections?.(clearable);
  return clearable;
}

export function endPush(snap) {
  if (snap) activeSnaps.delete(snap);
}
