import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, signOut,
  connectAuthEmulator
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc, Timestamp,
  query, where, onSnapshot, serverTimestamp, connectFirestoreEmulator,
  arrayUnion, arrayRemove, deleteField, FieldPath
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { firebaseConfig, siteTitle } from "./config.js";

{
  // ---------- Initialisation ----------
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  auth.languageCode = "fr";
  const db = getFirestore(app);
  // Tests en local avec les émulateurs Firebase : ajouter ?emu à l'adresse.
  if (new URLSearchParams(location.search).has("emu")) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
  }

  const $ = id => document.getElementById(id);
  document.title = siteTitle;
  $("site-title").textContent = siteTitle;

  // ---------- État ----------
  let me = null;            // uid de la personne connectée
  let members = {};         // uid -> { name }
  let selected = null;      // uid affiché, ou "achats"
  let gifts = [];           // cadeaux affichés
  let claims = {};          // giftId -> réservation
  let mine = {};            // vue "Mes achats" : claimId -> { claim, gift }
  let received = {};        // ma liste : cadeaux déjà offerts -> { claim, gift }
  let receivedSrc = {};     // même chose, par requête
  let hideTaken = false;
  let unsubMembers = null;
  let unsubPanel = [];

  // ---------- Outils ----------
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style") el.style.cssText = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }
  const SVGNS = "http://www.w3.org/2000/svg";
  function svg(markup, cls) {
    const t = document.createElementNS(SVGNS, "svg");
    t.setAttribute("viewBox", "0 0 24 24");
    t.setAttribute("aria-hidden", "true");
    if (cls) t.setAttribute("class", cls);
    t.innerHTML = markup; // contenu fixe, jamais de données
    return t;
  }
  const ICON = {
    edit: '<path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    bag: '<path d="M5 8h14l-1 12H6L5 8zM9 8V6a3 3 0 016 0v2" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>'
  };
  const PALETTE = ["#b3122e", "#18493a", "#d9822b", "#2f5fa8", "#7b3fa0", "#0f7c80", "#b0447a", "#5b6b1e"];
  function colorOf(uid) {
    let x = 0;
    for (const ch of String(uid)) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
    return PALETTE[x % PALETTE.length];
  }
  const nameOf = uid => (members[uid] && members[uid].name) || "Quelqu'un";
  const nameOrMe = uid => uid === me ? "moi" : nameOf(uid);
  function avatar(uid, size = "") {
    return h("span", { class: "avatar " + size, style: "--c:" + colorOf(uid), "aria-hidden": "true" },
      (nameOf(uid)[0] || "?").toUpperCase());
  }
  function giftArt(color) {
    const s = document.createElementNS(SVGNS, "svg");
    s.setAttribute("viewBox", "0 0 64 64");
    s.setAttribute("class", "ph");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = '<rect x="10" y="26" width="44" height="30" rx="5" fill="' + color + '"/><rect x="6" y="17" width="52" height="12" rx="4" fill="' + color + '" opacity=".85"/><rect x="29" y="17" width="6" height="39" fill="#f2b705"/><path d="M32 17c-5-11-17-10-14-2 2 4 9 2 14 2zm0 0c5-11 17-10 14-2-2 4-9 2-14 2z" fill="none" stroke="#f2b705" stroke-width="3.5" stroke-linejoin="round"/>';
    return s;
  }
  const safeUrl = u => /^https:\/\//i.test(u || "") ? u : null;
  const safePhoto = p => /^data:image\/(jpeg|png|webp);base64,/.test(p || "") || /^https:\/\//i.test(p || "") ? p : null;
  const ts = d => (d.createdAt && d.createdAt.toMillis) ? d.createdAt.toMillis() : Date.now();
  const EUR = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
  const money = n => EUR.format(Math.round((n || 0) * 100) / 100);
  function parseAmount(s) {
    if (s == null) return null;
    const m = String(s).replace(/\s/g, "").replace(",", ".").match(/\d+(\.\d+)?/);
    return m ? Math.round(parseFloat(m[0]) * 100) / 100 : null;
  }
  // ---------- Dates ----------
  // giveDate = "AAAA-MM-JJ" ; revealAt = minuit UTC du lendemain : le cadeau est
  // alors révélé automatiquement au destinataire.
  const pad = n => String(n).padStart(2, "0");
  const isoLocal = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const todayIso = () => isoLocal(new Date());
  function revealAtOf(giveDate) {
    const [y, m, d] = giveDate.split("-").map(Number);
    return Timestamp.fromMillis(Date.UTC(y, m - 1, d + 1));
  }
  const DATE_FMT = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long" });
  function niceDate(giveDate) {
    if (!giveDate) return "";
    const [y, m, d] = giveDate.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return DATE_FMT.format(dt) + (y !== new Date().getFullYear() ? " " + y : "");
  }
  const isRevealed = c => !!c && (c.status === "given" || (c.revealAt && c.revealAt.toMillis && c.revealAt.toMillis() <= Date.now()));
  // Les 90 derniers jours (minuit UTC), par paquets de 30, pour retrouver les cadeaux révélés.
  function pastRevealDays() {
    const n = new Date(), out = [];
    for (let i = 0; i < 90; i++) out.push(Timestamp.fromMillis(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() - i)));
    return [out.slice(0, 30), out.slice(30, 60), out.slice(60, 90)];
  }
  function nextChristmas() {
    const n = new Date();
    const y = (n.getMonth() === 11 && n.getDate() > 25) ? n.getFullYear() + 1 : n.getFullYear();
    return y + "-12-25";
  }
  // Date proposée par défaut : la première que j'ai indiquée pour cette personne.
  function defaultDateFor(recipientUid) {
    const pool = [...Object.entries(claims), ...Object.values(mine).map(x => [x.id, x.claim])]
      .map(([, c]) => c)
      .filter(c => c && c.byUid === me && c.recipientUid === recipientUid && c.giveDate);
    pool.sort((a, b) => ((a.updatedAt && a.updatedAt.toMillis && a.updatedAt.toMillis()) || 0) - ((b.updatedAt && b.updatedAt.toMillis && b.updatedAt.toMillis()) || 0));
    return pool.length ? pool[0].giveDate : "";
  }
  function dateChips(box, input, recipientUid) {
    const opts = [];
    const def = defaultDateFor(recipientUid);
    if (def) opts.push(["Comme mes autres cadeaux (" + niceDate(def) + ")", def]);
    const xmas = nextChristmas();
    if (xmas !== def) opts.push(["Noël (" + niceDate(xmas) + ")", xmas]);
    opts.push(["Aujourd'hui", todayIso()]);
    box.replaceChildren(...opts.map(([t, v]) => h("button", { type: "button", onclick: () => { input.value = v; } }, t)));
  }

  const host = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return "le site"; } };

  let toastTimer;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 3500);
  }

  const errors = {
    "auth/invalid-credential": "E-mail ou mot de passe incorrect.",
    "auth/wrong-password": "Mot de passe incorrect.",
    "auth/user-not-found": "Aucun compte avec cet e-mail.",
    "auth/email-already-in-use": "Un compte existe déjà avec cet e-mail : clique sur « Se connecter ».",
    "auth/weak-password": "Le mot de passe doit faire au moins 6 caractères.",
    "auth/invalid-email": "Cette adresse e-mail n'est pas valide.",
    "auth/too-many-requests": "Trop d'essais. Réessaie dans quelques minutes.",
    "auth/popup-closed-by-user": "Connexion annulée.",
    "auth/network-request-failed": "Pas de connexion internet.",
    "auth/unauthorized-domain": "Ce site n'est pas encore autorisé dans Firebase (Authentication > Paramètres > Domaines autorisés).",
    "permission-denied": "Action refusée."
  };
  const errMsg = e => errors[e && e.code] || "Une erreur est survenue. Réessaie.";

  function confirmBox(text) {
    return new Promise(resolve => {
      const d = $("dlg-confirm");
      $("confirm-text").textContent = text;
      d.returnValue = "";
      d.addEventListener("close", () => resolve(d.returnValue === "yes"), { once: true });
      d.showModal();
    });
  }

  function show(view) {
    $("loading").hidden = true;
    for (const v of ["auth", "join", "app"]) $("view-" + v).hidden = v !== view;
    $("who").hidden = view !== "app";
    $("fab").hidden = true;
  }

  // ---------- Connexion ----------
  $("btn-google").addEventListener("click", async () => {
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
    } catch (e) {
      if (e.code === "auth/popup-blocked") return signInWithRedirect(auth, provider);
      toast(errMsg(e));
    }
  });
  $("form-email").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      await signInWithEmailAndPassword(auth, $("auth-email").value.trim(), $("auth-pass").value);
    } catch (err) { toast(errMsg(err)); }
  });
  $("btn-signup").addEventListener("click", async () => {
    const email = $("auth-email").value.trim(), pass = $("auth-pass").value;
    if (!email || pass.length < 6) return toast("Indique un e-mail et un mot de passe d'au moins 6 caractères.");
    try { await createUserWithEmailAndPassword(auth, email, pass); }
    catch (err) { toast(errMsg(err)); }
  });
  $("btn-reset").addEventListener("click", async () => {
    const email = $("auth-email").value.trim();
    if (!email) return toast("Indique d'abord ton e-mail.");
    try {
      await sendPasswordResetEmail(auth, email);
      toast("E-mail de réinitialisation envoyé (pense à regarder les spams).");
    } catch (err) { toast(errMsg(err)); }
  });

  // Menu "moi"
  const menu = $("me-menu");
  $("btn-me").addEventListener("click", e => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    $("btn-me").setAttribute("aria-expanded", String(!menu.hidden));
  });
  document.addEventListener("click", () => { menu.hidden = true; $("btn-me").setAttribute("aria-expanded", "false"); });
  $("btn-logout").addEventListener("click", () => signOut(auth));
  $("btn-rename").addEventListener("click", () => {
    $("rename-input").value = members[me] ? members[me].name : "";
    $("dlg-rename").showModal();
  });
  $("rename-cancel").addEventListener("click", () => $("dlg-rename").close());
  $("form-rename").addEventListener("submit", async e => {
    e.preventDefault();
    const name = $("rename-input").value.trim();
    if (!name) return;
    try { await updateDoc(doc(db, "users", me), { name }); $("dlg-rename").close(); }
    catch (err) { toast(errMsg(err)); }
  });

  $("form-join").addEventListener("submit", async e => {
    e.preventDefault();
    const name = $("join-name").value.trim();
    const code = $("join-code").value.trim();
    if (!name) return;
    try {
      await setDoc(doc(db, "users", me), { name, code, createdAt: serverTimestamp() });
      startApp();
    } catch (err) {
      toast(err.code === "permission-denied" ? "Code famille incorrect." : errMsg(err));
    }
  });

  onAuthStateChanged(auth, async user => {
    stopAll();
    if (!user) { me = null; return show("auth"); }
    me = user.uid;
    try {
      const snap = await getDoc(doc(db, "users", me));
      if (snap.exists()) startApp();
      else {
        $("join-name").value = (user.displayName || "").split(" ")[0];
        show("join");
      }
    } catch (err) {
      $("loading").hidden = false;
      $("loading").textContent = "Impossible de charger les données. " + errMsg(err);
    }
  });

  function stopAll() {
    if (unsubMembers) unsubMembers();
    unsubMembers = null;
    stopPanel();
    members = {};
    selected = null;
  }
  function stopPanel() {
    unsubPanel.forEach(u => u());
    unsubPanel = [];
    gifts = []; claims = {}; mine = {}; received = {}; receivedSrc = {};
  }

  // ---------- Application ----------
  function startApp() {
    show("app");
    let first = true;
    unsubMembers = onSnapshot(collection(db, "users"), snap => {
      members = {};
      snap.forEach(d => { members[d.id] = { name: d.data().name }; });
      $("who-name").textContent = nameOf(me);
      $("me-avatar").replaceWith(Object.assign(avatar(me, "sm"), { id: "me-avatar" }));
      if (first) { first = false; select(location.hash === "#mes-achats" ? "achats" : me); }
      else { renderPeople(); renderPanel(); }
    }, err => toast(errMsg(err)));
  }

  function renderPeople() {
    const ids = Object.keys(members).sort((a, b) =>
      a === me ? -1 : b === me ? 1 : nameOf(a).localeCompare(nameOf(b), "fr"));
    $("people").replaceChildren(
      ...ids.map(id => h("button", { type: "button", "aria-pressed": String(selected === id), onclick: () => select(id) },
        avatar(id), h("span", {}, id === me ? "Ma liste" : nameOf(id)))),
      h("button", { type: "button", "aria-pressed": String(selected === "achats"), onclick: () => select("achats") },
        h("span", { class: "avatar bag", "aria-hidden": "true" }, svg(ICON.bag)), h("span", {}, "Mes achats"))
    );
  }

  function select(id) {
    stopPanel();
    selected = id;
    history.replaceState(null, "", id === "achats" ? "#mes-achats" : location.pathname + location.search);
    renderPeople();
    const fail = err => toast(errMsg(err));
    if (id === "achats") {
      const giftCache = {};
      const onClaims = key => async snap => {
        for (const k of Object.keys(mine)) if (mine[k].src === key && !snap.docs.some(d => d.id === k)) delete mine[k];
        await Promise.all(snap.docs.map(async c => {
          if (!(c.id in giftCache)) {
            try {
              const g = await getDoc(doc(db, "gifts", c.id));
              giftCache[c.id] = g.exists() ? { id: g.id, ...g.data() } : null;
            } catch (e) { giftCache[c.id] = null; }
          }
          mine[c.id] = { id: c.id, claim: c.data(), gift: giftCache[c.id], src: key };
        }));
        if (selected === "achats") renderPanel();
      };
      unsubPanel.push(onSnapshot(query(collection(db, "claims"), where("byUid", "==", me)), onClaims("by"), fail));
      unsubPanel.push(onSnapshot(query(collection(db, "claims"), where("people", "array-contains", me)), onClaims("in"), fail));
    } else if (id === me) {
      unsubPanel.push(onSnapshot(query(collection(db, "gifts"), where("recipientUid", "==", me), where("addedBy", "==", me)), snap => {
        gifts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        renderPanel();
      }, fail));
      // Une fois offerts (ou leur date passée), les cadeaux, même les idées secrètes, me sont révélés.
      const giftCache = {};
      const onReveal = key => async snap => {
        const next = {};
        await Promise.all(snap.docs.map(async c => {
          if (!(c.id in giftCache)) {
            try {
              const g = await getDoc(doc(db, "gifts", c.id));
              giftCache[c.id] = g.exists() ? { id: g.id, ...g.data() } : null;
            } catch (e) { giftCache[c.id] = null; }
          }
          if (giftCache[c.id]) next[c.id] = { claim: c.data(), gift: giftCache[c.id] };
        }));
        if (selected !== me) return;
        receivedSrc[key] = next;
        received = Object.assign({}, ...Object.values(receivedSrc));
        renderPanel();
      };
      const base = [collection(db, "claims"), where("recipientUid", "==", me)];
      unsubPanel.push(onSnapshot(query(...base, where("status", "==", "given")), onReveal("given"), fail));
      pastRevealDays().forEach((days, i) =>
        unsubPanel.push(onSnapshot(query(...base, where("revealAt", "in", days)), onReveal("d" + i), fail)));
    } else {
      unsubPanel.push(onSnapshot(query(collection(db, "gifts"), where("recipientUid", "==", id)), snap => {
        gifts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        renderPanel();
      }, fail));
      unsubPanel.push(onSnapshot(query(collection(db, "claims"), where("recipientUid", "==", id)), snap => {
        claims = {};
        snap.forEach(d => { claims[d.id] = d.data(); });
        renderPanel();
      }, fail));
    }
    $("fab").hidden = id === "achats";
    renderPanel();
  }
  $("fab").addEventListener("click", () => { if (selected && selected !== "achats") openGift(selected); });

  function renderPanel() {
    const put = parts => $("panel").replaceChildren(...[parts].flat(3).filter(x => x != null && x !== false));
    if (selected === "achats") return put(renderPurchases());
    if (selected === me) return put(renderMine());
    if (selected && members[selected]) return put(renderOther(selected));
    put([]);
  }

  // ---------- Cadeaux communs : calcul des parts ----------
  const isGroup = c => !!(c && c.group);
  const peopleOf = c => (c && c.people && c.people.length) ? c.people : (c ? [c.byUid] : []);
  function split(c) {
    const ppl = peopleOf(c);
    const sh = c.shares || {};
    const fixed = ppl.filter(u => sh[u] && typeof sh[u].amount === "number");
    const sumFixed = fixed.reduce((s, u) => s + sh[u].amount, 0);
    const flex = ppl.filter(u => !fixed.includes(u));
    const total = typeof c.total === "number" ? c.total : null;
    const each = total != null && flex.length ? Math.max(0, total - sumFixed) / flex.length : 0;
    const parts = ppl.map(u => ({
      uid: u,
      amount: fixed.includes(u) ? sh[u].amount : each,
      fixed: fixed.includes(u),
      repaid: !!(sh[u] && sh[u].repaid)
    }));
    const covered = parts.reduce((s, p) => s + p.amount, 0);
    return { parts, total, covered, missing: total != null ? Math.round((total - covered) * 100) / 100 : 0 };
  }

  // ---------- Cartes ----------
  function picture(g, ribbon, secretLabel) {
    const src = safePhoto(g.photo);
    return h("div", { class: "pic", style: "background:" + colorOf(g.id) + "1f" },
      src ? h("img", { src, alt: "", loading: "lazy" }) : giftArt(colorOf(g.recipientUid || g.id)),
      ribbon ? h("span", { class: "ribbon", style: "--c:" + ribbon.color }, ribbon.text) : null,
      secretLabel ? h("span", { class: "secret" }, secretLabel) : null);
  }
  function giftInfo(g) {
    const url = safeUrl(g.link);
    return [
      h("div", { class: "t-row" },
        h("span", { class: "g-title" }, g.title),
        g.price ? h("span", { class: "g-price" }, g.price) : null),
      g.note ? h("p", { class: "g-note" }, g.note) : null,
      url ? h("a", { class: "g-link", href: url, target: "_blank", rel: "noopener noreferrer" }, "Voir sur " + host(url) + " ↗") : null
    ];
  }
  function ownerTools(g, uid) {
    return [
      h("button", { class: "icon-btn", type: "button", title: "Modifier", "aria-label": "Modifier", onclick: () => openGift(uid, g) }, svg(ICON.edit)),
      h("button", { class: "icon-btn", type: "button", title: "Supprimer", "aria-label": "Supprimer", onclick: () => removeGift(g) }, svg(ICON.trash))
    ];
  }
  function emptyBox(text, btnText, onclick) {
    return h("div", { class: "empty" },
      h("span", { class: "gift", "aria-hidden": "true" }),
      h("p", {}, text),
      btnText ? h("button", { class: "primary", type: "button", onclick }, btnText) : null);
  }

  const andList = names => names.length <= 1 ? (names[0] || "") : names.slice(0, -1).join(", ") + " et " + names[names.length - 1];
  const giversOf = c => andList(peopleOf(c).map(nameOrMe));

  // Ma liste : je ne vois ni les statuts, ni les idées des autres pour moi,
  // sauf une fois le cadeau offert.
  function renderMine() {
    const list = gifts.filter(g => !received[g.id]).sort((a, b) => ts(a) - ts(b));
    const got = Object.values(received).sort((a, b) => ts(b.gift) - ts(a.gift));
    return [
      h("div", { class: "panel-head" },
        h("h2", {}, "Ma liste"),
        h("button", { class: "primary add-btn", type: "button", onclick: () => openGift(me) }, "+ Ajouter une idée")),
      h("p", { class: "intro" }, "Ce qui te ferait plaisir. Pour garder la surprise, tu ne verras pas ce qui est réservé, ni les idées que les autres ajoutent pour toi. Le lendemain du jour où un cadeau t'est offert, il passe tout seul dans « Déjà reçus »."),
      list.length
        ? h("ul", { class: "grid" }, list.map(g => h("li", { class: "gift-card" },
            picture(g),
            h("div", { class: "body" }, giftInfo(g), h("div", { class: "actions" }, ownerTools(g, me))))))
        : emptyBox("Ta liste est vide pour l'instant.", "Ajouter ma première idée", () => openGift(me)),
      got.length ? [
        h("h3", { class: "section-title" }, "Déjà reçus (" + got.length + ")"),
        h("ul", { class: "grid" }, got.map(x => h("li", { class: "gift-card given" },
          picture(x.gift, { text: "Reçu", color: "var(--gold)" }, x.gift.addedBy !== me ? "Idée de " + nameOf(x.gift.addedBy) : null),
          h("div", { class: "body" },
            giftInfo(x.gift),
            h("p", { class: "thanks" }, "Offert par " + giversOf(x.claim)),
            x.gift.addedBy === me ? h("div", { class: "actions" },
              h("button", { class: "link", type: "button", onclick: () => removeGift(x.gift) }, "Retirer de ma liste")) : null))))
      ] : null
    ];
  }

  function stateOf(g) {
    const c = claims[g.id];
    if (!c) return "free";
    if (isRevealed(c)) return "given";
    return c.status === "bought" ? "bought" : "reserved";
  }

  function poolBlock(g, c) {
    const s = split(c);
    const rows = s.parts.map(p => h("div", { class: "who-row" },
      avatar(p.uid, "xs"),
      h("span", {}, nameOrMe(p.uid) + (p.uid === c.byUid ? " · paie en magasin" : "")),
      h("span", { class: "amt" }, s.total != null ? money(p.amount) : "")));
    const pct = s.total ? Math.min(100, Math.round(s.covered / s.total * 100)) : 0;
    return h("div", { class: "pool" },
      h("div", { class: "pool-top" },
        h("span", {}, "Cadeau commun · " + s.parts.length + " participant" + (s.parts.length > 1 ? "s" : "")),
        h("span", {}, s.total != null ? money(s.total) : "Prix à définir")),
      s.total ? h("div", { class: "bar", role: "img", "aria-label": pct + " % couvert" }, h("i", { style: "width:" + pct + "%" })) : null,
      rows,
      s.missing > 0.009 ? h("div", { class: "warn" }, "Il manque " + money(s.missing) + " : chacun a fixé son montant.") : null,
      s.missing < -0.009 ? h("div", { class: "warn" }, "Les participations dépassent le prix de " + money(-s.missing) + ".") : null);
  }

  // Boutons d'avancement pour la personne qui s'en occupe.
  function progressButtons(g, st) {
    if (st === "reserved") return [h("button", { class: "primary", type: "button", onclick: () => setStatus(g, "bought") }, "C'est acheté")];
    if (st === "bought") return [h("button", { class: "secondary", type: "button", onclick: () => setStatus(g, "reserved") }, "Pas encore acheté")];
    return [];
  }
  // Ligne « À offrir le … » avec un lien pour changer la date.
  function whenLine(g, c) {
    if (!c) return null;
    const owner = c.byUid === me;
    const revealed = isRevealed(c);
    const txt = revealed
      ? (c.giveDate ? "Offert le " + niceDate(c.giveDate) : "Offert")
      : c.giveDate ? "À offrir le " + niceDate(c.giveDate) : "Date pas encore choisie";
    return h("div", { class: "when" }, h("span", {}, txt),
      owner ? h("button", { class: "link", type: "button", onclick: () => openDate("edit", g) }, c.giveDate ? "changer" : "choisir") : null);
  }

  function renderOther(uid) {
    const name = nameOf(uid);
    const sorted = gifts.slice().sort((a, b) => ts(a) - ts(b));
    const counts = { free: 0, reserved: 0, bought: 0, given: 0 };
    sorted.forEach(g => counts[stateOf(g)]++);
    let list = sorted.filter(g => stateOf(g) !== "given");
    const given = sorted.filter(g => stateOf(g) === "given");
    if (hideTaken) list = list.filter(g => {
      const c = claims[g.id];
      return !c || c.byUid === me || peopleOf(c).includes(me) || (isGroup(c) && c.status === "reserved");
    });

    const card = g => {
      const st = stateOf(g), c = claims[g.id];
      const group = isGroup(c);
      const inGroup = c && peopleOf(c).includes(me);
      const owner = c && c.byUid === me;
      let ribbon = null;
      const actions = [];
      if (st === "free") {
        actions.push(h("button", { class: "primary", type: "button", onclick: () => openDate("solo", g) }, "Je m'en occupe"));
        actions.push(h("button", { class: "green", type: "button", onclick: () => openGroup("create", g) }, "À plusieurs"));
        actions.push(h("button", { class: "link", type: "button", onclick: () => givenDirect(g) }, "Déjà offert"));
      } else if (group) {
        ribbon = st === "given" ? { text: "Offert · commun", color: "var(--gold)" }
          : st === "bought" ? { text: "Acheté · commun", color: "var(--ok)" }
          : { text: "Cadeau commun", color: "var(--pine)" };
        if (owner) {
          actions.push(...progressButtons(g, st));
          if (st === "reserved") actions.push(h("button", { class: "secondary", type: "button", onclick: () => openGroup("total", g) }, "Prix total"));
          if (st !== "given") actions.push(h("button", { class: "secondary", type: "button", onclick: () => openGroup("mine", g) }, "Ma part"));
          if (st === "reserved") actions.push(h("button", { class: "link", type: "button", onclick: () => unclaim(g, true) }, "Annuler"));
        } else if (inGroup && st !== "given") {
          actions.push(h("button", { class: "secondary", type: "button", onclick: () => openGroup("mine", g) }, "Ma part"));
          if (st === "reserved") actions.push(h("button", { class: "link", type: "button", onclick: () => leaveGroup(g) }, "Me retirer"));
        } else if (st === "reserved") {
          actions.push(h("button", { class: "green", type: "button", onclick: () => openGroup("join", g) }, "Je participe"));
        }
      } else {
        const label = { reserved: "Réservé par ", bought: "Acheté par ", given: "Offert par " }[st];
        const color = { reserved: "#c27700", bought: "var(--ok)", given: "var(--gold)" }[st];
        ribbon = { text: label + nameOrMe(c.byUid), color };
        if (owner) {
          actions.push(...progressButtons(g, st));
          if (st === "reserved") {
            actions.push(h("button", { class: "green", type: "button", onclick: () => openGroup("create", g) }, "Passer à plusieurs"));
            actions.push(h("button", { class: "link", type: "button", onclick: () => unclaim(g) }, "Annuler"));
          }
        }
      }
      if (g.addedBy === me && st !== "given") actions.push(...ownerTools(g, uid));
      const secret = g.addedBy !== uid ? "Idée de " + nameOrMe(g.addedBy) + " · secrète" : null;
      return h("li", { class: "gift-card" + (st === "bought" ? " bought" : st === "given" ? " given" : "") },
        picture(g, ribbon, secret),
        h("div", { class: "body" },
          giftInfo(g),
          whenLine(g, c),
          group ? poolBlock(g, c) : null,
          actions.length ? h("div", { class: "actions" }, actions) : null));
    };

    const filter = h("input", { type: "checkbox", id: "hide-taken", onchange: e => { hideTaken = e.target.checked; renderPanel(); } });
    filter.checked = hideTaken;
    return [
      h("div", { class: "panel-head" },
        h("h2", {}, "Pour " + name),
        h("button", { class: "primary add-btn", type: "button", onclick: () => openGift(uid) }, "+ Suggérer une idée")),
      h("p", { class: "intro" }, name + " ne voit ni ce qui est réservé, ni les idées que vous ajoutez ici. Le lendemain de la date prévue, le cadeau lui est révélé."),
      gifts.length ? h("div", { class: "chips" },
        h("span", { class: "chip" }, h("i", { class: "dot", style: "--c:var(--gold)" }), h("b", {}, String(counts.free)), "à prendre"),
        h("span", { class: "chip" }, h("i", { class: "dot", style: "--c:#c27700" }), h("b", {}, String(counts.reserved)), "en cours"),
        h("span", { class: "chip" }, h("i", { class: "dot", style: "--c:var(--ok)" }), h("b", {}, String(counts.bought)), "acheté" + (counts.bought > 1 ? "s" : "")),
        h("span", { class: "chip" }, h("i", { class: "dot", style: "--c:var(--muted)" }), h("b", {}, String(counts.given)), "offert" + (counts.given > 1 ? "s" : "")),
        h("label", { class: "toggle chip", for: "hide-taken" }, filter, "Masquer ce qui est pris")) : null,
      list.length
        ? h("ul", { class: "grid" }, list.map(card))
        : gifts.length
          ? emptyBox(given.length && !hideTaken ? "Tout a été offert !" : "Tout a déjà été pris !")
          : emptyBox(name + " n'a encore rien ajouté.", "Suggérer une idée", () => openGift(uid)),
      given.length ? h("details", { class: "given-box" },
        h("summary", {}, "Déjà offerts (" + given.length + ")"),
        h("ul", { class: "grid" }, given.map(card))) : null
    ];
  }

  // ---------- Mes achats et comptes ----------
  function renderPurchases() {
    const all = Object.values(mine);
    const debts = [];
    for (const x of all) {
      const c = x.claim;
      if (!isGroup(c) || typeof c.total !== "number") continue;
      for (const p of split(c).parts) {
        if (p.uid === c.byUid || p.amount <= 0) continue;
        if (c.byUid === me || p.uid === me) debts.push({ x, p, payer: c.byUid });
      }
    }
    const owedToMe = debts.filter(d => d.payer === me && !d.p.repaid).reduce((s, d) => s + d.p.amount, 0);
    const iOwe = debts.filter(d => d.p.uid === me && !d.p.repaid).reduce((s, d) => s + d.p.amount, 0);
    const label = x => x.gift ? x.gift.title : "un cadeau retiré de la liste";

    const debtRows = debts
      .sort((a, b) => Number(a.p.repaid) - Number(b.p.repaid))
      .map(d => {
        const mineToGet = d.payer === me;
        const txt = mineToGet
          ? nameOf(d.p.uid) + " te doit"
          : "Tu dois à " + nameOf(d.payer);
        return h("li", { class: "debt " + (mineToGet ? "owed" : "owe") + (d.p.repaid ? " paid" : "") },
          avatar(mineToGet ? d.p.uid : d.payer, "sm"),
          h("div", { class: "txt" }, h("b", {}, txt),
            h("small", {}, label(d.x) + " pour " + nameOf(d.x.claim.recipientUid) + (d.p.repaid ? " · remboursé" : ""))),
          h("span", { class: "amt" }, money(d.p.amount)),
          mineToGet
            ? h("button", { class: d.p.repaid ? "secondary" : "green", type: "button", onclick: () => toggleRepaid(d.x.id, d.p.uid, !d.p.repaid) },
                d.p.repaid ? "Annuler" : "Remboursé")
            : null);
      });

    const done = all.filter(x => isRevealed(x.claim));
    const live = all.filter(x => !isRevealed(x.claim));
    const toBuy = live.filter(x => x.claim.byUid === me && x.claim.status !== "bought");
    const toGive = live.filter(x => x.claim.byUid === me && x.claim.status === "bought");
    const joined = live.filter(x => x.claim.byUid !== me);
    const card = x => {
      const c = x.claim, g = x.gift;
      const st = isRevealed(c) ? "given" : c.status === "bought" ? "bought" : "reserved";
      const actions = [];
      if (c.byUid === me && g) actions.push(...progressButtons(g, st));
      if (st === "reserved") {
        if (c.byUid === me) actions.push(h("button", { class: "link", type: "button", onclick: () => unclaim({ id: x.id }, isGroup(c)) }, "Annuler"));
        else if (g) actions.push(h("button", { class: "link", type: "button", onclick: () => leaveGroup(g) }, "Me retirer"));
      }
      const ribbon = { text: (st === "given" ? "Offert à " : "Pour ") + nameOf(c.recipientUid), color: st === "given" ? "var(--gold)" : colorOf(c.recipientUid) };
      return h("li", { class: "gift-card" + (st === "bought" ? " bought" : st === "given" ? " given" : "") },
        g ? picture(g, ribbon) : h("div", { class: "pic" }, giftArt("#999")),
        h("div", { class: "body" },
          g ? giftInfo(g) : h("span", { class: "g-title" }, "Cadeau retiré de la liste"),
          g ? whenLine(g, c) : null,
          isGroup(c) ? poolBlock(g || { id: x.id }, c) : null,
          actions.length ? h("div", { class: "actions" }, actions) : null));
    };
    const section = (title, list) => list.length ? [h("h3", { class: "section-title" }, title), h("ul", { class: "grid" }, list.map(card))] : [];

    return [
      h("div", { class: "panel-head" }, h("h2", {}, "Mes achats")),
      all.length ? null : emptyBox("Tu n'as encore rien réservé. Va sur la liste de quelqu'un pour choisir un cadeau."),
      debts.length ? [
        h("h3", { class: "section-title" }, "Les comptes"),
        h("div", { class: "chips" },
          h("span", { class: "chip" }, "On te doit ", h("b", {}, money(owedToMe))),
          h("span", { class: "chip" }, "Tu dois ", h("b", {}, money(iOwe)))),
        h("ul", { class: "debts" }, debtRows)
      ] : null,
      section("À acheter (" + toBuy.length + ")", toBuy),
      section("Acheté, à offrir (" + toGive.length + ")", toGive),
      section("Je participe", joined),
      section("Déjà offerts", done)
    ];
  }

  // ---------- Actions sur les réservations ----------
  const claimRef = id => doc(db, "claims", id);
  async function run(p, ok, denied) {
    try { await p; if (ok) toast(ok); }
    catch (err) { toast(err.code === "permission-denied" && denied ? denied : errMsg(err)); }
  }
  function reserveSolo(g, giveDate) {
    return run(setDoc(claimRef(g.id), {
      status: "reserved", byUid: me, recipientUid: g.recipientUid, updatedAt: serverTimestamp(),
      group: false, people: [me], shares: {}, giveDate, revealAt: revealAtOf(giveDate)
    }), "Réservé ! Retrouve-le dans « Mes achats ».", "Quelqu'un vient de le prendre.");
  }

  // Boîte de dialogue de la date : solo (réserver) | edit (changer la date)
  let dateCtx = null;
  function openDate(mode, g) {
    dateCtx = { mode, g };
    const c = currentClaim(g);
    $("date-title").textContent = mode === "solo" ? "Quand vas-tu l'offrir ?" : "Date à laquelle il sera offert";
    $("date-hint").textContent = "Le lendemain de cette date, " + nameOf(g.recipientUid) + " verra le cadeau dans ses cadeaux reçus. Avant, ça reste secret.";
    $("date-input").value = (c && c.giveDate) || defaultDateFor(g.recipientUid) || "";
    dateChips($("date-chips"), $("date-input"), g.recipientUid);
    $("dlg-date").showModal();
  }
  $("date-cancel").addEventListener("click", () => $("dlg-date").close());
  $("form-date").addEventListener("submit", async e => {
    e.preventDefault();
    if (!dateCtx) return;
    const giveDate = $("date-input").value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(giveDate)) return toast("Choisis une date.");
    const { mode, g } = dateCtx;
    $("dlg-date").close();
    if (mode === "solo") return reserveSolo(g, giveDate);
    const c = currentClaim(g);
    const patch = { giveDate, revealAt: revealAtOf(giveDate), updatedAt: serverTimestamp() };
    if (c && c.status === "given") patch.status = "bought";
    run(updateDoc(claimRef(g.id), patch), "Date enregistrée : " + niceDate(giveDate) + ".");
  });
  function setStatus(g, status) {
    return run(updateDoc(claimRef(g.id), { status, updatedAt: serverTimestamp() }),
      status === "bought" ? "Bravo, c'est noté comme acheté !"
      : status === "given" ? "Offert ! " + nameOf(g.recipientUid) + " le verra dans ses cadeaux reçus."
      : "C'est noté.");
  }
  async function givenDirect(g) {
    if (!await confirmBox("Ce cadeau a déjà été offert par toi ? " + nameOf(g.recipientUid) + " le verra dans ses cadeaux reçus.")) return;
    run(setDoc(claimRef(g.id), {
      status: "given", byUid: me, recipientUid: g.recipientUid, updatedAt: serverTimestamp(),
      group: false, people: [me], shares: {}, giveDate: todayIso(), revealAt: revealAtOf(todayIso())
    }), "C'est noté comme offert.", "Quelqu'un s'en occupe déjà.");
  }
  async function unclaim(g, group) {
    const text = group
      ? "Annuler le cadeau commun ? Les participations seront supprimées."
      : "Libérer ce cadeau ? Les autres pourront le prendre.";
    if (!await confirmBox(text)) return;
    run(deleteDoc(claimRef(g.id)));
  }
  async function leaveGroup(g) {
    if (!await confirmBox("Te retirer de ce cadeau commun ?")) return;
    run(updateDoc(claimRef(g.id), "people", arrayRemove(me), new FieldPath("shares", me), deleteField()), "Tu ne participes plus.");
  }
  function toggleRepaid(claimId, uid, value) {
    return run(updateDoc(claimRef(claimId), new FieldPath("shares", uid, "repaid"), value));
  }

  // Boîte de dialogue des cadeaux communs : create | join | mine | total
  let grp = null;
  function currentClaim(g) {
    return claims[g.id] || (mine[g.id] && mine[g.id].claim) || null;
  }
  function openGroup(mode, g) {
    grp = { mode, g };
    const c = currentClaim(g);
    const showTotal = mode === "create" || mode === "total";
    const showAmount = mode !== "total";
    $("grp-total-l").hidden = !showTotal;
    $("grp-date-box").hidden = mode !== "create";
    if (mode === "create") {
      $("grp-date").value = (c && c.byUid === me && c.giveDate) || defaultDateFor(g.recipientUid) || "";
      dateChips($("grp-date-chips"), $("grp-date"), g.recipientUid);
    }
    $("grp-amount-l").hidden = !showAmount;
    $("grp-total").value = showTotal ? String((c && c.total) ?? parseAmount(g.price) ?? "").replace(".", ",") : "";
    const myShare = c && c.shares && c.shares[me];
    $("grp-amount").value = myShare && typeof myShare.amount === "number" ? String(myShare.amount).replace(".", ",") : "";
    const titles = { create: "Cadeau à plusieurs", join: "Je participe", mine: "Ma participation", total: "Prix total" };
    $("grp-title").textContent = titles[mode];
    $("grp-hint").textContent = mode === "create"
      ? "Tu achètes le cadeau en magasin, les autres te remboursent leur part. Personne ne paie sur le site."
      : mode === "join" ? nameOf(c.byUid) + " paie en magasin. Tu lui rembourseras ta part."
      : mode === "total" ? "Le prix que tu as payé (ou vas payer). Les parts égales se recalculent toutes seules."
      : "Laisse vide pour une part égale, ou indique un montant fixe.";
    $("dlg-group").showModal();
  }
  $("grp-cancel").addEventListener("click", () => $("dlg-group").close());
  $("form-group").addEventListener("submit", async e => {
    e.preventDefault();
    if (!grp) return;
    const { mode, g } = grp;
    const c = currentClaim(g);
    const total = parseAmount($("grp-total").value);
    const amtRaw = $("grp-amount").value.trim();
    const amount = amtRaw ? parseAmount(amtRaw) : null;
    if (amtRaw && amount == null) return toast("Montant invalide.");
    const ref = claimRef(g.id);
    let p;
    if (mode === "create") {
      const giveDate = $("grp-date").value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(giveDate)) return toast("Indique quand le cadeau sera offert.");
      p = setDoc(ref, {
        status: "reserved", byUid: me, recipientUid: g.recipientUid, updatedAt: serverTimestamp(),
        group: true, total: total ?? null, people: [me], shares: { [me]: { amount, repaid: false } },
        giveDate, revealAt: revealAtOf(giveDate)
      });
    } else if (mode === "total") {
      p = updateDoc(ref, { total: total ?? null, updatedAt: serverTimestamp() });
    } else {
      const repaid = !!(c && c.shares && c.shares[me] && c.shares[me].repaid);
      p = updateDoc(ref, "people", arrayUnion(me), new FieldPath("shares", me), { amount, repaid }, "updatedAt", serverTimestamp());
    }
    try {
      await p;
      $("dlg-group").close();
      toast(mode === "create" ? "Cadeau commun créé ! Les autres peuvent participer." : mode === "join" ? "Merci, ta participation est notée." : "C'est noté.");
    } catch (err) {
      toast(err.code === "permission-denied" && mode === "create" ? "Quelqu'un vient de le prendre." : errMsg(err));
    }
  });

  async function removeGift(g) {
    if (!await confirmBox("Supprimer « " + g.title + " » ?")) return;
    run(deleteDoc(doc(db, "gifts", g.id)), "Supprimé.");
  }

  // ---------- Ajout / modification d'un cadeau ----------
  let giftFor = null, editing = null, photo = "";
  function setPreview() {
    const box = $("g-preview");
    const src = safePhoto(photo);
    box.replaceChildren(src ? h("img", { src, alt: "" }) : giftArt(colorOf(giftFor || "x")));
    $("g-photo-del").hidden = !src;
  }
  function openGift(uid, g = null) {
    giftFor = uid;
    editing = g;
    photo = g && g.photo ? g.photo : "";
    $("dlg-title").textContent = g ? "Modifier l'idée" : (uid === me ? "Ajouter une idée" : "Une idée pour " + nameOf(uid));
    $("dlg-hint").textContent = uid === me ? "" : nameOf(uid) + " ne verra pas cette idée.";
    $("g-title").value = g ? g.title : "";
    $("g-link").value = g ? g.link : "";
    $("g-price").value = g ? g.price : "";
    $("g-note").value = g ? g.note : "";
    $("g-file").value = "";
    setPreview();
    $("dlg-gift").showModal();
  }
  $("g-cancel").addEventListener("click", () => $("dlg-gift").close());
  $("g-photo-del").addEventListener("click", () => { photo = ""; setPreview(); });

  // Réduit la photo (≈ 100 ko) pour la stocker directement dans la base.
  async function compress(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
      for (const [max, q] of [[900, .75], [700, .65], [500, .6]]) {
        const r = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const cv = document.createElement("canvas");
        cv.width = Math.round(img.naturalWidth * r);
        cv.height = Math.round(img.naturalHeight * r);
        const ctx = cv.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        const data = cv.toDataURL("image/jpeg", q);
        if (data.length < 380000) return data;
      }
      throw new Error("trop grande");
    } finally { URL.revokeObjectURL(url); }
  }
  $("g-file").addEventListener("change", async e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    $("g-save").disabled = true;
    try { photo = await compress(f); setPreview(); }
    catch (err) { toast("Impossible de lire cette image."); }
    finally { $("g-save").disabled = false; }
  });

  $("form-gift").addEventListener("submit", async e => {
    e.preventDefault();
    const data = {
      title: $("g-title").value.trim(),
      link: $("g-link").value.trim(),
      price: $("g-price").value.trim(),
      note: $("g-note").value.trim(),
      photo: photo || ""
    };
    if (!data.title) return;
    $("g-save").disabled = true;
    try {
      if (editing) await updateDoc(doc(db, "gifts", editing.id), data);
      else await addDoc(collection(db, "gifts"), { ...data, recipientUid: giftFor, addedBy: me, createdAt: serverTimestamp() });
      $("dlg-gift").close();
      toast(editing ? "Modifié." : "Idée ajoutée !");
    } catch (err) { toast(errMsg(err)); }
    finally { $("g-save").disabled = false; }
  });
}
