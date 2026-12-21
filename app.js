import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, signOut,
  connectAuthEmulator
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc,
  query, where, onSnapshot, serverTimestamp, connectFirestoreEmulator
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
  let myClaims = [];        // pour la vue "Mes achats"
  let hideTaken = false;
  let editing = null;       // cadeau en cours de modification
  let unsubMembers = null;
  let unsubPanel = [];

  // ---------- Outils ----------
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }
  const nameOf = uid => (members[uid] && members[uid].name) || "Quelqu'un";
  const safeUrl = u => /^https?:\/\//i.test(u || "") ? u : null;
  const ts = d => (d.createdAt && d.createdAt.toMillis) ? d.createdAt.toMillis() : Date.now();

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
    $("who").hidden = view === "auth";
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
    try {
      await createUserWithEmailAndPassword(auth, email, pass);
    } catch (err) { toast(errMsg(err)); }
  });

  $("btn-reset").addEventListener("click", async () => {
    const email = $("auth-email").value.trim();
    if (!email) return toast("Indique d'abord ton e-mail.");
    try {
      await sendPasswordResetEmail(auth, email);
      toast("E-mail de réinitialisation envoyé (pense à regarder les spams).");
    } catch (err) { toast(errMsg(err)); }
  });

  $("btn-logout").addEventListener("click", () => signOut(auth));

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

  $("btn-rename").addEventListener("click", () => {
    $("rename-input").value = members[me] ? members[me].name : "";
    $("dlg-rename").showModal();
  });
  $("rename-cancel").addEventListener("click", () => $("dlg-rename").close());
  $("form-rename").addEventListener("submit", async e => {
    e.preventDefault();
    const name = $("rename-input").value.trim();
    if (!name) return;
    try {
      await updateDoc(doc(db, "users", me), { name });
      $("dlg-rename").close();
    } catch (err) { toast(errMsg(err)); }
  });

  onAuthStateChanged(auth, async user => {
    stopAll();
    if (!user) { me = null; return show("auth"); }
    me = user.uid;
    $("who-name").textContent = user.displayName || user.email || "";
    $("btn-rename").hidden = true;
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
    gifts = []; claims = {}; myClaims = [];
  }

  // ---------- Application ----------
  function startApp() {
    show("app");
    $("btn-rename").hidden = false;
    let first = true;
    unsubMembers = onSnapshot(collection(db, "users"), snap => {
      members = {};
      snap.forEach(d => { members[d.id] = { name: d.data().name }; });
      if (members[me]) $("who-name").textContent = members[me].name;
      if (first) { first = false; select(location.hash === "#mes-achats" ? "achats" : me); }
      else { renderPeople(); renderPanel(); }
    }, err => toast(errMsg(err)));
  }

  function renderPeople() {
    const ids = Object.keys(members).sort((a, b) =>
      a === me ? -1 : b === me ? 1 : nameOf(a).localeCompare(nameOf(b), "fr"));
    const nav = $("people");
    nav.replaceChildren(
      ...ids.map(id => h("button", {
        type: "button", class: id === me ? "me-chip" : null,
        "aria-pressed": String(selected === id), onclick: () => select(id)
      }, nameOf(id))),
      h("button", { type: "button", "aria-pressed": String(selected === "achats"), onclick: () => select("achats") }, "Mes achats")
    );
  }

  function select(id) {
    stopPanel();
    selected = id;
    history.replaceState(null, "", id === "achats" ? "#mes-achats" : location.pathname + location.search);
    renderPeople();
    const fail = err => toast(errMsg(err));
    if (id === "achats") {
      unsubPanel.push(onSnapshot(query(collection(db, "claims"), where("byUid", "==", me)), async snap => {
        const list = await Promise.all(snap.docs.map(async c => {
          let gift = null;
          try {
            const g = await getDoc(doc(db, "gifts", c.id));
            if (g.exists()) gift = { id: g.id, ...g.data() };
          } catch (e) { /* cadeau supprimé ou inaccessible */ }
          return { id: c.id, claim: c.data(), gift };
        }));
        if (selected !== "achats") return;
        myClaims = list;
        renderPanel();
      }, fail));
    } else if (id === me) {
      unsubPanel.push(onSnapshot(query(collection(db, "gifts"), where("recipientUid", "==", me), where("addedBy", "==", me)), snap => {
        gifts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        renderPanel();
      }, fail));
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
    renderPanel();
  }

  function giftBody(g) {
    const url = safeUrl(g.link);
    return [
      h("div", { class: "g-top" },
        h("span", { class: "g-title" }, g.title),
        g.price ? h("span", { class: "g-price" }, g.price) : null),
      g.note ? h("p", { class: "g-note" }, g.note) : null,
      url ? h("a", { class: "g-link", href: url, target: "_blank", rel: "noopener noreferrer" }, "Voir le lien ↗") : null
    ];
  }

  function renderPanel() {
    const panel = $("panel");
    if (selected === "achats") return panel.replaceChildren(...renderPurchases());
    if (selected === me) return panel.replaceChildren(...renderMine());
    if (selected && members[selected]) return panel.replaceChildren(...renderOther(selected));
    panel.replaceChildren();
  }

  // Ma liste : je ne vois ni les statuts, ni les idées des autres pour moi.
  function renderMine() {
    const list = gifts.slice().sort((a, b) => ts(a) - ts(b));
    return [
      h("div", { class: "panel-head" },
        h("h2", {}, "Ma liste"),
        h("button", { class: "primary", type: "button", onclick: () => openGift(me) }, "+ Ajouter une idée")),
      h("p", { class: "intro" }, "Ajoute ici ce qui te ferait plaisir. Pour garder la surprise, tu ne verras pas ce qui est réservé ou acheté, ni les idées que les autres ajoutent pour toi."),
      list.length
        ? h("ul", { class: "list" }, list.map(g => h("li", { class: "gift" },
            giftBody(g),
            h("div", { class: "g-actions" },
              h("button", { class: "secondary", type: "button", onclick: () => openGift(me, g) }, "Modifier"),
              h("button", { class: "secondary", type: "button", onclick: () => removeGift(g) }, "Supprimer")))))
        : h("div", { class: "empty" }, "Ta liste est vide pour l'instant. Ajoute ta première idée !")
    ];
  }

  function statusOf(g) {
    const c = claims[g.id];
    if (!c) return "free";
    return c.status === "bought" ? "bought" : "reserved";
  }

  function renderOther(uid) {
    const name = nameOf(uid);
    let list = gifts.slice().sort((a, b) => ts(a) - ts(b));
    const counts = { free: 0, reserved: 0, bought: 0 };
    list.forEach(g => counts[statusOf(g)]++);
    if (hideTaken) list = list.filter(g => statusOf(g) === "free" || (claims[g.id] && claims[g.id].byUid === me));

    const items = list.map(g => {
      const st = statusOf(g), c = claims[g.id];
      const mine = c && c.byUid === me;
      const label = st === "free" ? "Disponible"
        : (st === "bought" ? "Acheté par " : "Réservé par ") + (mine ? "moi" : nameOf(c.byUid));
      const actions = [];
      if (st === "free") {
        actions.push(h("button", { class: "primary", type: "button", onclick: () => claim(g, "reserved") }, "Je le réserve"));
        actions.push(h("button", { class: "secondary", type: "button", onclick: () => claim(g, "bought") }, "Je l'ai acheté"));
      } else if (mine && st === "reserved") {
        actions.push(h("button", { class: "primary", type: "button", onclick: () => claim(g, "bought") }, "Je l'ai acheté"));
        actions.push(h("button", { class: "secondary", type: "button", onclick: () => unclaim(g) }, "Annuler ma réservation"));
      } else if (mine && st === "bought") {
        actions.push(h("button", { class: "secondary", type: "button", onclick: () => unclaim(g) }, "Finalement non acheté"));
      }
      if (g.addedBy === me) {
        actions.push(h("button", { class: "secondary", type: "button", onclick: () => openGift(uid, g) }, "Modifier"));
        actions.push(h("button", { class: "secondary", type: "button", onclick: () => removeGift(g) }, "Supprimer"));
      }
      const secret = g.addedBy !== uid;
      return h("li", { class: "gift st-" + st },
        giftBody(g),
        h("div", { class: "g-meta" },
          h("span", { class: "status st-" + st }, label),
          secret ? [" · ", h("span", { class: "secret" }, "Idée de " + (g.addedBy === me ? "moi" : nameOf(g.addedBy)) + ", invisible pour " + name)] : null),
        actions.length ? h("div", { class: "g-actions" }, actions) : null);
    });

    const filter = h("input", { type: "checkbox", id: "hide-taken", onchange: e => { hideTaken = e.target.checked; renderPanel(); } });
    filter.checked = hideTaken;

    return [
      h("div", { class: "panel-head" },
        h("h2", {}, "Liste de " + name),
        h("button", { class: "primary", type: "button", onclick: () => openGift(uid) }, "+ Suggérer une idée")),
      h("p", { class: "intro" }, name + " ne voit pas ce qui est réservé ou acheté, ni les idées que vous ajoutez ici."),
      h("p", { class: "stats" },
        h("span", {}, h("b", {}, String(counts.free)), "disponible" + (counts.free > 1 ? "s" : "")),
        h("span", {}, h("b", {}, String(counts.reserved)), "réservé" + (counts.reserved > 1 ? "s" : "")),
        h("span", {}, h("b", {}, String(counts.bought)), "acheté" + (counts.bought > 1 ? "s" : ""))),
      gifts.length ? h("label", { class: "filter", for: "hide-taken" }, filter, "Masquer ce que les autres ont déjà pris") : null,
      items.length
        ? h("ul", { class: "list" }, items)
        : h("div", { class: "empty" }, gifts.length ? "Tout a déjà été pris !" : name + " n'a encore rien ajouté. Tu peux suggérer une idée.")
    ];
  }

  function renderPurchases() {
    const list = myClaims.slice().sort((a, b) =>
      nameOf(a.claim.recipientUid).localeCompare(nameOf(b.claim.recipientUid), "fr"));
    const todo = list.filter(x => x.claim.status === "reserved").length;
    return [
      h("div", { class: "panel-head" }, h("h2", {}, "Mes achats")),
      h("p", { class: "intro" }, list.length
        ? "Les cadeaux que tu as réservés ou achetés. Encore " + todo + " à acheter."
        : "Tu n'as encore rien réservé. Va sur la liste de quelqu'un pour choisir un cadeau."),
      list.length ? h("ul", { class: "list" }, list.map(x => {
        const st = x.claim.status === "bought" ? "bought" : "reserved";
        const g = x.gift;
        const ref = g || { id: x.id };
        return h("li", { class: "gift st-" + st },
          g ? giftBody(g) : h("div", { class: "g-title" }, "Cadeau retiré de la liste"),
          h("div", { class: "g-meta" },
            h("span", { class: "status st-" + st }, st === "bought" ? "Acheté" : "Réservé, à acheter"),
            " · pour " + nameOf(x.claim.recipientUid)),
          h("div", { class: "g-actions" },
            g && st === "reserved" ? h("button", { class: "primary", type: "button", onclick: () => claim(g, "bought") }, "Je l'ai acheté") : null,
            h("button", { class: "secondary", type: "button", onclick: () => unclaim(ref) }, st === "bought" ? "Finalement non acheté" : "Annuler ma réservation")));
      })) : null
    ];
  }

  // ---------- Actions ----------
  async function claim(g, status) {
    try {
      await setDoc(doc(db, "claims", g.id), {
        status, byUid: me, recipientUid: g.recipientUid, updatedAt: serverTimestamp()
      });
      toast(status === "bought" ? "Noté comme acheté." : "Réservé ! Il est dans « Mes achats ».");
    } catch (err) {
      toast(err.code === "permission-denied" ? "Quelqu'un vient de le prendre." : errMsg(err));
    }
  }

  async function unclaim(g) {
    if (!await confirmBox("Libérer ce cadeau ? Les autres pourront le prendre.")) return;
    try { await deleteDoc(doc(db, "claims", g.id)); }
    catch (err) { toast(errMsg(err)); }
  }

  async function removeGift(g) {
    if (!await confirmBox("Supprimer « " + g.title + " » ?")) return;
    try { await deleteDoc(doc(db, "gifts", g.id)); toast("Supprimé."); }
    catch (err) { toast(errMsg(err)); }
  }

  let giftFor = null;
  function openGift(uid, g = null) {
    giftFor = uid;
    editing = g;
    $("dlg-title").textContent = g ? "Modifier l'idée" : (uid === me ? "Ajouter une idée" : "Idée pour " + nameOf(uid));
    $("dlg-hint").textContent = uid === me ? "" : nameOf(uid) + " ne verra pas cette idée.";
    $("g-title").value = g ? g.title : "";
    $("g-link").value = g ? g.link : "";
    $("g-price").value = g ? g.price : "";
    $("g-note").value = g ? g.note : "";
    $("dlg-gift").showModal();
    $("g-title").focus();
  }
  $("g-cancel").addEventListener("click", () => $("dlg-gift").close());
  $("form-gift").addEventListener("submit", async e => {
    e.preventDefault();
    const data = {
      title: $("g-title").value.trim(),
      link: $("g-link").value.trim(),
      price: $("g-price").value.trim(),
      note: $("g-note").value.trim()
    };
    if (!data.title) return;
    try {
      if (editing) await updateDoc(doc(db, "gifts", editing.id), data);
      else await addDoc(collection(db, "gifts"), { ...data, recipientUid: giftFor, addedBy: me, createdAt: serverTimestamp() });
      $("dlg-gift").close();
    } catch (err) { toast(errMsg(err)); }
  });
}
