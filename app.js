import { firebaseConfig, logoKey } from "./config.js?v=26";

// Change this list to add or remove stores. They always show alphabetically.
// Each store's web address is used to look up its logo.
const STORE_SITES = {
  "Berkeley Bowl": "berkeleybowl.com",
  "Safeway": "safeway.com",
  "Trader Joe's": "traderjoes.com",
  "Whole Foods": "wholefoodsmarket.com",
};
const STORES = Object.keys(STORE_SITES).sort();

const FIREBASE = "https://www.gstatic.com/firebasejs/13.5.1";
const $ = (id) => document.getElementById(id);

let items = [];        // every item, needed or not
let store = "All";     // the selected store tab
let view = "list";     // "list", "history" or "nope"
let history = [];      // every logged "Got it", newest first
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
    start: () => { receiveNopes(readNopes()); receive(read()); },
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
    // Loads only when the History tab is first opened, to save on reads.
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
    stores: Array.isArray(i.stores) ? i.stores : [],
    needed: Boolean(i.needed),
    gotAt: Number(i.gotAt) || 0,          // when it last left Needed ("Got it" or "Remove")
    gotStore: String(i.gotStore || ""),   // and at which store
    logId: String(i.logId || ""),         // and its line in the history
    photo: typeof i.photo === "string" && i.photo.startsWith("data:image/") ? i.photo : "",
  }));
  loaded = true;
  render();
}

const atStore = (item, name) => name === "All" || !item.stores.length || item.stores.includes(name);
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
  if (!logoKey || !site || noLogo.has(name)) return element("span", "store-name", name);
  const img = element("img", "logo");
  img.alt = name;
  img.src = `https://img.logo.dev/${site}?token=${encodeURIComponent(logoKey)}&size=64&retina=true&format=webp&fallback=404`;
  img.onerror = () => {
    noLogo.add(name);
    img.replaceWith(element("span", "store-name", name));
  };
  return img;
}

/* ---------- Got it and Need it ---------- */

const HOUR = 60 * 60 * 1000;

// The store you're shopping in: the selected tab, or the item's only store.
// On the All tab with several possible stores there's no way to know.
function whereBought(item) {
  if (store !== "All") return store;
  return item.stores.length === 1 ? item.stores[0] : "";
}

const logLine = (item) => ({
  itemId: item.id, name: item.name, qty: item.qty, store: item.gotStore, at: item.gotAt,
});

function gotIt(item) {
  const now = { gotAt: Date.now(), gotStore: whereBought(item), logId: db.newId() };
  db.update(item.id, { needed: false, ...now });
  db.log.put(now.logId, logLine({ ...item, ...now }));
  toast(`${item.name} moved to not needed`, () => {
    db.update(item.id, { needed: true, gotAt: item.gotAt, gotStore: item.gotStore, logId: item.logId });
    db.log.remove(now.logId);
  });
}

// Takes an item off Needed without buying it, so nothing goes in the history.
// The quantity is kept for an hour, the same as after "Got it".
function removeIt(item) {
  db.update(item.id, { needed: false, gotAt: Date.now(), gotStore: "", logId: "" });
  toast(`${item.name} removed from needed`, () => {
    db.update(item.id, { needed: true, gotAt: item.gotAt, gotStore: item.gotStore, logId: item.logId });
  });
}

// Within an hour of "Got it", going back counts as a correction: the quantity stays
// and the history line is removed. After that, it's a new need, so it starts at 1.
function needIt(item, more = {}) {
  const correction = Date.now() - item.gotAt < HOUR;
  db.update(item.id, { needed: true, qty: correction ? item.qty : 1, logId: "", ...more });
  if (correction && item.logId) db.log.remove(item.logId);
  toast(`${item.name} moved to needed`, () => {
    db.update(item.id, { needed: false, qty: item.qty, logId: item.logId, stores: item.stores });
    if (correction && item.logId) db.log.put(item.logId, logLine(item));
  });
}

/* ---------- History ---------- */

function receiveHistory(list) {
  history = list.map((e) => ({
    id: e.id,
    itemId: String(e.itemId || ""),
    name: String(e.name || "Unnamed item"),
    qty: Math.max(1, Number(e.qty) || 1),
    store: String(e.store || ""),
    at: Number(e.at) || 0,
  })).sort((a, b) => b.at - a.at);
  historyLoaded = true;
  if (view === "history") render();
}

// Things bought at the same store are one visit until an hour passes with nothing bought there.
function visits() {
  const all = [];
  const latest = new Map();
  for (const entry of history) {
    let visit = latest.get(entry.store);
    if (!visit || visit.earliest - entry.at > HOUR) {
      visit = { store: entry.store, at: entry.at, entries: [] };
      latest.set(entry.store, visit);
      all.push(visit);
    }
    visit.earliest = entry.at;
    visit.entries.push(entry);
  }
  return all;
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

function visitCard(visit) {
  const card = element("section", "visit");
  const head = element("div", "visit-head");
  if (visit.store) {
    const label = storeLabel(visit.store);
    if (label.tagName === "IMG") { label.alt = ""; head.append(label); }
  }
  const words = element("div", "words");
  words.append(element("h3", "", visit.store || "Store not chosen"), element("span", "detail", dayAndTime(visit.at)));
  head.append(words);
  if (!visit.store) {
    const pick = element("select");
    pick.setAttribute("aria-label", `Choose the store for ${dayAndTime(visit.at)}`);
    pick.append(new Option("Choose store", ""), ...STORES.map((name) => new Option(name)));
    pick.onchange = () => { for (const e of visit.entries) db.log.update(e.id, { store: pick.value }); };
    head.append(pick);
  }

  // The same item bought twice in one visit shows once, with the total.
  const lines = new Map();
  for (const e of visit.entries) {
    const key = e.itemId || e.name;
    const line = lines.get(key);
    if (line) line.qty += e.qty; else lines.set(key, { ...e });
  }
  const list = element("ul");
  for (const line of [...lines.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const li = element("li");
    const photo = element("span", "photo");
    fillPhoto(photo, line.name, items.find((i) => i.id === line.itemId)?.photo || "");
    const qty = element("span", "qty", `× ${line.qty}`);
    qty.setAttribute("aria-label", `quantity ${line.qty}`);
    li.append(photo, element("span", "words", line.name), qty);
    list.append(li);
  }
  card.append(head, list);
  return card;
}

function renderHistory() {
  const all = visits();
  $("visits").replaceChildren(...all.map(visitCard));
  $("history-empty").textContent = all.length ? ""
    : !historyLoaded ? "Loading your history…"
    : "No grocery runs yet. Tap Got it as you shop, and each run shows up here.";
}

/* ---------- Nope ---------- */

function receiveNopes(list) {
  nopes = list.map((n) => ({
    id: n.id,
    name: String(n.name || "Unnamed"),
    reason: String(n.reason || ""),
    note: String(n.groceryNote || ""),
    photo: typeof n.photo === "string" && n.photo.startsWith("data:image/") ? n.photo : "",
    stores: Array.isArray(n.stores) ? n.stores : [],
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
  name: n.name, reason: n.reason, photo: n.photo, stores: n.stores, groceryNote: n.note, at: n.at || Date.now(),
});

// Photos, notes and stores follow an item everywhere. When both lists hold a copy,
// the first one wins and the second fills in whatever is missing.
const keepDetails = (first, second) => ({
  photo: first.photo || second?.photo || "",
  note: first.note || second?.note || "",
  stores: first.stores.length ? first.stores : second?.stores || [],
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
    const fresh = needed && !existing.needed ? { qty: 1, logId: "" } : {};
    db.update(id, { ...keepDetails(existing, nope), needed, ...fresh });
  } else {
    db.put(id, { name: nope.name, ...keepDetails(nope), qty: 1, needed });
  }
  db.nopes.remove(nope.id);
  $("return").close();
  toast(`${nope.name} moved to ${needed ? "needed" : "not needed"}`, () => {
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
    : "Nothing here yet. Tap Add to Nope, or open a grocery item and choose Move to Nope.";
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

function row(item) {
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
    where.append(...[...item.stores].sort().map(storeLabel));
    words.append(where);
  }
  open.append(photo, words);
  open.onclick = () => openEditor(item);

  const controls = element("div", "controls");
  const toggle = element("button", "toggle", item.needed ? "Got it" : "Need it");
  toggle.dataset.key = "toggle";
  toggle.setAttribute("aria-label", `${item.needed ? "Got it" : "Need it"}: ${item.name}`);
  toggle.onclick = () => (item.needed ? gotIt(item) : needIt(item));
  controls.append(toggle);

  if (item.needed) {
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
  if (item.needed) {
    const remove = element("button", "remove", "Remove");
    remove.type = "button";
    remove.dataset.key = "remove";
    remove.setAttribute("aria-label", `Remove ${item.name} from needed`);
    remove.onclick = () => removeIt(item);
    li.append(remove);
  }
  return li;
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
    const past = element("button", "past");
    past.type = "button";
    past.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.4M3.5 3.5v4.9h4.9M12 7.5V12l3 2"/></svg>History';
    past.onclick = () => { view = "history"; db.openHistory(); render(); window.scrollTo(0, 0); };
    $("stores").append(past);
    const nope = element("button", "past");
    nope.type = "button";
    nope.id = "nope-tab";
    nope.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.7"/><path d="M9 9.8h.01M15 9.8h.01M8.6 16.2a4.3 4.3 0 0 1 6.8 0"/></svg>Nope';
    nope.onclick = () => { view = "nope"; render(); window.scrollTo(0, 0); };
    $("stores").append(nope);
  }
  $("list-view").hidden = $("add-form").hidden = view !== "list";
  $("history-view").hidden = view !== "history";
  $("nope-view").hidden = view !== "nope";
  $("nope-tab").setAttribute("aria-pressed", String(view === "nope"));
  if (view === "nope") renderNopes();
  $("stores").querySelector(".past").setAttribute("aria-pressed", String(view === "history"));
  if (view === "history") renderHistory();
  for (const tab of $("stores").querySelectorAll("[data-store]")) {
    const count = items.filter((i) => i.needed && atStore(i, tab.dataset.store)).length;
    tab.setAttribute("aria-pressed", String(view === "list" && tab.dataset.store === store));
    tab.querySelector(".count").textContent = count || "";
  }

  const search = $("add-name").value.trim().toLowerCase();
  const visible = items
    .filter((i) => atStore(i, store) && i.name.toLowerCase().includes(search))
    .sort((a, b) => a.name.localeCompare(b.name));
  const needed = visible.filter((i) => i.needed);
  const other = visible.filter((i) => !i.needed);

  $("needed").replaceChildren(...needed.map(row));
  $("other").replaceChildren(...other.map(row));
  $("needed-count").textContent = needed.length || "";
  $("other-section").hidden = !other.length;
  $("needed-empty").textContent = needed.length ? ""
    : !loaded ? "Loading your list…"
    : search && other.length ? "No needed items match. See below."
    : search ? "Not on your list yet. Tap Add to create it."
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
  if (existing) {
    const more = atStore(existing, store) ? {} : { stores: [...existing.stores, store] };
    if (existing.needed) {
      if (more.stores) db.update(existing.id, more);
      toast(`${existing.name} is already on the list`);
    } else {
      needIt(existing, more);
    }
  } else {
    db.put(db.newId(), {
      name, qty: 1, needed: true,
      ...keepDetails({ photo: "", note: "", stores: store === "All" ? [] : [store] }, nope),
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

function openEditor(item, kind = "item") {
  editing = item;
  editKind = kind;
  const isNope = kind === "nope";
  $("editor-title").textContent = !isNope ? "Edit item" : item.id ? "Edit nope" : "Add to Nope";
  $("reason-field").hidden = !isNope;
  $("stores-hint").hidden = isNope;
  $("edit-form").elements.reason.value = item.reason || "";
  $("edit-nope").hidden = isNope;
  $("edit-leave").hidden = !item.id; // nothing to take off the list while adding
  $("edit-delete").textContent = isNope ? "Delete nope" : "Delete item";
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
    editPhoto,
  ]);
}

// Clicking outside or pressing Esc closes the window. Unsaved changes get a question first.
function leaveEditor() {
  if (formState() === editStart) { $("editor").close(); return; }
  $("unsaved-title").textContent = editing.id ? `Save changes to ${editing.name}?` : "Save this nope?";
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
$("editor").addEventListener("cancel", (event) => {
  if (event.target !== $("editor")) return; // closing the photo picker also sends "cancel"
  event.preventDefault();
  leaveEditor();
});
$("unsaved-save").onclick = () => { $("unsaved").close(); $("edit-form").requestSubmit(); };
$("unsaved-discard").onclick = () => { $("unsaved").close(); $("editor").close(); };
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
function setDark(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("theme").setAttribute("aria-pressed", String(dark));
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
