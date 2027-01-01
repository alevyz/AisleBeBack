import { firebaseConfig, logoKey } from "./config.js?v=38";
import { TYPES, guessType } from "./types.js?v=38";

// Change this list to add or remove stores. They always show alphabetically.
// Each store's web address is used to look up its logo. A name ending in .png is a
// logo saved next to this file instead.
const STORE_SITES = {
  "Berkeley Bowl": "berkeleybowl.com",
  "Farmers Market": "grand-lake.png",
  "Safeway": "safeway.com",
  "Trader Joe's": "traderjoes.com",
  "Whole Foods": "wholefoodsmarket.com",
};
const STORES = Object.keys(STORE_SITES).sort();

// Stores that were renamed, so anything saved under the old name still counts.
const RENAMED = { "Grand Lake": "Farmers Market" };
const storeNow = (name) => RENAMED[name] || String(name || "");
// Bought from on purpose, so an item only belongs here when its box is ticked, and it
// only counts here when no other store is ticked.
const ON_PURPOSE = "Farmers Market";

// From most visited to least. Used until the history has enough runs to tell.
const USUAL_ORDER = ["Whole Foods", "Safeway", "Berkeley Bowl", "Farmers Market", "Trader Joe's"];
const ENOUGH_RUNS = 10;
const storesNow = (list) => (Array.isArray(list) ? [...new Set(list.map(storeNow))] : []);

const FIREBASE = "https://www.gstatic.com/firebasejs/13.5.1";
const $ = (id) => document.getElementById(id);

let items = [];        // every item, needed or not
let store = "All";     // the selected store tab
let typeShown = "";     // the product type being shown, or "" for all
const openTypes = new Set(); // the groups unfolded in Our usuals
let view = "list";     // "list", "history" or "nope"
let history = [];      // past grocery runs, newest first
let historyLoaded = false;
let nopes = [];        // things not to buy
let nopesLoaded = false;
const problems = {};   // messages about parts that can't be saved
let db = null;         // where items are saved (this phone, or shared)
let loaded = false;

/* ---------- Saving: practice mode (this phone only) ---------- */

function localDatabase() {
  const KEY = "groceries-practice";
  const LOG = "groceries-practice-history";
  const read = () => {
    try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
  };
  const readLog = () => {
    try { return JSON.parse(localStorage.getItem(LOG)) || []; } catch { return []; }
  };
  const writeLog = (list) => {
    try { localStorage.setItem(LOG, JSON.stringify(list)); } catch {}
    receiveHistory(list);
  };
  const NOPES = "groceries-practice-nopes";
  const readNopes = () => {
    try { return JSON.parse(localStorage.getItem(NOPES)) || []; } catch { return []; }
  };
  const writeNopes = (list) => {
    try {
      localStorage.setItem(NOPES, JSON.stringify(list));
    } catch {
      toast("This phone has no room for more photos. The change wasn't saved.");
      return;
    }
    receiveNopes(list);
  };
  const write = (list) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
      toast("This phone has no room for more photos. The change wasn't saved.");
      return;
    }
    receive(list);
  };
  return {
    start: () => { receiveNopes(readNopes()); receive(read()); receiveHistory(readLog()); },
    nopes: {
      put: (id, data) => writeNopes([...readNopes().filter((n) => n.id !== id), { id, ...data }]),
      update: (id, changes) => writeNopes(readNopes().map((n) => (n.id === id ? { ...n, ...changes } : n))),
      remove: (id) => writeNopes(readNopes().filter((n) => n.id !== id)),
    },
    openHistory: () => receiveHistory(readLog()),
    log: {
      put: (id, data) => writeLog([...readLog().filter((e) => e.id !== id), { id, ...data }]),
      update: (id, changes) => writeLog(readLog().map((e) => (e.id === id ? { ...e, ...changes } : e))),
      remove: (id) => writeLog(readLog().filter((e) => e.id !== id)),
    },
    newId: () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    put: (id, data) => write([...read().filter((i) => i.id !== id), { id, ...data }]),
    update: (id, changes) => write(read().map((i) => (i.id === id ? { ...i, ...changes } : i))),
    remove: (id) => write(read().filter((i) => i.id !== id)),
  };
}

/* ---------- Saving: shared list (Firebase) ---------- */

async function startShared() {
  const [{ initializeApp }, auth, fs] = await Promise.all([
    import(`${FIREBASE}/firebase-app.js`),
    import(`${FIREBASE}/firebase-auth.js`),
    import(`${FIREBASE}/firebase-firestore.js`),
  ]);
  const app = initializeApp(firebaseConfig);
  const session = auth.getAuth(app);
  // Keeps a copy on the phone, so the list still opens with no signal.
  const cloud = fs.initializeFirestore(app, {
    localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
  });
  const list = fs.collection(cloud, "items");
  const log = fs.collection(cloud, "history");
  const nopeList = fs.collection(cloud, "nopes");
  const failed = (error) => toast(explain(error));
  const partFailed = (part, name) => (error) => {
    problems[part] = error && error.code === "permission-denied"
      ? `${name} isn't being saved yet. Update your Firebase rules to turn it on.`
      : explain(error);
    showProblems();
  };
  const logFailed = partFailed("history", "Your grocery history");
  const nopeFailed = partFailed("nopes", "Your Nope list");
  let stop = null;
  let stopHistory = null;
  let stopNopes = null;

  db = {
    openHistory: () => {
      if (stopHistory) return;
      stopHistory = fs.onSnapshot(fs.query(log, fs.orderBy("at", "desc"), fs.limit(500)), (snapshot) => {
        receiveHistory(snapshot.docs.map((d) => ({ ...d.data(), id: d.id })));
      }, (error) => { stopHistory = null; historyLoaded = true; logFailed(error); render(); });
    },
    log: {
      put: (id, data) => { fs.setDoc(fs.doc(log, id), data).catch(logFailed); },
      update: (id, changes) => { fs.updateDoc(fs.doc(log, id), changes).catch(logFailed); },
      remove: (id) => { fs.deleteDoc(fs.doc(log, id)).catch(logFailed); },
    },
    nopes: {
      put: (id, data) => { fs.setDoc(fs.doc(nopeList, id), data).catch(nopeFailed); },
      update: (id, changes) => { fs.updateDoc(fs.doc(nopeList, id), changes).catch(nopeFailed); },
      remove: (id) => { fs.deleteDoc(fs.doc(nopeList, id)).catch(nopeFailed); },
    },
    newId: () => fs.doc(list).id,
    put: (id, data) => { fs.setDoc(fs.doc(list, id), data).catch(failed); },
    update: (id, changes) => { fs.updateDoc(fs.doc(list, id), changes).catch(failed); },
    remove: (id) => { fs.deleteDoc(fs.doc(list, id)).catch(failed); },
  };

  auth.onAuthStateChanged(session, (user) => {
    if (stop) { stop(); stop = null; }
    if (stopNopes) { stopNopes(); stopNopes = null; }
    $("signin").hidden = Boolean(user);
    $("app").hidden = !user;
    $("signout").hidden = !user;
    if (!user) return;
    render();
    db.openHistory();
    stop = fs.onSnapshot(list, (snapshot) => {
      showProblems();
      receive(snapshot.docs.map((d) => ({ ...d.data(), id: d.id })));
    }, (error) => notice(explain(error)));
    stopNopes = fs.onSnapshot(nopeList, (snapshot) => {
      receiveNopes(snapshot.docs.map((d) => ({ ...d.data(), id: d.id })));
    }, (error) => { nopesLoaded = true; nopeFailed(error); render(); });
  });

  $("signin-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector("button");
    $("signin-error").textContent = "";
    button.disabled = true;
    try {
      await auth.signInWithEmailAndPassword(session, form.email.value.trim(), form.password.value);
      form.reset();
    } catch (error) {
      $("signin-error").textContent = explain(error);
    }
    button.disabled = false;
  });

  $("signout").addEventListener("click", async () => {
    if (!confirm("Sign out on this phone?")) return;
    if (stop) { stop(); stop = null; }
    if (stopHistory) { stopHistory(); stopHistory = null; }
    if (stopNopes) { stopNopes(); stopNopes = null; }
    await auth.signOut(session);
    // Remove the copy of the list kept on this phone.
    try { await fs.terminate(cloud); await fs.clearIndexedDbPersistence(cloud); } catch {}
    location.reload();
  });
}

function explain(error) {
  switch (error && error.code) {
    case "permission-denied":
      return "This account can't open the list. Check the user IDs in your Firebase rules.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "That email and password don't match. Check both and try again.";
    case "auth/too-many-requests":
      return "Too many tries. Wait a few minutes, then sign in again.";
    case "auth/network-request-failed":
      return "No connection. Check your signal, then try again.";
    default:
      return `Something went wrong (${(error && error.code) || "unknown error"}). Try again.`;
  }
}

/* ---------- Showing the list ---------- */

function receive(list) {
  items = list.map((i) => ({
    id: i.id,
    name: String(i.name || "Unnamed item"),
    note: String(i.note || ""),
    qty: Math.max(1, Number(i.qty) || 1),
    stores: storesNow(i.stores),
    type: TYPES.includes(i.type) ? i.type : "", // "" until someone picks one; see typeOf
    needed: Boolean(i.needed),
    cart: Boolean(i.cart) && !i.needed,   // picked up, but not checked out yet
    gotAt: Number(i.gotAt) || 0,          // when it was last picked up, checked out or removed
    gotStore: storeNow(i.gotStore),   // and at which store ("" until it's known)
    gotBy: String(i.gotBy || ""),         // and on which phone
    photo: typeof i.photo === "string" && i.photo.startsWith("data:image/") ? i.photo : "",
  }));
  loaded = true;
  render();
}

// The type someone picked, or a guess from the name.
const typeOf = (item) => item.type || guessType(item.name);

// An item with no stores ticked can come from any of them, except the one bought from on purpose.
const soldAt = (item, name) => (item.stores.length ? item.stores.includes(name) : name !== ON_PURPOSE);
const atStore = (item, name) => name === "All" || soldAt(item, name);
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function fillPhoto(box, name, photo) {
  box.replaceChildren();
  if (photo) {
    const img = element("img");
    img.src = photo;
    img.alt = "";
    box.append(img);
  } else {
    box.textContent = (name.trim()[0] || "?").toUpperCase();
    box.setAttribute("aria-hidden", "true");
  }
}

// Shows a store's logo, or its name if there's no logo to show.
const noLogo = new Set();
function storeLabel(name) {
  const site = STORE_SITES[name];
  const ours = site?.endsWith(".png");
  if (!site || (!logoKey && !ours) || noLogo.has(name)) return element("span", "store-name", name);
  const img = element("img", "logo");
  img.alt = name;
  img.src = ours ? site : `https://img.logo.dev/${site}?token=${encodeURIComponent(logoKey)}&size=64&retina=true&format=webp&fallback=404`;
  img.onerror = () => {
    noLogo.add(name);
    img.replaceWith(element("span", "store-name", name));
  };
  return img;
}

/* ---------- Which store each needed item counts at ---------- */

// The stores, most visited first.
function byVisits() {
  const rank = (name) => (USUAL_ORDER.indexOf(name) + 1 || USUAL_ORDER.length + 1);
  const visits = new Map();
  const runs = history.filter((run) => STORES.includes(run.store));
  if (runs.length >= ENOUGH_RUNS) for (const run of runs) visits.set(run.store, (visits.get(run.store) || 0) + 1);
  return [...STORES].sort((a, b) => (visits.get(b) || 0) - (visits.get(a) || 0) || rank(a) - rank(b));
}

// Counts every needed item at one store:
// 1. The most visited store gets everything it sells.
// 2. Stores with an open cart come next, so the list doesn't shift while you shop.
// 3. The rest goes to the fewest stores that sell it all. Ties go to the most visited.
function countStores() {
  const counted = new Map();
  const order = byVisits().filter((name) => name !== ON_PURPOSE);
  const take = (names, list) => list.filter((item) => {
    const name = names.find((n) => soldAt(item, n));
    if (name) counted.set(item.id, name);
    return !name;
  });
  let left = items.filter((i) => i.needed);
  left = take(order.slice(0, 1), left);
  left = take(order.filter((name) => inCart().some((i) => i.gotStore === name)), left);
  const coverable = left.filter((i) => order.some((name) => soldAt(i, name)));
  if (coverable.length) {
    // Tries every group of stores. Lower bits are more visited stores, so for groups of
    // one size, the smaller number is the group with the more visited stores.
    let best = null;
    for (let group = 1; group < 2 ** order.length; group += 1) {
      const names = order.filter((_, n) => group & (1 << n));
      if (best && names.length >= best.length) continue;
      if (coverable.every((i) => names.some((name) => soldAt(i, name)))) best = names;
    }
    left = take(best, left);
  }
  for (const item of left) counted.set(item.id, item.stores.find((name) => STORES.includes(name)) || "");
  return counted;
}
let countedAt = new Map();

/* ---------- Got it and Need it ---------- */

const HOUR = 60 * 60 * 1000;

// Tells this phone's picks apart from the other phone's.
const PHONE = (() => {
  const fresh = Math.random().toString(36).slice(2, 10);
  try {
    const saved = localStorage.getItem("groceries-phone");
    if (saved) return saved;
    localStorage.setItem("groceries-phone", fresh);
  } catch {}
  return fresh;
})();

const inCart = () => items.filter((i) => i.cart);

const storesForAll = (list) => STORES.filter((name) => list.every((i) => soldAt(i, name)));

// The stores to offer for a cart: those that sell everything in it. If no store
// does, those that sell at least one thing in it.
function storeOptions(list) {
  const all = storesForAll(list);
  const some = STORES.filter((name) => list.some((i) => soldAt(i, name)));
  return all.length ? all : some.length ? some : STORES;
}

// Where this phone is shopping: the store of its latest pick that isn't checked out.
const shoppingAt = () => inCart().filter((i) => i.gotBy === PHONE && i.gotStore)
  .sort((a, b) => b.gotAt - a.gotAt)[0]?.gotStore || "";

// "Got it" puts an item in a store's cart. Nothing goes in the history until check out.
// On the All tab the store may not be known yet. Those items wait in a cart of their
// own, one per phone, until a store is chosen or only one store is possible.
function gotIt(item) {
  const waiting = inCart().filter((i) => !i.gotStore && i.gotBy === PHONE);
  const possible = STORES.filter((name) => soldAt(item, name));
  const here = shoppingAt();
  const together = storesForAll([...waiting, item]);
  const from = store !== "All" ? store
    : possible.includes(here) ? here
    : possible.length === 1 ? possible[0]
    : together.length === 1 ? together[0] : "";
  const joining = from && waiting.every((i) => soldAt(i, from)) ? waiting : [];
  db.update(item.id, { needed: false, cart: true, gotAt: Date.now(), gotStore: from, gotBy: PHONE });
  for (const other of joining) db.update(other.id, { gotStore: from });
  toast(`${item.name} is in the ${from ? `${from} ` : ""}cart`, () => {
    db.update(item.id, { needed: true, cart: false, gotAt: item.gotAt, gotStore: item.gotStore, gotBy: item.gotBy });
    for (const other of joining) db.update(other.id, { gotStore: "" });
  });
}

function putBack(item) {
  db.update(item.id, { needed: true, cart: false });
  toast(`${item.name} moved to needed`, () => db.update(item.id, { needed: false, cart: true }));
}

// Takes an item off Needed without buying it, so nothing goes in the history.
function removeIt(item) {
  db.update(item.id, { needed: false, gotAt: Date.now(), gotStore: "" });
  toast(`${item.name} removed from needed`, () => {
    db.update(item.id, { needed: true, gotAt: item.gotAt, gotStore: item.gotStore });
  });
}

// The quantity is kept for an hour after check out or Remove. After that it starts at 1.
function needIt(item, more = {}) {
  const recent = Date.now() - item.gotAt < HOUR;
  db.update(item.id, { needed: true, cart: false, qty: recent ? item.qty : 1, ...more });
  toast(`${item.name} moved to needed`, () => {
    db.update(item.id, { needed: false, cart: false, qty: item.qty, stores: item.stores });
  });
}

/* ---------- Check out ---------- */

const fillStores = (select, chosen, blank) => select.replaceChildren(
  ...(blank ? [new Option(blank, "")] : []),
  ...STORES.map((name) => new Option(name, name)),
  ...(chosen && !STORES.includes(chosen) ? [new Option(chosen, chosen)] : []),
);

const countOf = (list) => `${list.length} ${list.length === 1 ? "item" : "items"}`;

// One button per store that a cart could be from.
const storeButtons = (list, choose) => storeOptions(list).map((name) => {
  const button = element("button", "store-option");
  button.type = "button";
  const label = storeLabel(name);
  if (label.tagName === "IMG") { label.alt = ""; button.append(label); }
  button.append(element("span", "", name));
  button.onclick = () => choose(name);
  return button;
});

const optionsHint = (list) => (storesForAll(list).length ? "" : "No single store is ticked for all of these.");

function chooseStore(list, name) {
  for (const item of list) db.update(item.id, { gotStore: name });
  toast(`${countOf(list)} moved to the ${name} cart`, () => {
    for (const item of list) db.update(item.id, { gotStore: "" });
  });
}

function askWhere(list) {
  const options = storeOptions(list);
  if (options.length === 1) { checkOut(list, options[0]); return; }
  $("which-hint").textContent = optionsHint(list) || `Tap a store to log ${countOf(list)}.`;
  $("which-stores").replaceChildren(...storeButtons(list, (name) => { $("which").close(); checkOut(list, name); }));
  $("which").showModal();
}
$("which-cancel").onclick = () => $("which").close();

// Logs one cart as a run, then moves its items to Our usuals. Other carts stay open.
function checkOut(list, from) {
  const at = Date.now();
  const id = db.newId();
  db.log.put(id, { store: from, at, items: list.map((i) => ({ itemId: i.id, name: i.name, qty: i.qty })) });
  for (const item of list) db.update(item.id, { needed: false, cart: false, gotAt: at });
  toast(`${countOf(list)} logged to ${from}`, () => {
    db.log.remove(id);
    for (const item of list) {
      db.update(item.id, { needed: false, cart: true, gotAt: item.gotAt, gotStore: item.gotStore, gotBy: item.gotBy });
    }
  });
}

// Every open cart: this phone's undecided one, the other phone's, then one per store.
function openCarts() {
  const carts = new Map();
  for (const item of inCart()) {
    const key = item.gotStore ? `3${item.gotStore}` : !item.gotBy || item.gotBy === PHONE ? "1" : `2${item.gotBy}`;
    if (!carts.has(key)) carts.set(key, { key, store: item.gotStore, list: [] });
    carts.get(key).list.push(item);
  }
  return [...carts.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function cartSection({ key, store: from, list }, search) {
  const shown = list.filter((i) => i.name.toLowerCase().includes(search) && isShown(i));
  if (!shown.length) return null;
  const section = element("section", "cart");
  section.dataset.cart = from;
  const head = element("div", "section-head");
  const title = element("h2");
  if (from) {
    const label = storeLabel(from);
    if (label.tagName === "IMG") { label.alt = ""; title.append(label); }
  }
  title.append(from ? `${from} cart` : key === "1" ? "In the cart" : "In the other phone's cart", " ", element("span", "total", list.length));
  const button = element("button", "primary checkout", "Check out");
  button.type = "button";
  if (from) button.setAttribute("aria-label", `Check out ${from}`);
  button.onclick = () => (from ? checkOut(list, from) : askWhere(list));
  head.append(title, button);
  section.append(head);
  if (shown.length < list.length) section.append(element("p", "hint", `Showing ${shown.length} of ${list.length}. Check out logs all ${list.length}.`));
  if (!from) {
    const options = element("div", "store-options");
    options.setAttribute("role", "group");
    options.setAttribute("aria-label", "Which store?");
    options.append(...storeButtons(list, (name) => chooseStore(list, name)));
    section.append(element("p", "hint", `Which store? ${optionsHint(list)}`.trim()), options);
  }
  const rows = element("ul");
  rows.append(...shown.sort((a, b) => a.name.localeCompare(b.name)).map((i) => row(i)));
  section.append(rows);
  return section;
}

/* ---------- History ---------- */

const oneLine = (l) => ({
  itemId: String(l.itemId || ""), name: String(l.name || "Unnamed item"), qty: Math.max(1, Number(l.qty) || 1),
});

// A run is saved as one record. Runs from before check out existed were saved one
// item at a time, so those are grouped by store until an hour passes without one.
function receiveHistory(list) {
  const runs = [];
  const latest = new Map();
  for (const doc of [...list].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))) {
    const at = Number(doc.at) || 0;
    const from = storeNow(doc.store);
    if (Array.isArray(doc.items)) {
      runs.push({ key: doc.id, docs: [doc], store: from, at, lines: doc.items.map(oneLine) });
      continue;
    }
    let run = latest.get(from);
    if (!run || run.earliest - at > HOUR) {
      run = { key: doc.id, docs: [], store: from, at, lines: [] };
      latest.set(from, run);
      runs.push(run);
    }
    run.earliest = at;
    run.docs.push(doc);
    const line = oneLine(doc);
    const double = run.lines.find((l) => (line.itemId ? l.itemId === line.itemId : l.name === line.name));
    if (double) double.qty += line.qty; else run.lines.push(line);
  }
  history = runs;
  historyLoaded = true;
  render(); // past runs also decide which store is visited most
}

function dayAndTime(at) {
  const date = new Date(at);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const day = date.toDateString() === today.toDateString() ? "Today"
    : date.toDateString() === yesterday.toDateString() ? "Yesterday"
    : date.toLocaleDateString("en-US", {
      weekday: "short", month: "short", day: "numeric",
      ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
    });
  return `${day}, ${date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

const openRuns = new Set(); // the runs that are expanded; all start collapsed

const photoOf = (line) => (items.find((i) => i.id === line.itemId) || items.find((i) => same(i.name, line.name))
  || nopes.find((n) => same(n.name, line.name)))?.photo || "";

// Ignores capitals and accents, so "creme" finds "Crème".
const plain = (text) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// found holds the items that match a search. They show even while the run is collapsed.
function runCard(run, found = []) {
  const isOpen = openRuns.has(run.key);
  const card = element("section", "visit");
  const head = element("button", "visit-head");
  head.type = "button";
  head.setAttribute("aria-expanded", String(isOpen));
  if (run.store) {
    const label = storeLabel(run.store);
    if (label.tagName === "IMG") { label.alt = ""; head.append(label); }
  }
  const words = element("span", "words");
  words.append(element("span", "name", run.store || "Store not chosen"), element("span", "detail", dayAndTime(run.at)));
  head.append(words);
  head.insertAdjacentHTML("beforeend", '<svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>');
  head.onclick = () => {
    if (isOpen) openRuns.delete(run.key); else openRuns.add(run.key);
    renderHistory();
    document.querySelector(`[data-run="${CSS.escape(run.key)}"] .visit-head`)?.focus({ preventScroll: true });
  };
  card.dataset.run = run.key;
  card.append(head);
  const lines = isOpen ? run.lines : found;
  if (!lines.length) return card;

  const list = element("ul");
  for (const line of [...lines].sort((a, b) => a.name.localeCompare(b.name))) {
    const li = element("li");
    const photo = element("span", "photo");
    fillPhoto(photo, line.name, photoOf(line));
    const qty = element("span", "qty", `× ${line.qty}`);
    qty.setAttribute("aria-label", `quantity ${line.qty}`);
    li.append(photo, element("span", "words", line.name), qty);
    list.append(li);
  }
  if (!isOpen) { card.append(list); return card; }
  const buttons = element("div", "visit-actions");
  const edit = element("button", "plain", "Edit");
  const drop = element("button", "plain danger", "Delete");
  edit.type = drop.type = "button";
  edit.onclick = () => openRun(run);
  drop.onclick = () => askToDrop(run);
  buttons.append(edit, drop);
  card.append(list, buttons);
  return card;
}

function renderHistory() {
  const typed = plain($("past-search").value.trim());
  const cards = [];
  for (const run of history) {
    const found = typed ? run.lines.filter((l) => plain(l.name).includes(typed)) : [];
    if (!typed || found.length || plain(run.store).includes(typed)) cards.push(runCard(run, found));
  }
  $("visits").replaceChildren(...cards);
  $("past-search").hidden = !history.length;
  $("history-empty").textContent = cards.length ? ""
    : history.length ? "No past purchases match."
    : !historyLoaded ? "Loading your history…"
    : "No grocery runs yet. Put items in the cart with Got it, then check out.";
}
$("past-search").addEventListener("input", () => { openRuns.clear(); renderHistory(); });
$("past-search").addEventListener("keydown", (event) => { if (event.key === "Enter") event.target.blur(); });

const savedDoc = ({ id, ...data }) => data;
const restoreRun = (run) => { for (const doc of run.docs) db.log.put(doc.id, savedDoc(doc)); };

let dropping = null;
function askToDrop(run) {
  dropping = run;
  const count = `${run.lines.length} ${run.lines.length === 1 ? "item" : "items"}`;
  $("drop-what").textContent = `${run.store || "Store not chosen"}, ${dayAndTime(run.at)}, ${count}. Your grocery list won't change.`;
  $("drop").showModal();
}
$("drop-go").onclick = () => {
  const run = dropping;
  for (const doc of run.docs) db.log.remove(doc.id);
  $("drop").close();
  toast("Run deleted", () => restoreRun(run));
};
$("drop-cancel").onclick = () => $("drop").close();

/* ---------- Editing a run ---------- */

let runEditing = null;
let runStart = "";

function addRunLine(line = { itemId: "", name: "", qty: 1 }) {
  const box = element("div", "run-line");
  box.dataset.itemId = line.itemId;
  box.dataset.name = line.name;
  const name = element("input");
  name.value = line.name;
  name.maxLength = 80;
  name.autocomplete = "off";
  name.placeholder = "Item name";
  name.setAttribute("aria-label", "Item name");
  name.setAttribute("list", "item-names");
  const label = () => name.value.trim() || "item";
  const qty = element("output", "", line.qty);
  const step = (text, by, words) => {
    const button = element("button", "", text);
    button.type = "button";
    button.setAttribute("aria-label", words);
    button.onclick = () => {
      qty.textContent = Math.min(99, Math.max(1, Number(qty.textContent) + by));
      less.disabled = qty.textContent === "1";
    };
    return button;
  };
  const less = step("−", -1, "One fewer");
  const more = step("+", 1, "One more");
  less.disabled = line.qty <= 1;
  const stepper = element("div", "stepper");
  stepper.append(less, qty, more);
  const away = element("button", "run-away", "×");
  away.type = "button";
  away.setAttribute("aria-label", `Take ${label()} off this run`);
  away.onclick = () => box.remove();
  box.append(name, stepper, away);
  $("run-lines").append(box);
  return name;
}

const runLines = () => [...$("run-lines").children].map((box) => ({
  box, name: box.querySelector("input").value.trim(), qty: Number(box.querySelector("output").textContent),
}));
const runState = () => JSON.stringify([$("run-form").elements.store.value, runLines().map((l) => [l.name, l.qty])]);

function openRun(run) {
  runEditing = run;
  const select = $("run-form").elements.store;
  fillStores(select, run.store, run.store ? "" : "Store not chosen");
  select.value = run.store;
  $("run-when").textContent = dayAndTime(run.at);
  $("run-error").textContent = "";
  $("item-names").replaceChildren(...items.map((i) => new Option(i.name)));
  $("run-lines").replaceChildren();
  for (const line of [...run.lines].sort((a, b) => a.name.localeCompare(b.name))) addRunLine(line);
  runStart = runState();
  $("run-editor").showModal();
}
$("run-add").onclick = () => addRunLine().focus();

$("run-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const run = runEditing;
  const lines = runLines().filter((l) => l.name).map(({ box, name, qty }) => ({
    // A renamed line points to the grocery item with that name, if there is one.
    itemId: same(name, box.dataset.name) ? box.dataset.itemId : items.find((i) => same(i.name, name))?.id || "",
    name, qty,
  }));
  if (!lines.length) { $("run-error").textContent = "Add at least one item, or delete the run instead."; return; }
  const [first, ...rest] = run.docs;
  db.log.put(first.id, { store: event.target.elements.store.value, at: run.at, items: lines });
  for (const doc of rest) db.log.remove(doc.id);
  openRuns.add(first.id);
  $("run-editor").close();
  toast("Run saved", () => restoreRun(run));
});
$("run-cancel").onclick = () => $("run-editor").close();

function leaveRun() {
  if (runState() === runStart) { $("run-editor").close(); return; }
  askUnsaved("Save changes to this run?", () => $("run-form").requestSubmit(), () => $("run-editor").close());
}

/* ---------- Nope ---------- */

function receiveNopes(list) {
  nopes = list.map((n) => ({
    id: n.id,
    name: String(n.name || "Unnamed"),
    reason: String(n.reason || ""),
    note: String(n.groceryNote || ""),
    photo: typeof n.photo === "string" && n.photo.startsWith("data:image/") ? n.photo : "",
    stores: storesNow(n.stores),
    type: TYPES.includes(n.type) ? n.type : "",
    at: Number(n.at) || 0,
  })).sort((a, b) => a.name.localeCompare(b.name));
  nopesLoaded = true;
  if (view === "nope") render();
}

// Ignores capitals, accents, punctuation and a final "s", so "Mango Salsas" matches "mango salsa".
const plainWords = (text) => text.normalize("NFD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase()
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((word) => (word.length > 3 ? word.replace(/s$/, "") : word)).join(" ");

// Matches the nope itself, or a longer name that contains it ("Mango salsa large").
function findNope(name) {
  const typed = ` ${plainWords(name)} `;
  return nopes.find((n) => plainWords(n.name) && typed.includes(` ${plainWords(n.name)} `));
}

const nopeData = (n) => ({
  name: n.name, reason: n.reason, photo: n.photo, stores: n.stores, type: n.type || "", groceryNote: n.note, at: n.at || Date.now(),
});

// Photos, notes, stores and types follow an item everywhere. When both lists hold a copy,
// the first one wins and the second fills in whatever is missing.
const keepDetails = (first, second) => ({
  photo: first.photo || second?.photo || "",
  note: first.note || second?.note || "",
  stores: first.stores.length ? first.stores : second?.stores || [],
  type: first.type || second?.type || "",
});

// Shows the reason, then asks which grocery list the nope should go back to.
let returning = null;
function askToReturn(nope) {
  returning = nope;
  $("return-title").textContent = `Where should ${nope.name} go?`;
  $("return-reason").textContent = nope.reason ? `You marked it as a Nope. Reason: ${nope.reason}` : "You marked it as a Nope.";
  $("return").showModal();
}
function returnNope(needed) {
  const nope = returning;
  const existing = items.find((i) => same(i.name, nope.name));
  const { id, ...before } = existing || { id: db.newId() };
  if (existing) {
    const fresh = needed && !existing.needed ? { qty: 1 } : {};
    db.update(id, { ...keepDetails(existing, nope), needed, cart: false, ...fresh });
  } else {
    db.put(id, { name: nope.name, ...keepDetails(nope), qty: 1, needed });
  }
  db.nopes.remove(nope.id);
  $("return").close();
  toast(`${nope.name} moved to ${needed ? "needed" : "Our usuals"}`, () => {
    if (existing) db.put(id, before); else db.remove(id);
    db.nopes.put(nope.id, nopeData(nope));
  });
}
$("return-needed").onclick = () => returnNope(true);
$("return-other").onclick = () => returnNope(false);
$("return-stop").onclick = () => $("return").close();

const RETURN_LABEL = "Un-nope";

function nopeRow(nope) {
  const li = element("li");
  li.dataset.id = nope.id;
  const open = element("button", "open");
  open.type = "button";
  open.dataset.key = "open";
  open.setAttribute("aria-label", `Edit ${nope.name}${nope.reason ? `, ${nope.reason}` : ""}`);
  const photo = element("span", "photo");
  fillPhoto(photo, nope.name, nope.photo);
  const words = element("span", "words");
  words.append(element("span", "name", nope.name));
  if (nope.reason) words.append(element("span", "detail", nope.reason));
  if (nope.stores.length) {
    const where = element("span", "detail where");
    where.append(...[...nope.stores].sort().map(storeLabel));
    words.append(where);
  }
  open.append(photo, words);
  open.onclick = () => openEditor(nope, "nope");
  const back = element("button", "toggle", RETURN_LABEL);
  back.dataset.key = "toggle";
  back.setAttribute("aria-label", `${RETURN_LABEL}: ${nope.name}, move back to groceries`);
  back.onclick = () => askToReturn(nope);
  li.append(open, back);
  return li;
}

function renderNopes() {
  $("nopes").replaceChildren(...nopes.map(nopeRow));
  $("nope-empty").textContent = nopes.length ? ""
    : !nopesLoaded ? "Loading your list…"
    : "Nothing here yet. Tap Add to Nope, or open a grocery item and tap Nope.";
}

$("nope-add").onclick = () => openEditor({ id: "", name: "", reason: "", note: "", photo: "", stores: [] }, "nope");

// Asks first, then takes the item off the grocery list and adds it to Nope.
let moving = null;
function askToMove(item, edits, reason = "") {
  const already = nopes.find((n) => same(n.name, edits.name));
  moving = { item, edits, already };
  $("move-title").textContent = `Move ${edits.name} to Nope?`;
  $("move-form").elements.reason.value = reason || already?.reason || "";
  $("move").showModal();
}
$("move-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const { item, edits, already } = moving;
  const { id, ...data } = items.find((i) => i.id === item.id) || item;
  const nopeId = already ? already.id : db.newId(); // never two nopes with one name
  db.nopes.put(nopeId, nopeData({
    name: edits.name, reason: event.target.elements.reason.value.trim(), ...keepDetails(edits, already),
  }));
  db.remove(id);
  $("move").close();
  if ($("editor").open) $("editor").close();
  toast(`${edits.name} moved to Nope`, () => {
    db.put(id, data);
    if (already) db.nopes.put(nopeId, nopeData(already)); else db.nopes.remove(nopeId);
  });
});
$("move-cancel").onclick = () => $("move").close();

// Warns before a nope goes on the grocery list.
let addAnyway = null;
function warnAbout(nope, add) {
  addAnyway = add;
  $("warn-title").textContent = `${nope.name} is a Nope`;
  $("warn-reason").textContent = nope.reason ? `Reason: ${nope.reason}` : "You marked this as something to avoid.";
  $("warn").showModal();
}
$("warn-stop").onclick = () => { $("warn").close(); $("add-name").value = ""; render(); };
$("warn-add").onclick = () => { $("warn").close(); addAnyway(); };

// also: the item counts at another store, but this one sells it too.
function row(item, also = false) {
  const li = element("li");
  li.dataset.id = item.id;

  const open = element("button", "open");
  open.type = "button";
  open.dataset.key = "open";
  open.setAttribute("aria-label", `Edit ${item.name}`);
  const photo = element("span", "photo");
  fillPhoto(photo, item.name, item.photo);
  const words = element("span", "words");
  words.append(element("span", "name", item.name));
  if (item.note) words.append(element("span", "detail", item.note));
  if (item.needed && store === "All" && item.stores.length) {
    const where = element("span", "detail where");
    for (const name of [...item.stores].sort()) {
      const label = storeLabel(name);
      if (name !== countedAt.get(item.id)) label.classList.add("elsewhere");
      where.append(label);
    }
    words.append(where);
  }
  if (also) {
    const name = countedAt.get(item.id);
    const where = element("span", "detail where");
    const label = storeLabel(name);
    where.append(label);
    if (label.tagName === "IMG") { label.alt = ""; where.append(name); }
    words.append(where);
  }
  open.append(photo, words);
  open.onclick = () => openEditor(item);

  const controls = element("div", "controls");
  const [action, act] = item.needed ? ["Got it", gotIt] : item.cart ? ["Put back", putBack] : ["Need it", needIt];
  const toggle = element("button", "toggle", action);
  toggle.dataset.key = "toggle";
  toggle.setAttribute("aria-label", `${action}: ${item.name}`);
  toggle.onclick = () => act(item);
  if (item.cart) {
    const qty = element("span", "qty", `× ${item.qty}`);
    qty.setAttribute("aria-label", `quantity ${item.qty}`);
    controls.append(qty);
  }
  controls.append(toggle);

  if (item.needed && !also) {
    const stepper = element("div", "stepper");
    const less = element("button", "", "−");
    less.dataset.key = "less";
    less.setAttribute("aria-label", `One fewer ${item.name}`);
    less.disabled = item.qty <= 1;
    less.onclick = () => db.update(item.id, { qty: item.qty - 1 });
    const more = element("button", "", "+");
    more.dataset.key = "more";
    more.setAttribute("aria-label", `One more ${item.name}`);
    more.disabled = item.qty >= 99;
    more.onclick = () => db.update(item.id, { qty: item.qty + 1 });
    stepper.append(less, element("output", "", item.qty), more);
    controls.append(stepper);
  }
  li.append(open, controls);
  if (item.needed && !also) {
    const remove = element("button", "remove", "Remove");
    remove.type = "button";
    remove.dataset.key = "remove";
    remove.setAttribute("aria-label", `Remove ${item.name} from needed`);
    remove.onclick = () => removeIt(item);
    li.append(remove);
  }
  return li;
}

const isShown = (item) => !typeShown || typeOf(item) === typeShown;

function listOf(list) {
  const ul = element("ul");
  ul.append(...list.map((i) => row(i)));
  return ul;
}

// Splits a list into its types. Foldable groups start folded, with a button to open each.
function byType(list, foldable) {
  return TYPES.map((type) => {
    const group = list.filter((i) => typeOf(i) === type);
    if (!group.length) return null;
    const open = !foldable || openTypes.has(type);
    const section = element("div", "type-group");
    const title = element("h3");
    if (foldable) {
      const button = element("button", "", `${type} ${group.length}`);
      button.type = "button";
      button.setAttribute("aria-expanded", String(open));
      button.insertAdjacentHTML("beforeend", '<svg class="chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>');
      button.onclick = () => {
        if (open) openTypes.delete(type); else openTypes.add(type);
        render();
        document.querySelector(`#other [data-type="${type}"] button`)?.focus({ preventScroll: true });
      };
      title.append(button);
    } else {
      title.textContent = `${type} ${group.length}`;
    }
    section.dataset.type = type;
    section.append(title);
    if (open) section.append(listOf(group));
    return section;
  }).filter(Boolean);
}

function render() {
  // Remember which button was focused, because the rows are rebuilt.
  const active = document.activeElement;
  const activeId = active && active.closest && active.closest("li")?.dataset.id;
  const activeKey = active && active.dataset ? active.dataset.key : null;

  if (!$("stores").children.length) {
    for (const name of ["All", ...STORES]) {
      const tab = element("button");
      tab.append(storeLabel(name));
      tab.type = "button";
      tab.dataset.store = name;
      tab.append(element("span", "count"));
      tab.onclick = () => { store = name; view = "list"; render(); window.scrollTo(0, 0); };
      $("stores").append(tab);
    }
  }
  $("list-view").hidden = $("add-form").hidden = view !== "list";
  $("history-view").hidden = view !== "history";
  $("nope-view").hidden = view !== "nope";
  for (const name of ["list", "history", "nope"]) {
    if (view === name) $(`go-${name}`).setAttribute("aria-current", "page");
    else $(`go-${name}`).removeAttribute("aria-current");
  }
  if (view === "nope") renderNopes();
  if (view === "history") renderHistory();
  countedAt = countStores();
  for (const tab of $("stores").querySelectorAll("[data-store]")) {
    const name = tab.dataset.store;
    const count = items.filter((i) => i.needed && (name === "All" || countedAt.get(i.id) === name)).length;
    tab.setAttribute("aria-pressed", String(view === "list" && tab.dataset.store === store));
    tab.querySelector(".count").textContent = count || "";
  }

  const search = $("add-name").value.trim().toLowerCase();
  const visible = items
    .filter((i) => atStore(i, store) && i.name.toLowerCase().includes(search) && isShown(i))
    .sort((a, b) => a.name.localeCompare(b.name));
  const needed = visible.filter((i) => i.needed && (store === "All" || countedAt.get(i.id) === store));
  const also = visible.filter((i) => i.needed && !needed.includes(i));
  $("also-section").hidden = !also.length;
  $("also-count").textContent = also.length;
  $("also").replaceChildren(...also.map((i) => row(i, true)));
  const other = visible.filter((i) => !i.needed && !i.cart);
  // A store's tab shows that store's cart. All shows every open cart.
  const carts = openCarts().filter((c) => store === "All" || c.store === store)
    .map((c) => cartSection(c, search)).filter(Boolean);
  // One type on its own needs no headings. Searching unfolds every group.
  $("needed").replaceChildren(...(typeShown ? [listOf(needed)] : byType(needed, false)));
  $("other").replaceChildren(...(typeShown ? [listOf(other)] : byType(other, !search)));
  $("type-label").textContent = `Type: ${typeShown || "All"}`;
  $("type-button").classList.toggle("on", Boolean(typeShown));
  $("add-name").placeholder = typeShown ? `Find or add in ${typeShown}` : "Find or add an item";
  $("carts").replaceChildren(...carts);
  $("needed-count").textContent = needed.length || "";
  $("other-section").hidden = !other.length;
  $("needed-empty").textContent = needed.length ? ""
    : !loaded ? "Loading your list…"
    : search && (also.length || other.length || carts.length) ? "No needed items match. See below."
    : typeShown && search && items.some((i) => i.name.toLowerCase().includes(search) && !isShown(i))
      ? `Nothing else in ${typeShown} matches. Set Type to All to search everything.`
    : typeShown && !search ? `No ${typeShown} items needed here.`
    : search ? "Not on your list yet. Tap Add to create it."
    : also.length ? "Nothing counts here right now."
    : items.length ? "Nothing needed here."
    : "Type your first item above, then tap Add. Tap an item to give it a photo, note or store.";

  if (activeId && activeKey) {
    const again = [...document.querySelectorAll("li")].find((li) => li.dataset.id === activeId);
    again?.querySelector(`[data-key="${activeKey}"]`)?.focus({ preventScroll: true });
  }
}

function notice(text) {
  $("notice").textContent = text;
  $("notice").hidden = !text;
}

function showProblems() {
  notice(Object.values(problems).join(" "));
}

let toastTimer;
function toast(text, undo) {
  const box = $("toast");
  const button = box.querySelector("button");
  box.querySelector("span").textContent = text;
  button.hidden = !undo;
  button.onclick = () => { box.hidden = true; undo(); };
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 6000);
}

/* ---------- Adding ---------- */

$("add-name").addEventListener("input", render);
$("add-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = $("add-name").value.trim();
  if (!name) { $("add-name").focus(); return; }
  const nope = items.some((i) => same(i.name, name)) ? null : findNope(name);
  if (nope) warnAbout(nope, () => addItem(name, same(nope.name, name) ? nope : null));
  else addItem(name);
});

// A nope added anyway brings its photo, note and stores along.
function addItem(name, nope = null) {
  $("add-name").value = "";
  const existing = items.find((i) => same(i.name, name));
  // Never leave the item hidden by the chosen type.
  const type = existing ? typeOf(existing) : typeShown || nope?.type || "";
  if (typeShown && type !== typeShown) typeShown = "";
  if (existing) {
    const more = atStore(existing, store) ? {} : { stores: existing.stores.length ? [...existing.stores, store] : [...STORES] };
    if (existing.needed) {
      if (more.stores) db.update(existing.id, more);
      toast(`${existing.name} is already on the list`);
    } else if (existing.cart) {
      toast(`${existing.name} is already in the ${existing.gotStore ? `${existing.gotStore} ` : ""}cart`);
    } else {
      needIt(existing, more);
    }
  } else {
    db.put(db.newId(), {
      name, qty: 1, needed: true,
      ...keepDetails({ photo: "", note: "", stores: store === "All" ? [] : [store], type: typeShown }, nope),
      ...(nope?.stores.length && store !== "All" ? { stores: [...new Set([...nope.stores, store])] } : {}),
    });
  }
  render();
}

/* ---------- Editing ---------- */

let editing = null;
let editKind = "item";  // "item" or "nope": both use the same window
let editStart = "";   // the form as it was when the window opened
let editPhoto = "";

for (const name of STORES) {
  const label = element("label");
  const box = element("input");
  box.type = "checkbox";
  box.name = "stores";
  box.value = name;
  label.append(box, name);
  $("edit-stores").append(label);
}

// One button ticks every store, or clears them all once every store is ticked.
const storeBoxes = () => [...$("edit-stores").querySelectorAll("input")];
const everyStoreTicked = () => storeBoxes().every((box) => box.checked);
function updateStoresAll() {
  $("stores-all").textContent = everyStoreTicked() ? "Deselect all" : "Select all";
}
$("stores-all").onclick = () => {
  const tick = !everyStoreTicked();
  for (const box of storeBoxes()) box.checked = tick;
  updateStoresAll();
};
$("edit-stores").addEventListener("change", updateStoresAll);

function showEditPhoto() {
  fillPhoto($("edit-photo"), editing.name, editPhoto);
  $("photo-remove").hidden = !editPhoto;
}

$("edit-form").elements.type.replaceChildren(...TYPES.map((name) => new Option(name, name)));
let typePicked = false; // until someone picks a type, it follows the name
$("edit-form").elements.type.addEventListener("change", () => { typePicked = true; });
$("edit-form").elements.name.addEventListener("input", (event) => {
  if (!typePicked && !editing.type) $("edit-form").elements.type.value = guessType(event.target.value);
});

function openEditor(item, kind = "item") {
  editing = item;
  editKind = kind;
  const isNope = kind === "nope";
  $("editor-title").textContent = !isNope ? "Edit item" : item.id ? "Edit nope" : "Add to Nope";
  $("reason-field").hidden = !isNope;
  $("type-field").hidden = isNope;
  $("edit-form").elements.type.value = typeOf(item);
  typePicked = false;
  $("stores-hint").hidden = isNope;
  $("edit-form").elements.reason.value = item.reason || "";
  $("edit-nope").hidden = isNope;
  $("edit-delete").hidden = !item.id; // nothing to delete while adding
  $("edit-delete").setAttribute("aria-label", isNope ? "Delete nope" : "Delete item");
  editPhoto = item.photo;
  const form = $("edit-form");
  form.elements.name.value = item.name;
  form.elements.note.value = item.note;
  for (const box of form.querySelectorAll('[name="stores"]')) box.checked = item.stores.includes(box.value);
  $("edit-error").textContent = "";
  updateStoresAll();
  showEditPhoto();
  editStart = formState();
  $("editor").showModal();
}

function formState() {
  const form = $("edit-form");
  return JSON.stringify([
    form.elements.name.value.trim(),
    form.elements.note.value.trim(),
    form.elements.reason.value.trim(),
    [...form.querySelectorAll('[name="stores"]:checked')].map((box) => box.value),
    form.elements.type.value,
    editPhoto,
  ]);
}

// Clicking outside or pressing Esc closes the window. Unsaved changes get a question first.
function leaveEditor() {
  if (formState() === editStart) { $("editor").close(); return; }
  askUnsaved(editing.id ? `Save changes to ${editing.name}?` : "Save this nope?",
    () => $("edit-form").requestSubmit(), () => $("editor").close());
}

let leaving = null;
function askUnsaved(title, save, discard) {
  leaving = { save, discard };
  $("unsaved-title").textContent = title;
  $("unsaved").showModal();
}

// The dialog fills the screen and the window (.panel) sits inside it, so a press
// that lands on the dialog itself is a press outside the window.
function onClickOutside(box, action) {
  // The press must also start outside, so dragging to select text never closes the window.
  let startedOutside = false;
  box.addEventListener("pointerdown", (event) => { startedOutside = event.target === box; });
  box.addEventListener("click", (event) => {
    if (startedOutside && event.target === box) action();
    startedOutside = false;
  });

  // iPhones don't reliably send a click here, so taps are handled directly.
  let touch = null;
  box.addEventListener("touchstart", (event) => {
    const t = event.touches[0];
    touch = event.target === box && event.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
  }, { passive: true });
  box.addEventListener("touchend", (event) => {
    if (!touch) return;
    const t = event.changedTouches[0];
    const moved = Math.hypot(t.clientX - touch.x, t.clientY - touch.y);
    touch = null;
    if (moved > 12) return; // a swipe, not a tap
    event.preventDefault(); // stops a second click from landing on the list behind
    startedOutside = false;
    action();
  });
  box.addEventListener("touchcancel", () => { touch = null; });
}

onClickOutside($("editor"), leaveEditor);
onClickOutside($("unsaved"), () => $("unsaved").close());
onClickOutside($("move"), () => $("move").close());
onClickOutside($("warn"), () => $("warn").close());
onClickOutside($("return"), () => $("return").close());
onClickOutside($("which"), () => $("which").close());
onClickOutside($("drop"), () => $("drop").close());
onClickOutside($("run-editor"), leaveRun);
$("run-editor").addEventListener("cancel", (event) => {
  if (event.target !== $("run-editor")) return;
  event.preventDefault();
  leaveRun();
});
$("editor").addEventListener("cancel", (event) => {
  if (event.target !== $("editor")) return; // closing the photo picker also sends "cancel"
  event.preventDefault();
  leaveEditor();
});
$("unsaved-save").onclick = () => { $("unsaved").close(); leaving.save(); };
$("unsaved-discard").onclick = () => { $("unsaved").close(); leaving.discard(); };
$("unsaved-back").onclick = () => $("unsaved").close();

$("edit-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  const name = form.elements.name.value.trim();
  if (!name) { $("edit-error").textContent = `Give the ${editKind} a name.`; return; }
  const edits = { name, ...formDetails() };
  if (editKind === "nope") { saveNope(edits, form.elements.reason.value.trim()); return; }
  db.update(editing.id, edits);
  $("editor").close();
});

function formDetails() {
  const form = $("edit-form");
  return {
    note: form.elements.note.value.trim(),
    stores: storeBoxes().filter((box) => box.checked).map((box) => box.value),
    photo: editPhoto,
    type: typePicked ? form.elements.type.value : editing.type || "",
  };
}

function saveNope(edits, reason) {
  if (nopes.some((n) => n.id !== editing.id && same(n.name, edits.name))) {
    $("edit-error").textContent = `${edits.name} is already on the Nope list.`;
    return;
  }
  if (editing.id) {
    db.nopes.put(editing.id, nopeData({ ...editing, ...edits, reason }));
  } else {
    const grocery = items.find((i) => same(i.name, edits.name));
    if (grocery) { askToMove(grocery, { name: edits.name, ...keepDetails(edits, grocery) }, reason); return; }
    db.nopes.put(db.newId(), nopeData({ ...edits, reason }));
    toast(`${edits.name} added to Nope`);
  }
  $("editor").close();
}

$("edit-nope").onclick = () => {
  const name = $("edit-form").elements.name.value.trim();
  if (!name) { $("edit-error").textContent = "Give the item a name."; return; }
  askToMove(editing, { name, ...formDetails() });
};

$("edit-cancel").onclick = () => $("editor").close();
$("edit-delete").onclick = () => {
  if (editKind === "nope") {
    const gone = editing;
    db.nopes.remove(gone.id);
    $("editor").close();
    toast(`${gone.name} deleted from Nope`, () => {
      db.nopes.put(gone.id, nopeData(gone));
    });
    return;
  }
  const { id, ...data } = items.find((i) => i.id === editing.id) || editing;
  db.remove(id);
  $("editor").close();
  toast(`${data.name} deleted`, () => db.put(id, data));
};
$("photo-remove").onclick = () => { editPhoto = ""; showEditPhoto(); };
$("photo-input").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  const target = editing;
  $("edit-error").textContent = "";
  try {
    const photo = await shrink(file);
    if (editing !== target) return;
    editPhoto = photo;
    showEditPhoto();
  } catch {
    $("edit-error").textContent = "That photo couldn't be opened. Try a different one or a screenshot of it.";
  }
});

// Makes a small square copy that shows the whole object. Plain background is
// trimmed, the object is never cut, and small photos are never enlarged.
const PHOTO_MAX = 480;  // largest saved size, in pixels
const PHOTO_MIN = 336;  // enough pixels for the largest place a photo is shown

async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const { box, color, trimmed } = findObject(img);
    const longest = Math.max(box.w, box.h);
    const fill = trimmed ? 0.88 : 1; // a little space keeps objects clear of the rounded corners
    const side = Math.round(Math.min(PHOTO_MAX, Math.max(PHOTO_MIN, longest / fill)));
    const scale = Math.min(1, (side * fill) / longest); // never above 1, so never enlarged
    // Whole pixels, so no faint line shows around the photo.
    const w = Math.max(1, Math.floor(box.w * scale));
    const h = Math.max(1, Math.floor(box.h * scale));
    const x = Math.floor((side - w) / 2);
    const y = Math.floor((side - h) / 2);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = side;
    const pen = canvas.getContext("2d");
    pen.imageSmoothingQuality = "high";
    pen.fillStyle = color;
    pen.fillRect(0, 0, side, side);
    pen.fillStyle = "#fff"; // shows through see-through photos
    pen.fillRect(x, y, w, h);
    pen.drawImage(img, box.x, box.y, box.w, box.h, x, y, w, h);
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Finds the background color at the photo's edges, then moves each side inward
// until it meets something that isn't background.
function findObject(img) {
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const zoom = Math.min(1, 500 / Math.max(W, H));
  const w = Math.max(1, Math.round(W * zoom));
  const h = Math.max(1, Math.round(H * zoom));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  pen.fillStyle = "#fff"; // shows through see-through photos
  pen.fillRect(0, 0, w, h);
  pen.drawImage(img, 0, 0, w, h);
  const px = pen.getImageData(0, 0, w, h).data;

  // The most common color along the edges is the background.
  const groups = new Map();
  const count = (x, y) => {
    const p = (y * w + x) * 4;
    const key = `${px[p] >> 4},${px[p + 1] >> 4},${px[p + 2] >> 4}`;
    const g = groups.get(key) || [0, 0, 0, 0];
    g[0] += 1; g[1] += px[p]; g[2] += px[p + 1]; g[3] += px[p + 2];
    groups.set(key, g);
  };
  for (let x = 0; x < w; x++) { count(x, 0); count(x, h - 1); }
  for (let y = 0; y < h; y++) { count(0, y); count(w - 1, y); }
  const top = [...groups.values()].sort((a, b) => b[0] - a[0])[0];
  const bg = [1, 2, 3].map((n) => Math.round(top[n] / top[0]));

  const differs = (x, y) => {
    const p = (y * w + x) * 4;
    return Math.max(Math.abs(px[p] - bg[0]), Math.abs(px[p + 1] - bg[1]), Math.abs(px[p + 2] - bg[2])) > 14;
  };
  // Only trim when much of the edge really is one plain color.
  let same = 0;
  for (let x = 0; x < w; x++) same += !differs(x, 0) + !differs(x, h - 1);
  for (let y = 0; y < h; y++) same += !differs(0, y) + !differs(w - 1, y);
  const all = { x: 0, y: 0, w: W, h: H };
  if (same < (w + h) * 2 * 0.4) return { box: all, color: "#fff", trimmed: false };

  const plain = (length, test) => {
    let found = 0;
    for (let n = 0; n < length; n++) if (test(n) && ++found > length * 0.004) return false;
    return true;
  };
  let left = 0, right = w, up = 0, down = h;
  while (up < down && plain(w, (x) => differs(x, up))) up++;
  while (down > up && plain(w, (x) => differs(x, down - 1))) down--;
  while (left < right && plain(h, (y) => differs(left, y))) left++;
  while (right > left && plain(h, (y) => differs(right - 1, y))) right--;
  const color = `rgb(${bg.join(",")})`;
  const whole = { box: all, color, trimmed: false };
  if (up >= down || left >= right) return whole; // nothing stands out, so keep everything
  if (!up && !left && right === w && down === h) return whole;

  // Leave a small margin, so soft edges and shadows aren't clipped.
  const gap = Math.ceil(Math.max(right - left, down - up) * 0.02) + 1;
  left = Math.max(0, left - gap); up = Math.max(0, up - gap);
  right = Math.min(w, right + gap); down = Math.min(h, down + gap);
  const x = Math.floor(left / zoom);
  const y = Math.floor(up / zoom);
  return {
    box: { x, y, w: Math.min(W, Math.ceil(right / zoom)) - x, h: Math.min(H, Math.ceil(down / zoom)) - y },
    color,
    trimmed: true,
  };
}

// Leaves room for the store buttons, however many rows they take.
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--bar", `${$("stores").offsetHeight}px`);
}).observe($("stores"));

/* ---------- Light and dark ---------- */

// The choice isn't saved on purpose: the app always starts in light mode.
function showTypes(open) {
  if (open) {
    $("type-menu").replaceChildren(...["", ...TYPES].map((type) => {
      const button = element("button", "", type || "All types");
      button.type = "button";
      button.setAttribute("aria-pressed", String(type === typeShown));
      button.onclick = () => { typeShown = type; showTypes(false); render(); };
      return button;
    }));
  }
  $("type-menu").hidden = $("type-cover").hidden = !open;
  $("type-button").setAttribute("aria-expanded", String(open));
}
$("type-button").onclick = () => showTypes($("type-menu").hidden);
$("type-cover").onclick = () => showTypes(false);

function showMenu(open) {
  $("menu").hidden = $("menu-cover").hidden = !open;
  $("menu-button").setAttribute("aria-expanded", String(open));
}
$("menu-button").onclick = () => showMenu($("menu").hidden);
$("menu-cover").onclick = () => showMenu(false);
$("menu").addEventListener("click", () => showMenu(false));
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!$("type-menu").hidden) { showTypes(false); $("type-button").focus(); }
  if ($("menu").hidden) return;
  showMenu(false);
  $("menu-button").focus();
});

// Groceries comes back to the store that was open before.
function goTo(name) {
  view = name;
  $("past-search").value = "";
  if (name === "history") db.openHistory();
  render();
  window.scrollTo(0, 0);
}
for (const name of ["list", "history", "nope"]) $(`go-${name}`).onclick = () => goTo(name);
for (const button of document.querySelectorAll(".back")) button.onclick = () => goTo("list");

function setDark(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("theme-label").textContent = dark ? "Light mode" : "Dark mode";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#0d1a31" : "#fdf6ec";
}
$("theme").onclick = () => setDark(document.documentElement.dataset.theme !== "dark");
// Also start light when the browser brings back a page it kept in memory.
window.addEventListener("pageshow", (event) => { if (event.persisted) setDark(false); });

/* ---------- Start ---------- */

if (firebaseConfig) {
  startShared().catch(() => {
    $("app").hidden = false;
    loaded = true;
    render();
    $("add-form").hidden = true;
    $("needed-empty").textContent = "";
    notice("The shared list couldn't load. Check your connection, then reload the page.");
  });
} else {
  db = localDatabase();
  $("app").hidden = false;
  notice("Practice mode: this list is saved only on this phone and isn't shared yet.");
  db.start();
}
