/* SI-NEX - app de una sola página, sin build.
   Backend: Supabase (Auth + Postgres con RLS). Sin configuración => modo demo local. */
(function () {
  "use strict";

  // ---------------------------------------------------------------- utilidades
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => "US$ " + Number(n || 0).toLocaleString("es-AR", { maximumFractionDigits: 0 });
  const moneyOrDash = (n) => (n === null || n === undefined || n === "" ? '<span class="muted">—</span>' : money(n));
  const isUrl = (u) => /^https?:\/\//i.test(String(u || ""));
  const fmtDate = (d) => (d ? new Date(d + "T00:00:00").toLocaleDateString("es-AR") : "");
  const today = () => new Date().toISOString().slice(0, 10);
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.add("hidden"), 2600);
  }

  const STAGES = [
    { id: "prospecto", label: "Prospecto" },
    { id: "contactado", label: "Contactado" },
    { id: "propuesta", label: "Propuesta enviada" },
    { id: "negociacion", label: "Negociación" },
    { id: "ganado", label: "Ganado" },
    { id: "perdido", label: "Perdido" },
    { id: "pausa", label: "En pausa" },
  ];
  const stageLabel = (id) => (STAGES.find((s) => s.id === id) || {}).label || id;
  const CLOSED = ["ganado", "perdido", "pausa"];
  const stageTag = (id) => `<span class="tag stage-${esc(id)}">${esc(stageLabel(id))}</span>`;

  // ---- Forecast: cuánto se espera cerrar por trimestre
  const DEFAULT_PROB = { prospecto: 10, contactado: 25, propuesta: 50, negociacion: 75 };
  const PROB_KEY = "nexcore_forecast_prob";
  function loadProb() {
    const prob = Object.assign({}, DEFAULT_PROB);
    try {
      const saved = JSON.parse(localStorage.getItem(PROB_KEY)) || {};
      Object.keys(prob).forEach((k) => Number.isFinite(saved[k]) && saved[k] >= 0 && saved[k] <= 100 && (prob[k] = saved[k]));
    } catch {}
    return prob;
  }
  // Un trimestre es un entero (año * 4 + 0..3), así se comparan y ordenan directo.
  const quarterOf = (date) => date.getFullYear() * 4 + Math.floor(date.getMonth() / 3);
  const quarterLabel = (q) => (q % 4) + 1 + "Q " + Math.floor(q / 4);
  // Trimestre de cierre: manda "Cierre estimado"; si no hay, el campo Quarter ("4Q", "Q1", "1Q 2027").
  // Sin año escrito, se toma el trimestre más cercano a la última interacción (en empate, el futuro).
  function dealQuarter(x) {
    if (x.close_date) return quarterOf(new Date(x.close_date + "T00:00:00"));
    const m = String(x.quarter || "").trim().match(/^(?:([1-4])\s*[QT]|[QT]\s*([1-4]))(?:[\s\/'-]*(20\d\d|\d\d))?$/i);
    if (!m) return null;
    const n = Number(m[1] || m[2]) - 1;
    if (m[3]) return (Number(m[3]) % 100 + 2000) * 4 + n;
    const ref = quarterOf(x.last_interaction ? new Date(x.last_interaction + "T00:00:00") : new Date(x.created_at || Date.now()));
    return [-1, 0, 1].map((dy) => (Math.floor(ref / 4) + dy) * 4 + n).reduce((a, b) => (Math.abs(b - ref) <= Math.abs(a - ref) ? b : a));
  }

  const ACT_TYPES = [
    { id: "llamada", label: "📞 Llamada" },
    { id: "reunion", label: "🤝 Reunión" },
    { id: "email", label: "✉️ Email" },
    { id: "tarea", label: "📌 Tarea" },
    { id: "nota", label: "📝 Nota" },
  ];
  const actLabel = (id) => (ACT_TYPES.find((s) => s.id === id) || {}).label || id;

  // Si venimos del enlace "olvidé mi contraseña", Supabase agrega type=recovery a la URL.
  const cameFromRecovery = /type=recovery/.test(location.hash + location.search);

  // ---------------------------------------------------------------- backend
  const cfg = window.CRM_CONFIG || {};
  const useSupabase = !!(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && window.supabase);

  function supabaseBackend() {
    // Sin bloqueo entre pestañas: una pestaña trabada no debe dejar en blanco a las demás.
    const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { lock: async (_name, _timeout, fn) => await fn() },
    });
    const ok = ({ data, error }) => {
      if (error) throw new Error(error.message);
      return data;
    };
    return {
      mode: "supabase",
      async getUser() {
        const { data } = await sb.auth.getSession();
        const u = data.session && data.session.user;
        if (!u) return null;
        const prof = await sb.from("profiles").select("role, full_name").eq("id", u.id).maybeSingle();
        return { id: u.id, email: u.email, role: (prof.data && prof.data.role) || "user" };
      },
      onAuthChange(cb) {
        // Importante: no llamar a Supabase dentro de este callback (traba el cliente).
        // Por eso se difiere con setTimeout.
        sb.auth.onAuthStateChange((ev) => {
          if (ev === "PASSWORD_RECOVERY") setTimeout(() => cb("recovery"), 0);
          else if (ev === "SIGNED_IN" || ev === "SIGNED_OUT") setTimeout(() => cb(ev), 0);
        });
      },
      async resetPassword(email) {
        ok(await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }));
      },
      async updatePassword(password) {
        ok(await sb.auth.updateUser({ password }));
      },
      async resendConfirm(email) {
        ok(await sb.auth.resend({ type: "signup", email, options: { emailRedirectTo: location.origin + location.pathname } }));
      },
      async signIn(email, password) {
        ok(await sb.auth.signInWithPassword({ email, password }));
      },
      async signUp(email, password, full_name) {
        const data = ok(
          await sb.auth.signUp({
            email,
            password,
            options: { data: { full_name }, emailRedirectTo: location.origin + location.pathname },
          })
        );
        return { needsConfirm: !data.session };
      },
      async signOut() {
        await sb.auth.signOut();
      },
      async list(table) {
        return ok(await sb.from(table).select("*").order("created_at", { ascending: false }));
      },
      async insert(table, row) {
        return ok(await sb.from(table).insert(row).select().single());
      },
      async update(table, id, row) {
        return ok(await sb.from(table).update(row).eq("id", id).select().single());
      },
      async remove(table, id) {
        ok(await sb.from(table).delete().eq("id", id));
      },
    };
  }

  // Modo demo: todo en localStorage, con usuarios separados (contraseña hasheada).
  function localBackend() {
    const K = "nexcore_crm_v1";
    const load = () => {
      try {
        return JSON.parse(localStorage.getItem(K)) || {};
      } catch {
        return {};
      }
    };
    const db = Object.assign({ users: [], session: null, companies: [], contacts: [], deals: [], activities: [] }, load());
    const save = () => localStorage.setItem(K, JSON.stringify(db));
    let listener = () => {};
    async function hash(s) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
      return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    const me = () => db.users.find((u) => u.id === db.session);
    const visible = (r) => {
      const u = me();
      return u && (r.owner_id === u.id || u.role === "admin");
    };
    return {
      mode: "local",
      async getUser() {
        const u = me();
        return u ? { id: u.id, email: u.email, role: u.role } : null;
      },
      onAuthChange(cb) {
        listener = cb;
      },
      async resetPassword() {
        throw new Error("En modo demo no se envían emails. Registrá un usuario nuevo.");
      },
      async updatePassword(password) {
        const u = me();
        if (!u) throw new Error("Sesión vencida");
        u.pass = await hash(u.email + ":" + password);
        save();
      },
      async resendConfirm() {},
      async signIn(email, password) {
        const u = db.users.find((x) => x.email === email.toLowerCase());
        if (!u || u.pass !== (await hash(email.toLowerCase() + ":" + password))) throw new Error("Email o contraseña incorrectos");
        db.session = u.id;
        save();
        listener();
      },
      async signUp(email, password, full_name) {
        email = email.toLowerCase();
        if (db.users.some((x) => x.email === email)) throw new Error("Ese email ya está registrado");
        // El primer usuario del navegador queda como admin.
        const u = { id: uuid(), email, full_name, role: db.users.length ? "user" : "admin", pass: await hash(email + ":" + password) };
        db.users.push(u);
        db.session = u.id;
        save();
        listener();
        return { needsConfirm: false };
      },
      async signOut() {
        db.session = null;
        save();
        listener();
      },
      async list(table) {
        return db[table].filter(visible).slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      },
      async insert(table, row) {
        const r = Object.assign({ id: uuid(), owner_id: db.session, created_at: new Date().toISOString() }, row);
        db[table].push(r);
        save();
        return r;
      },
      async update(table, id, row) {
        const r = db[table].find((x) => x.id === id && visible(x));
        if (!r) throw new Error("Sin permiso");
        Object.assign(r, row);
        save();
        return r;
      },
      async remove(table, id) {
        const i = db[table].findIndex((x) => x.id === id && visible(x));
        if (i < 0) throw new Error("Sin permiso");
        db[table].splice(i, 1);
        // simular "on delete set null"
        const refs = { companies: "company_id", contacts: "contact_id", deals: "deal_id" }[table];
        if (refs) ["contacts", "deals", "activities"].forEach((t) => db[t].forEach((x) => x[refs] === id && (x[refs] = null)));
        save();
      },
    };
  }

  const api = useSupabase ? supabaseBackend() : localBackend();

  // ---------------------------------------------------------------- estado
  let savedView = "tablero";
  try { savedView = localStorage.getItem("nexcore_deal_view") || "tablero"; } catch {}
  const state = { dealView: savedView, dealFilters: { stage: "", responsible: "", quarter: "" }, forecast: { responsible: "", period: "", prob: loadProb(), probOpen: false }, user: null, data: { companies: [], contacts: [], deals: [], activities: [] }, view: "inicio", q: "" };
  const byId = (table, id) => state.data[table].find((x) => x.id === id);
  const contactName = (c) => (c ? [c.first_name, c.last_name].filter(Boolean).join(" ") : "");

  async function loadAll() {
    const [companies, contacts, deals, activities] = await Promise.all(["companies", "contacts", "deals", "activities"].map((t) => api.list(t)));
    state.data = { companies, contacts, deals, activities };
  }

  // ---------------------------------------------------------------- formularios
  const opts = (table, labelFn) => () => [{ v: "", l: "— ninguno —" }].concat(state.data[table].map((r) => ({ v: r.id, l: labelFn(r) })));
  const ENTITIES = {
    contacts: {
      title: "Contacto",
      fields: [
        { k: "first_name", l: "Nombre", req: true },
        { k: "last_name", l: "Apellido" },
        { k: "email", l: "Email", type: "email" },
        { k: "phone", l: "Teléfono" },
        { k: "position", l: "Cargo" },
        { k: "company_id", l: "Empresa", type: "select", options: opts("companies", (r) => r.name) },
        { k: "notes", l: "Notas", type: "textarea", full: true },
      ],
    },
    companies: {
      title: "Empresa",
      fields: [
        { k: "name", l: "Nombre", req: true, full: true },
        { k: "industry", l: "Rubro" },
        { k: "phone", l: "Teléfono" },
        { k: "website", l: "Sitio web", full: true },
        { k: "notes", l: "Notas", type: "textarea", full: true },
      ],
    },
    deals: {
      title: "Negocio",
      fields: [
        { k: "title", l: "Título", req: true, full: true },
        { k: "company_id", l: "Cliente (empresa)", type: "select", options: opts("companies", (r) => r.name) },
        { k: "contact_id", l: "Contacto", type: "select", options: opts("contacts", contactName) },
        { k: "stage", l: "Estado", type: "select", options: () => STAGES.map((s) => ({ v: s.id, l: s.label })) },
        { k: "value", l: "Monto estimado (USD s/IVA)", type: "number" },
        { k: "brand", l: "Marca" },
        { k: "product", l: "Solución / Producto" },
        { k: "partner", l: "Partner que cotiza" },
        { k: "responsible", l: "Responsable" },
        { k: "last_interaction", l: "Última interacción", type: "date" },
        { k: "quarter", l: "Quarter", placeholder: "Ej: 1Q 2027" },
        { k: "close_date", l: "Cierre estimado", type: "date" },
        { k: "ref_number", l: "N° (ID planilla)", type: "number" },
        { k: "folder_url", l: "Link carpeta propuesta", type: "url", full: true, placeholder: "https://..." },
        { k: "notes", l: "Próximo paso / comentarios", type: "textarea", full: true },
      ],
    },
    activities: {
      title: "Actividad",
      fields: [
        { k: "subject", l: "Asunto", req: true, full: true },
        { k: "type", l: "Tipo", type: "select", options: () => ACT_TYPES.map((s) => ({ v: s.id, l: s.label })) },
        { k: "due_date", l: "Fecha", type: "date" },
        { k: "contact_id", l: "Contacto", type: "select", options: opts("contacts", contactName) },
        { k: "deal_id", l: "Negocio", type: "select", options: opts("deals", (r) => r.title) },
        { k: "done", l: "Completada", type: "checkbox" },
        { k: "notes", l: "Notas", type: "textarea", full: true },
      ],
    },
  };

  let modalCtx = null;
  function openForm(table, record, defaults) {
    const ent = ENTITIES[table];
    const r = record || defaults || {};
    modalCtx = { table, record };
    $("#modal-title").textContent = (record ? "Editar " : "Nuevo ") + ent.title.toLowerCase();
    $("#modal-fields").innerHTML = ent.fields
      .map((f) => {
        const v = r[f.k] ?? "";
        const cls = f.full ? ' class="full"' : "";
        const req = f.req ? " required" : "";
        if (f.type === "select") {
          const o = f.options().map((x) => `<option value="${esc(x.v)}"${x.v === v ? " selected" : ""}>${esc(x.l)}</option>`).join("");
          return `<label${cls}>${f.l}<select name="${f.k}">${o}</select></label>`;
        }
        if (f.type === "textarea") return `<label${cls}>${f.l}<textarea name="${f.k}">${esc(v)}</textarea></label>`;
        if (f.type === "checkbox") return `<label class="check${f.full ? " full" : ""}"><input type="checkbox" name="${f.k}"${v ? " checked" : ""}/> ${f.l}</label>`;
        const ph = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : "";
        return `<label${cls}>${f.l}<input name="${f.k}" type="${f.type || "text"}" value="${esc(v)}"${req}${ph}${f.type === "number" ? ' min="0" step="any"' : ""}/></label>`;
      })
      .join("");
    $("#modal-delete").classList.toggle("hidden", !record);
    $("#modal-error").classList.add("hidden");
    $("#modal").showModal();
    const first = $("#modal-fields input, #modal-fields select");
    if (first) first.focus();
  }

  function readForm() {
    const ent = ENTITIES[modalCtx.table];
    const form = $("#modal-form");
    const row = {};
    ent.fields.forEach((f) => {
      const el = form.elements[f.k];
      if (f.type === "checkbox") row[f.k] = el.checked;
      else if (f.type === "number") row[f.k] = el.value === "" ? null : Number(el.value);
      else row[f.k] = el.value.trim() === "" ? null : el.value.trim();
    });
    return row;
  }

  $("#modal-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const { table, record } = modalCtx;
    try {
      const row = readForm();
      if (record) await api.update(table, record.id, row);
      else await api.insert(table, row);
      $("#modal").close();
      toast("Guardado");
      await refresh();
    } catch (err) {
      showModalError(err);
    }
  });
  // El formulario está en la capa superior (showModal), así que el error se muestra dentro de él.
  function showModalError(err) {
    const raw = String((err && err.message) || err);
    let txt = raw;
    if (/multiple \(or no\) rows|0 rows|Cannot coerce/i.test(raw)) txt = "No tenés permiso para modificar este registro (pertenece a otro usuario).";
    else if (/row-level security/i.test(raw)) txt = "No tenés permiso para guardar este registro.";
    else if (/Failed to fetch|NetworkError/i.test(raw)) txt = "No hay conexión con la base de datos. Revisá tu internet o que Supabase esté activo.";
    else if (/JWT|expired|not authenticated/i.test(raw)) txt = "Tu sesión venció. Cerrá sesión y volvé a ingresar.";
    else if (/check constraint/i.test(raw)) txt = "Algún valor no es válido para la base de datos (" + raw + ").";
    const el = $("#modal-error");
    el.textContent = "No se pudo guardar: " + txt + (txt === raw ? "" : "  [Detalle: " + raw + "]");
    el.classList.remove("hidden");
    el.scrollIntoView({ block: "nearest" });
    console.error("Error al guardar", err);
  }
  $("#modal-cancel").addEventListener("click", () => $("#modal").close());
  $("#modal-delete").addEventListener("click", async () => {
    const { table, record } = modalCtx;
    if (!confirm("¿Eliminar este registro?")) return;
    try {
      await api.remove(table, record.id);
      $("#modal").close();
      toast("Eliminado");
      await refresh();
    } catch (err) {
      showModalError(err);
    }
  });

  // ---------------------------------------------------------------- vistas
  const match = (...vals) => {
    const q = state.q.toLowerCase();
    return !q || vals.some((v) => String(v ?? "").toLowerCase().includes(q));
  };

  function table(headers, rows, tableName) {
    if (!rows.length) return `<div class="panel"><div class="empty">No hay registros todavía. Tocá “+ Nuevo” para crear uno.</div></div>`;
    return `<div class="panel"><table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows
      .map((r) => `<tr data-table="${tableName}" data-id="${r.id}">${r.cells.map((c) => `<td>${c}</td>`).join("")}</tr>`)
      .join("")}</tbody></table></div>`;
  }

  const VIEWS = {
    inicio: {
      title: "Inicio",
      newTable: "deals",
      render() {
        const d = state.data;
        const open = d.deals.filter((x) => !CLOSED.includes(x.stage));
        const won = d.deals.filter((x) => x.stage === "ganado");
        const pending = d.activities.filter((a) => !a.done).sort((a, b) => (a.due_date || "9") < (b.due_date || "9") ? -1 : 1);
        const sum = (arr) => arr.reduce((s, x) => s + Number(x.value || 0), 0);
        const cards = [
          ["Contactos", d.contacts.length],
          ["Empresas", d.companies.length],
          ["Negocios abiertos", open.length],
          ["Pipeline abierto", money(sum(open))],
          ["Ganado", money(sum(won))],
          ["Tareas pendientes", pending.length],
        ];
        const t = today();
        return `
          <div class="cards">${cards.map(([l, v]) => `<div class="card"><div class="label">${l}</div><div class="value">${v}</div></div>`).join("")}</div>
          <div class="grid-2">
            <div class="panel"><h3>Próximas actividades</h3>${
              pending.length
                ? `<table><tbody>${pending
                    .slice(0, 8)
                    .map((a) => `<tr data-table="activities" data-id="${a.id}"><td>${actLabel(a.type)}</td><td>${esc(a.subject)}</td><td>${
                      a.due_date ? `<span class="tag ${a.due_date < t ? "late" : ""}">${fmtDate(a.due_date)}</span>` : ""
                    }</td></tr>`)
                    .join("")}</tbody></table>`
                : `<div class="empty">Nada pendiente 🎉</div>`
            }</div>
            <div class="panel"><h3>Pipeline por etapa</h3><table><tbody>${STAGES.map((s) => {
              const ds = d.deals.filter((x) => x.stage === s.id);
              return `<tr onclick="location.hash='#/negocios'"><td>${stageTag(s.id)}</td><td>${ds.length}</td><td>${money(sum(ds))}</td></tr>`;
            }).join("")}</tbody></table></div>
          </div>`;
      },
    },
    negocios: {
      title: "Negocios",
      newTable: "deals",
      filtered() {
        const f = state.dealFilters;
        return state.data.deals.filter((x) => {
          const c = byId("contacts", x.contact_id);
          const co = byId("companies", x.company_id);
          if (f.stage && x.stage !== f.stage) return false;
          if (f.responsible && (x.responsible || "") !== f.responsible) return false;
          if (f.quarter && (x.quarter || "") !== f.quarter) return false;
          return match(x.title, contactName(c), co && co.name, x.notes, x.brand, x.product, x.partner, x.responsible, x.quarter, x.ref_number);
        });
      },
      render() {
        const deals = this.filtered();
        const f = state.dealFilters;
        const uniq = (k) => [...new Set(state.data.deals.map((x) => x[k]).filter(Boolean))].sort();
        const sel = (k, label, list) =>
          `<select data-filter="${k}"><option value="">${label}</option>${list
            .map((o) => `<option value="${esc(o.v)}"${f[k] === o.v ? " selected" : ""}>${esc(o.l)}</option>`)
            .join("")}</select>`;
        const total = deals.reduce((a, x) => a + Number(x.value || 0), 0);
        const toolbar = `<div class="toolbar">
          <div class="seg">
            <button data-dview="tablero" class="${state.dealView === "tablero" ? "on" : ""}">Tablero</button>
            <button data-dview="lista" class="${state.dealView === "lista" ? "on" : ""}">Lista</button>
          </div>
          ${state.dealView === "lista" ? sel("stage", "Todos los estados", STAGES.map((s) => ({ v: s.id, l: s.label }))) : ""}
          ${sel("responsible", "Todos los responsables", uniq("responsible").map((v) => ({ v, l: v })))}
          ${sel("quarter", "Todos los quarters", uniq("quarter").map((v) => ({ v, l: v })))}
          <span class="toolbar-sum">${deals.length} negocios · ${money(total)}</span>
        </div>`;
        if (state.dealView === "lista") {
          const rows = deals
            .slice()
            .sort((a, b) => (Number(a.ref_number) || 9999) - (Number(b.ref_number) || 9999))
            .map((x) => {
              const c = byId("contacts", x.contact_id);
              const co = byId("companies", x.company_id);
              return {
                id: x.id,
                cells: [
                  esc(x.ref_number ?? ""),
                  `<b>${esc(co ? co.name : "")}</b>`,
                  esc(contactName(c)),
                  stageTag(x.stage),
                  esc(x.brand),
                  esc(x.product),
                  esc(x.partner),
                  `<span class="num">${moneyOrDash(x.value)}</span>`,
                  fmtDate(x.last_interaction),
                  esc(x.quarter),
                  esc(x.responsible),
                  isUrl(x.folder_url) ? `<a class="folder" href="${esc(x.folder_url)}" target="_blank" rel="noopener">Abrir</a>` : "",
                  `<span class="clip" title="${esc(x.notes)}">${esc(x.notes)}</span>`,
                ],
              };
            });
          return toolbar + table(["N°", "Cliente", "Contacto", "Estado", "Marca", "Solución / Producto", "Partner", "Monto USD", "Últ. interacción", "Q", "Responsable", "Carpeta", "Próximo paso"], rows, "deals");
        }
        return toolbar + `<p class="muted small">Arrastrá las tarjetas entre columnas para cambiar el estado.</p><div class="kanban">${STAGES.map((s) => {
          const ds = deals.filter((x) => x.stage === s.id);
          return `<div class="column" data-stage="${s.id}">
            <div class="column-head"><span>${s.label}</span><span class="muted">${ds.length}</span></div>
            <div class="column-sum">${money(ds.reduce((a, x) => a + Number(x.value || 0), 0))}</div>
            ${ds
              .map((x) => {
                const c = byId("contacts", x.contact_id);
                const co = byId("companies", x.company_id);
                const meta = [x.brand, x.responsible, x.quarter].filter(Boolean).join(" · ");
                return `<div class="deal" draggable="true" data-table="deals" data-id="${x.id}">
                  <div class="co">${esc(co ? co.name : "")}</div>
                  <div class="t">${esc(x.product || x.title)}</div>
                  <div class="v">${x.value === null || x.value === undefined ? '<span class="muted">Sin monto</span>' : money(x.value)}</div>
                  ${contactName(c) ? `<div class="s">${esc(contactName(c))}</div>` : ""}
                  ${meta ? `<div class="s">${esc(meta)}</div>` : ""}
                  ${x.last_interaction ? `<div class="s">Últ. interacción: ${fmtDate(x.last_interaction)}</div>` : ""}
                  ${isUrl(x.folder_url) ? `<a class="folder" href="${esc(x.folder_url)}" target="_blank" rel="noopener">📁 Carpeta</a>` : ""}
                </div>`;
              })
              .join("")}
          </div>`;
        }).join("")}</div>`;
      },
      after() {
        document.querySelectorAll("[data-dview]").forEach((b) =>
          b.addEventListener("click", () => {
            state.dealView = b.dataset.dview;
            if (state.dealView === "tablero") state.dealFilters.stage = "";
            try { localStorage.setItem("nexcore_deal_view", state.dealView); } catch {}
            render();
          })
        );
        document.querySelectorAll("[data-filter]").forEach((el) =>
          el.addEventListener("change", () => {
            state.dealFilters[el.dataset.filter] = el.value;
            render();
          })
        );
        document.querySelectorAll(".deal").forEach((el) =>
          el.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", el.dataset.id))
        );
        document.querySelectorAll(".column").forEach((col) => {
          col.addEventListener("dragover", (e) => {
            e.preventDefault();
            col.classList.add("drag-over");
          });
          col.addEventListener("dragleave", () => col.classList.remove("drag-over"));
          col.addEventListener("drop", async (e) => {
            e.preventDefault();
            col.classList.remove("drag-over");
            const id = e.dataTransfer.getData("text/plain");
            const deal = byId("deals", id);
            if (!deal || deal.stage === col.dataset.stage) return;
            try {
              await api.update("deals", id, { stage: col.dataset.stage });
              toast("Movido a " + stageLabel(col.dataset.stage));
              await refresh();
            } catch (err) {
              toast("Error: " + err.message);
            }
          });
        });
      },
    },
    forecast: {
      title: "Forecast",
      newTable: "deals",
      // Un renglón por negocio ganado o abierto. Perdidos y en pausa no entran.
      rows() {
        const { responsible, prob } = state.forecast;
        const now = new Date();
        const current = quarterOf(now);
        return state.data.deals
          .filter((x) => x.stage === "ganado" || x.stage in prob)
          .filter((x) => !responsible || (x.responsible || "") === responsible)
          .map((x) => {
            const won = x.stage === "ganado";
            const q = dealQuarter(x);
            const pct = won ? 100 : prob[x.stage];
            const value = Number(x.value || 0);
            const late = !won && q !== null && (q < current || (!!x.close_date && new Date(x.close_date + "T23:59:59") < now));
            return { x, won, q, pct, value, weighted: (value * pct) / 100, late, period: q === null ? "sin-fecha" : late ? "atrasados" : String(q) };
          })
          .filter(({ x }) => {
            const co = byId("companies", x.company_id);
            return match(x.title, contactName(byId("contacts", x.contact_id)), co && co.name, x.notes, x.brand, x.product, x.partner, x.responsible, x.quarter, x.ref_number);
          });
      },
      render() {
        const f = state.forecast;
        const rows = this.rows();
        const current = quarterOf(new Date());
        const sum = (list, k) => list.reduce((a, r) => a + r[k], 0);
        const plural = (n) => n + (n === 1 ? " negocio" : " negocios");
        const summary = (period) => {
          const all = rows.filter((r) => r.period === period);
          const open = all.filter((r) => !r.won);
          return { period, n: all.length, openN: open.length, won: sum(all.filter((r) => r.won), "value"), open: sum(open, "value"), weighted: sum(open, "weighted"), total: sum(all, "weighted") };
        };
        const periodLabel = (p) => (p === "atrasados" ? "Atrasados" : p === "sin-fecha" ? "Sin fecha" : quarterLabel(Number(p)));

        // Indicadores
        const now = summary(String(current));
        const late = summary("atrasados");
        const next = rows.filter((r) => !r.won && !r.late && r.q > current);
        const cards = [
          [`Forecast ${quarterLabel(current)}`, money(now.total), "Ganado + abierto ponderado"],
          [`Ganado ${quarterLabel(current)}`, money(now.won), plural(now.n - now.openN)],
          ["Próximos trimestres", money(sum(next, "weighted")), plural(next.length) + ", ponderado"],
          ["Atrasados", money(late.weighted), plural(late.n) + ", ponderado", late.n ? "danger" : ""],
        ];

        // Gráfico: del trimestre más viejo con datos (hasta 3 atrás) a 3 adelante
        const withData = new Set(rows.map((r) => r.period));
        let from = current - 3;
        while (from < current && !withData.has(String(from))) from++;
        const cols = [];
        for (let q = from; q <= current + 3; q++) cols.push(summary(String(q)));
        const max = Math.max(...cols.map((c) => c.total));
        const amount = (n) => Math.round(n).toLocaleString("es-AR");
        const short = (n) => (n >= 1e6 ? (n / 1e6).toLocaleString("es-AR", { maximumFractionDigits: 1 }) + " M" : amount(n));
        const chart = `<div class="panel fc-chart"><h3>Forecast por trimestre <span class="muted small">US$</span></h3>
          <div class="fc-legend"><span><i class="won"></i>Ganado</span><span><i class="weighted"></i>Abierto ponderado</span></div>
          ${
            max > 0
              ? `<div class="fc-plot">${cols
                  .map((c) => {
                    const seg = (k) => (c[k] > 0 ? `<i class="${k}" style="flex-grow:${c[k]}"></i>` : "");
                    const text = `${periodLabel(c.period)}: forecast ${money(c.total)}, ganado ${money(c.won)}, abierto ponderado ${money(c.weighted)}, abierto sin ponderar ${money(c.open)}`;
                    return `<div class="fc-col${c.period === String(current) ? " current" : ""}" tabindex="0" role="img" aria-label="${esc(text)}" data-tip="${c.period}">
                      <div class="fc-bar"><b>${c.total > 0 ? short(c.total) : "0"}</b><div class="fc-stack" style="height:${((c.total / max) * 180).toFixed(1)}px">${seg("weighted")}${seg("won")}</div></div>
                      <span>${periodLabel(c.period)}</span></div>`;
                  })
                  .join("")}</div><div class="fc-tip hidden" id="fc-tip"></div>`
              : `<div class="empty">Todavía no hay montos para mostrar en estos trimestres.</div>`
          }</div>`;
        this.cols = cols;

        // Resumen por período
        const order = [...withData].filter((p) => /^\d+$/.test(p)).sort((a, b) => a - b);
        const periods = ["atrasados", "sin-fecha"].filter((p) => withData.has(p));
        const all = order.concat(periods);
        if (f.period && !withData.has(f.period)) f.period = "";
        const periodTable = `<div class="panel fc-periods"><h3>Resumen por período <span class="muted small">US$</span></h3>${
          all.length
            ? `<table><thead><tr><th>Período</th><th class="r">Ganado</th><th class="r">Abierto</th><th class="r">Ponderado</th><th class="r">Forecast</th></tr></thead><tbody>${all
                .map(summary)
                .map(
                  (s) => `<tr data-fc-period="${s.period}" class="${f.period === s.period ? "sel" : ""}"><td>${
                    s.period === "atrasados" ? '<span class="tag late">Atrasados</span>' : periodLabel(s.period)
                  }</td>${["won", "open", "weighted"].map((k) => `<td class="r">${amount(s[k])}</td>`).join("")}<td class="r"><b>${amount(s.total)}</b></td></tr>`
                )
                .join("")}</tbody></table>`
            : `<div class="empty">No hay negocios para el forecast.</div>`
        }</div>`;

        // Filtros y probabilidades
        const responsibles = [...new Set(state.data.deals.map((x) => x.responsible).filter(Boolean))].sort();
        const option = (v, l, cur) => `<option value="${esc(v)}"${cur === v ? " selected" : ""}>${esc(l)}</option>`;
        const list = rows
          .filter((r) => (f.period ? r.period === f.period : !r.won))
          .sort((a, b) => (a.q ?? Infinity) - (b.q ?? Infinity) || b.weighted - a.weighted || 0);
        const noValue = rows.filter((r) => !r.won && !r.value).length;
        const filters = `<div class="toolbar"><select data-fc="responsible" aria-label="Responsable">${option("", "Todos los responsables", f.responsible)}${responsibles.map((r) => option(r, r, f.responsible)).join("")}</select></div>`;
        const probs = `<details class="panel fc-prob"${f.probOpen ? " open" : ""}><summary>Probabilidad de cierre por estado</summary>
          <div class="fc-prob-body">${STAGES.filter((s) => s.id in f.prob)
            .map((s) => `<label>${s.label} (%)<input type="number" min="0" max="100" step="5" data-prob="${s.id}" value="${f.prob[s.id]}" /></label>`)
            .join("")}<button type="button" class="btn ghost small" id="fc-reset">Restablecer</button></div>
          <p class="muted small">El ponderado es el monto multiplicado por esta probabilidad. Ganado cuenta al 100%; Perdido y En pausa no suman. Se guarda en este navegador.</p></details>`;
        const dealRows = list.map(({ x, pct, value, weighted, late: isLate, q }) => {
          const co = byId("companies", x.company_id);
          return {
            id: x.id,
            cells: [
              `<b>${esc(co ? co.name : "")}</b>`,
              `<span class="clip">${esc(x.product || x.title)}</span>`,
              stageTag(x.stage),
              q === null ? '<span class="muted">Sin fecha</span>' : `${quarterLabel(q)}${isLate ? ' <span class="tag late">Atrasado</span>' : ""}`,
              `<span class="num">${value ? money(value) : '<span class="muted">Sin monto</span>'}</span>`,
              `<span class="num">${pct}%</span>`,
              `<span class="num">${value ? money(weighted) : '<span class="muted">—</span>'}</span>`,
              esc(x.responsible),
            ],
          };
        });
        return `${filters}
          <div class="cards fc-cards">${cards.map(([l, v, sub, cls]) => `<div class="card"><div class="label">${l}</div><div class="value ${cls || ""}">${v}</div><div class="muted small">${sub}</div></div>`).join("")}</div>
          <div class="grid-2 fc-grid">${chart}${periodTable}</div>
          ${probs}
          <div class="toolbar"><select data-fc="period" aria-label="Período">${option("", "Negocios abiertos", f.period)}${all.map((p) => option(p, periodLabel(p), f.period)).join("")}</select>
            <span class="toolbar-sum">${plural(list.length)} · ${money(sum(list, "weighted"))} ponderado${noValue ? ` · ${noValue} sin monto` : ""}</span></div>
          <div class="fc-deals">${dealRows.length ? table(["Cliente", "Solución / Producto", "Estado", "Cierre", "Monto USD", "Prob.", "Ponderado", "Responsable"], dealRows, "deals") : `<div class="panel"><div class="empty">Ningún negocio coincide con la búsqueda o los filtros.</div></div>`}</div>`;
      },
      after() {
        const f = state.forecast;
        const saveProb = () => {
          try { localStorage.setItem(PROB_KEY, JSON.stringify(f.prob)); } catch {}
          render();
        };
        document.querySelectorAll("[data-fc]").forEach((el) =>
          el.addEventListener("change", () => {
            f[el.dataset.fc] = el.value;
            render();
          })
        );
        document.querySelectorAll("[data-fc-period]").forEach((el) =>
          el.addEventListener("click", () => {
            f.period = f.period === el.dataset.fcPeriod ? "" : el.dataset.fcPeriod;
            render();
          })
        );
        $(".fc-prob").addEventListener("toggle", (e) => (f.probOpen = e.target.open));
        document.querySelectorAll("[data-prob]").forEach((el) =>
          el.addEventListener("change", () => {
            if (el.value !== "") f.prob[el.dataset.prob] = Math.min(100, Math.max(0, Number(el.value)));
            saveProb();
          })
        );
        $("#fc-reset").addEventListener("click", () => {
          f.prob = Object.assign({}, DEFAULT_PROB);
          saveProb();
        });
        const tip = $("#fc-tip");
        document.querySelectorAll("[data-tip]").forEach((el) => {
          const show = () => {
            const c = this.cols.find((x) => x.period === el.dataset.tip);
            tip.innerHTML = `<b>${quarterLabel(Number(c.period))}</b>${[["Ganado", c.won, "won"], ["Abierto ponderado", c.weighted, "weighted"], ["Abierto sin ponderar", c.open, ""]]
              .map(([l, v, k]) => `<div><i class="${k}"></i><strong>${money(v)}</strong> ${l}</div>`)
              .join("")}`;
            tip.classList.remove("hidden");
            const box = tip.parentElement;
            // Al costado de la columna, para no taparla; a la izquierda si no entra a la derecha.
            const right = el.offsetLeft + el.offsetWidth;
            const left = right + tip.offsetWidth + 8 <= box.clientWidth ? right : el.offsetLeft - tip.offsetWidth;
            tip.style.left = Math.max(8, left) + "px";
          };
          const hide = () => tip.classList.add("hidden");
          el.addEventListener("pointerenter", show);
          el.addEventListener("focus", show);
          el.addEventListener("pointerleave", hide);
          el.addEventListener("blur", hide);
        });
      },
    },
    contactos: {
      title: "Contactos",
      newTable: "contacts",
      render() {
        const rows = state.data.contacts
          .map((c) => ({ c, co: byId("companies", c.company_id) }))
          .filter(({ c, co }) => match(contactName(c), c.email, c.phone, c.position, co && co.name))
          .map(({ c, co }) => ({
            id: c.id,
            cells: [esc(contactName(c)), esc(c.email), esc(c.phone), esc(c.position), esc(co ? co.name : "")],
          }));
        return table(["Nombre", "Email", "Teléfono", "Cargo", "Empresa"], rows, "contacts");
      },
    },
    empresas: {
      title: "Empresas",
      newTable: "companies",
      render() {
        const rows = state.data.companies
          .filter((c) => match(c.name, c.industry, c.phone, c.website))
          .map((c) => ({
            id: c.id,
            cells: [
              esc(c.name),
              esc(c.industry),
              esc(c.phone),
              String(state.data.contacts.filter((x) => x.company_id === c.id).length),
              money(state.data.deals.filter((x) => x.company_id === c.id && x.stage !== "perdido").reduce((a, x) => a + Number(x.value || 0), 0)),
            ],
          }));
        return table(["Nombre", "Rubro", "Teléfono", "Contactos", "Negocios"], rows, "companies");
      },
    },
    actividades: {
      title: "Actividades",
      newTable: "activities",
      render() {
        const t = today();
        const rows = state.data.activities
          .slice()
          .sort((a, b) => (a.done - b.done) || ((a.due_date || "9") < (b.due_date || "9") ? -1 : 1))
          .filter((a) => {
            const c = byId("contacts", a.contact_id);
            const d = byId("deals", a.deal_id);
            return match(a.subject, a.type, contactName(c), d && d.title, a.notes);
          })
          .map((a) => {
            const c = byId("contacts", a.contact_id);
            const d = byId("deals", a.deal_id);
            const status = a.done
              ? `<span class="tag done">Hecha</span>`
              : a.due_date && a.due_date < t
              ? `<span class="tag late">Vencida</span>`
              : `<span class="tag">Pendiente</span>`;
            return { id: a.id, cells: [actLabel(a.type), esc(a.subject), fmtDate(a.due_date), esc(contactName(c)), esc(d ? d.title : ""), status] };
          });
        return table(["Tipo", "Asunto", "Fecha", "Contacto", "Negocio", "Estado"], rows, "activities");
      },
    },
  };

  function render() {
    const v = VIEWS[state.view] || VIEWS.inicio;
    $("#view-title").textContent = v.title;
    $("#search").classList.toggle("hidden", state.view === "inicio");
    document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === state.view));
    $("#view").innerHTML = v.render();
    if (v.after) v.after();
  }

  $("#view").addEventListener("click", (e) => {
    if (e.target.closest("a[href]")) return; // links (ej: carpeta) no abren el formulario
    const el = e.target.closest("[data-table][data-id]");
    if (!el) return;
    const rec = byId(el.dataset.table, el.dataset.id);
    if (rec) openForm(el.dataset.table, rec);
  });
  $("#new-btn").addEventListener("click", () => {
    const v = VIEWS[state.view] || VIEWS.inicio;
    openForm(v.newTable, null, v.newTable === "deals" ? { stage: "prospecto", last_interaction: today() } : v.newTable === "activities" ? { type: "tarea", due_date: today() } : {});
  });
  $("#search").addEventListener("input", (e) => {
    state.q = e.target.value;
    render();
  });
  window.addEventListener("hashchange", () => {
    state.view = (location.hash.replace("#/", "") || "inicio").split("?")[0];
    state.q = "";
    $("#search").value = "";
    if (state.user) render();
  });

  async function refresh() {
    await loadAll();
    render();
  }

  // ---------------------------------------------------------------- login
  // Modos: login | signup | forgot (pedir email) | recovery (elegir contraseña nueva)
  let authMode = "login";
  const AUTH_TEXT = {
    login: { title: "Ingresar", sub: "Ingresá con tu usuario", btn: "Ingresar" },
    signup: { title: "Crear cuenta", sub: "Creá tu usuario", btn: "Crear cuenta" },
    forgot: { title: "Recuperar contraseña", sub: "Te enviamos un email con un enlace para elegir una contraseña nueva.", btn: "Enviar enlace" },
    recovery: { title: "Nueva contraseña", sub: "Elegí tu nueva contraseña.", btn: "Guardar contraseña" },
  };
  function setAuthMode(mode) {
    authMode = mode;
    const t = AUTH_TEXT[mode];
    const f = $("#auth-form").elements;
    $("#auth-title").textContent = t.title;
    $("#auth-subtitle").textContent = t.sub;
    $("#auth-submit").textContent = t.btn;
    $("#name-field").classList.toggle("hidden", mode !== "signup");
    $("#email-field").classList.toggle("hidden", mode === "recovery");
    f.email.required = mode !== "recovery";
    $("#password-field").classList.toggle("hidden", mode === "forgot");
    f.password.required = mode !== "forgot";
    f.password.autocomplete = mode === "login" ? "current-password" : "new-password";
    $("#password2-field").classList.toggle("hidden", mode !== "recovery");
    f.password2.required = mode === "recovery";
    $("#forgot-link").classList.toggle("hidden", mode !== "login");
    $("#auth-toggle").classList.toggle("hidden", mode === "recovery");
    $("#auth-toggle").textContent = mode === "login" ? "¿No tenés cuenta? Registrate" : "Volver a ingresar";
    $("#auth-msg").textContent = "";
    $("#auth-msg").className = "auth-msg";
  }
  $("#auth-toggle").addEventListener("click", (e) => {
    e.preventDefault();
    setAuthMode(authMode === "login" ? "signup" : "login");
  });
  $("#forgot-link").addEventListener("click", (e) => {
    e.preventDefault();
    setAuthMode("forgot");
  });
  const spanishError = (m) =>
    ({
      "Invalid login credentials": "Email o contraseña incorrectos.",
      "Email not confirmed": "Todavía no confirmaste tu email. Revisá tu casilla (y spam) o pedí que te lo reenviemos.",
      "User already registered": "Ese email ya está registrado. Ingresá o usá “¿Olvidaste tu contraseña?”.",
      "Failed to fetch": "No hay conexión con la base de datos. Revisá que el proyecto de Supabase esté activo.",
      "New password should be different from the old password.": "La contraseña nueva tiene que ser distinta de la anterior.",
    }[m] || m);
  $("#auth-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const msg = $("#auth-msg");
    const email = f.email.value.trim();
    msg.className = "auth-msg";
    msg.textContent = "Procesando...";
    try {
      if (authMode === "forgot") {
        await api.resetPassword(email);
        setAuthMode("login");
        msg.className = "auth-msg ok";
        msg.textContent = "Si el email está registrado, te llegó un enlace para elegir una contraseña nueva. Revisá también spam.";
        return;
      }
      if (authMode === "recovery") {
        if (f.password.value !== f.password2.value) throw new Error("Las contraseñas no coinciden.");
        await api.updatePassword(f.password.value);
        history.replaceState(null, "", location.pathname + "#/inicio");
        setAuthMode("login");
        toast("Contraseña actualizada");
        await boot();
        return;
      }
      if (authMode === "signup") {
        const r = await api.signUp(email, f.password.value, f.full_name.value.trim());
        if (r.needsConfirm) {
          setAuthMode("login");
          msg.className = "auth-msg ok";
          msg.textContent = "Te enviamos un email para confirmar la cuenta. Confirmalo y después ingresá.";
          return;
        }
      } else {
        await api.signIn(email, f.password.value);
      }
      msg.textContent = "";
      await boot();
    } catch (err) {
      msg.textContent = spanishError(err.message);
      if (err.message === "Email not confirmed") {
        const a = document.createElement("a");
        a.href = "#";
        a.textContent = " Reenviar email de confirmación";
        a.onclick = async (ev) => {
          ev.preventDefault();
          try {
            await api.resendConfirm(email);
            msg.className = "auth-msg ok";
            msg.textContent = "Listo, te reenviamos el email de confirmación.";
          } catch (e2) {
            msg.textContent = spanishError(e2.message);
          }
        };
        msg.appendChild(a);
      }
    }
  });
  $("#logout").addEventListener("click", async () => {
    await api.signOut();
    await boot();
  });

  const withTimeout = (pr, ms) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
  async function boot() {
    if (authMode === "recovery") return; // primero tiene que elegir la contraseña nueva
    try {
      state.user = await withTimeout(api.getUser(), 12000);
    } catch (err) {
      // Nunca dejar la pantalla en blanco: si falla, mostrar el ingreso con el motivo.
      state.user = null;
      $("#app-view").classList.add("hidden");
      $("#auth-view").classList.remove("hidden");
      $("#auth-msg").className = "auth-msg";
      $("#auth-msg").textContent = "No se pudo conectar con la base de datos. Revisá tu conexión y recargá la página.";
      return;
    }
    $("#demo-badge").classList.toggle("hidden", api.mode !== "local");
    if (!state.user) {
      $("#app-view").classList.add("hidden");
      $("#auth-view").classList.remove("hidden");
      if (authMode === "signup") setAuthMode("login");
      $("#auth-form").elements.password.value = "";
      return;
    }
    $("#auth-view").classList.add("hidden");
    $("#app-view").classList.remove("hidden");
    $("#user-email").textContent = state.user.email;
    $("#user-role").textContent = state.user.role === "admin" ? "Administrador (ve todo)" : "Usuario";
    state.view = (location.hash.replace("#/", "") || "inicio").split("?")[0];
    try {
      await refresh();
    } catch (err) {
      $("#view").innerHTML = `<div class="panel"><div class="empty">No se pudieron cargar los datos: ${esc(err.message)}<br/>¿Corriste el archivo supabase/schema.sql?</div></div>`;
    }
  }

  let booting = false;
  function showRecovery() {
    setAuthMode("recovery");
    $("#app-view").classList.add("hidden");
    $("#auth-view").classList.remove("hidden");
  }
  api.onAuthChange(async (ev) => {
    if (ev === "recovery") return showRecovery();
    // Supabase repite SIGNED_IN al volver a la pestaña: si ya hay usuario, no recargar todo.
    if (ev === "SIGNED_IN" && state.user) return;
    if (booting) return;
    booting = true;
    try {
      await boot();
    } finally {
      booting = false;
    }
  });
  // Enlace de email vencido o inválido: Supabase vuelve con #error=...&error_code=...
  const linkError = new URLSearchParams(location.hash.replace(/^#\/?/, "")).get("error_code");
  // Aviso de versión nueva: compara el ?v= de app.js publicado con el que está corriendo.
  (function watchVersion() {
    const cur = (document.querySelector('script[src*="app.js"]') || {}).src || "";
    const mine = (cur.match(/v=(\w+)/) || [])[1];
    if (!mine) return;
    async function check() {
      try {
        const html = await (await fetch(location.pathname, { cache: "no-store" })).text();
        const latest = (html.match(/app\.js\?v=(\w+)/) || [])[1];
        if (latest && latest !== mine && !$("#update-bar")) {
          const bar = document.createElement("div");
          bar.id = "update-bar";
          bar.innerHTML = 'Hay una versión nueva de SI-NEX. <button class="btn primary small">Actualizar</button>';
          bar.querySelector("button").onclick = () => location.reload();
          document.body.appendChild(bar);
        }
      } catch {}
    }
    setInterval(check, 5 * 60 * 1000);
    window.addEventListener("focus", check);
  })();

  if (linkError) {
    history.replaceState(null, "", location.pathname);
    setAuthMode(cameFromRecovery || linkError === "otp_expired" ? "forgot" : "login");
    const m = $("#auth-msg");
    m.className = "auth-msg";
    m.textContent =
      linkError === "otp_expired"
        ? "El enlace del email venció o ya se usó. Pedí uno nuevo acá abajo y abrilo apenas te llegue."
        : "No se pudo validar el enlace del email. Pedí uno nuevo.";
    boot();
  } else if (cameFromRecovery && api.mode === "supabase") showRecovery();
  else boot();
})();
