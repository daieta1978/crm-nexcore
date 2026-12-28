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
  const today = () => {
    // Fecha local: con toISOString (UTC) a la noche ya daba el día siguiente.
    const d = new Date();
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
  };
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
  const ACT_TYPES = [
    { id: "llamada", label: "📞 Llamada" },
    { id: "reunion", label: "🤝 Reunión" },
    { id: "email", label: "✉️ Email" },
    { id: "tarea", label: "📌 Tarea" },
    { id: "nota", label: "📝 Nota" },
  ];
  const actLabel = (id) => (ACT_TYPES.find((s) => s.id === id) || {}).label || id;

  const INV_STATUS = [
    { id: "pendiente", label: "Pendiente" },
    { id: "parcial", label: "Cobro parcial" },
    { id: "cobrada", label: "Cobrada" },
    { id: "anulada", label: "Anulada" },
  ];
  const CURRENCIES = [
    { id: "ARS", label: "Pesos (ARS)", sign: "$" },
    { id: "USD", label: "Dólares (USD)", sign: "US$" },
  ];
  const moneyCur = (n, cur) =>
    (CURRENCIES.find((c) => c.id === cur) || { sign: cur }).sign + "\u00a0" + Number(n || 0).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const invBalance = (x) => (x.status === "anulada" ? 0 : Number(x.amount) - Number(x.collected_amount || 0));
  const invOpen = (x) => x.status === "pendiente" || x.status === "parcial";
  const invOverdue = (x) => invOpen(x) && !!x.due_date && x.due_date < today();
  const invTag = (x) =>
    (invOverdue(x) ? '<span class="tag late">Vencida</span> ' : "") +
    (invOverdue(x) && x.status === "pendiente" ? "" : `<span class="tag inv-${esc(x.status)}">${esc((INV_STATUS.find((s) => s.id === x.status) || {}).label || x.status)}</span>`);
  // Pesos y dólares nunca se suman entre sí: un renglón por moneda.
  function sumByCurrency(rows, fn) {
    const lines = CURRENCIES.map((c) => ({ c, t: rows.filter((x) => x.currency === c.id).reduce((a, x) => a + fn(x), 0) })).filter((x) => x.t > 0);
    return lines.length ? lines.map((x) => `<div>${moneyCur(x.t, x.c.id)}</div>`).join("") : "<div>—</div>";
  }

  // Si venimos del enlace "olvidé mi contraseña", Supabase agrega type=recovery a la URL.
  const cameFromRecovery = /type=recovery/.test(location.hash + location.search);

  // Permisos (ver supabase/permisos.sql). "user" es quien se registró por su cuenta, sin habilitar.
  const ROLES = [
    { id: "member", label: "Usuario", detail: "ve todo, menos la pantalla Usuarios" },
    { id: "admin", label: "Administrador", detail: "ve todo y gestiona usuarios" },
    { id: "user", label: "Limitado", detail: "ve solo lo suyo" },
  ];
  const roleOf = (id) => ROLES.find((r) => r.id === id) || ROLES[2];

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
        return { id: u.id, email: u.email, role: (prof.data && prof.data.role) || "user", mustChange: !!(u.user_metadata || {}).must_change_password };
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
        ok(await sb.auth.updateUser({ password, data: { must_change_password: false } }));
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
      // Altas y contraseñas provisorias: las hace la Edge Function "usuarios", que valida que seas admin.
      async manageUser(body) {
        const { data, error } = await sb.functions.invoke("usuarios", { body });
        if (!error) return data;
        const res = error.context;
        const detail = res && typeof res.json === "function" ? await res.json().catch(() => null) : null;
        if (detail && detail.error) throw new Error(detail.error);
        if (error.name === "FunctionsFetchError" || (res && res.status === 404))
          throw new Error("No responde la función “usuarios” de Supabase. Revisá que esté publicada con ese nombre exacto y que haya conexión.");
        throw new Error(error.message);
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
    const db = Object.assign({ users: [], session: null, companies: [], contacts: [], deals: [], activities: [], invoices: [] }, load());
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
    const readable = (r) => visible(r) || (me() || {}).role === "member";
    return {
      mode: "local",
      async getUser() {
        const u = me();
        return u ? { id: u.id, email: u.email, role: u.role, mustChange: !!u.must_change_password } : null;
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
        u.must_change_password = false;
        save();
      },
      async manageUser(body) {
        if ((me() || {}).role !== "admin") throw new Error("Solo un administrador puede gestionar usuarios.");
        const password = "Nx7-" + uuid().slice(0, 8);
        let u = db.users.find((x) => x.id === body.id);
        if (body.action === "create") {
          const email = body.email.toLowerCase();
          if (db.users.some((x) => x.email === email)) throw new Error("Ya existe un usuario con ese email.");
          const { first_name, last_name, phone, role } = body;
          u = { id: uuid(), email, first_name, last_name, full_name: first_name + " " + last_name, phone, role, created_at: new Date().toISOString() };
          db.users.push(u);
        }
        u.pass = await hash(u.email + ":" + password);
        u.must_change_password = true;
        save();
        return { email: u.email, password };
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
        if (table === "profiles") return db.users.map(({ pass, ...u }) => Object.assign({ first_name: null, last_name: null, phone: null }, u));
        return db[table].filter(readable).slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      },
      async insert(table, row) {
        const r = Object.assign({ id: uuid(), owner_id: db.session, created_at: new Date().toISOString() }, row);
        db[table].push(r);
        save();
        return r;
      },
      async update(table, id, row) {
        const r = table === "profiles" ? me().role === "admin" && db.users.find((x) => x.id === id) : db[table].find((x) => x.id === id && visible(x));
        if (!r) throw new Error("Sin permiso");
        Object.assign(r, row);
        save();
        return r;
      },
      async remove(table, id) {
        const i = db[table].findIndex((x) => x.id === id && visible(x));
        if (i < 0) throw new Error("Sin permiso");
        if (table === "companies" && db.invoices.some((x) => x.company_id === id)) throw new Error("violates foreign key constraint (invoices)");
        db[table].splice(i, 1);
        // simular "on delete set null"
        const refs = { companies: "company_id", contacts: "contact_id", deals: "deal_id" }[table];
        if (refs) ["contacts", "deals", "activities", "invoices"].forEach((t) => db[t].forEach((x) => x[refs] === id && (x[refs] = null)));
        save();
      },
    };
  }

  const api = useSupabase ? supabaseBackend() : localBackend();

  // ---------------------------------------------------------------- estado
  let savedView = "tablero";
  try { savedView = localStorage.getItem("nexcore_deal_view") || "tablero"; } catch {}
  const state = { dealView: savedView, dealFilters: { stage: "", responsible: "", quarter: "" }, invFilters: { status: "", currency: "", month: "" }, invError: "", user: null, data: { companies: [], contacts: [], deals: [], activities: [], invoices: [] }, view: "inicio", q: "" };
  const byId = (table, id) => state.data[table].find((x) => x.id === id);
  const contactName = (c) => (c ? [c.first_name, c.last_name].filter(Boolean).join(" ") : "");

  async function loadAll() {
    // Facturas va aparte: si falla (ej: todavía no se corrió facturas.sql), el resto de la app sigue andando.
    let invError = "";
    const loadInvoices = api.list("invoices").catch((err) => {
      invError = err.message || "Error desconocido";
      return [];
    });
    const [companies, contacts, deals, activities, invoices] = await Promise.all(["companies", "contacts", "deals", "activities"].map((t) => api.list(t)).concat(loadInvoices));
    state.invError = invError;
    state.data = { companies, contacts, deals, activities, invoices };
  }

  // Usuarios del sistema: solo los carga un administrador, y si falla el resto de la app sigue andando.
  const isAdmin = () => !!state.user && state.user.role === "admin";
  const canEdit = (r) => isAdmin() || (!!state.user && r.owner_id === state.user.id);
  const userName = (u) => [u.first_name, u.last_name].filter(Boolean).join(" ") || u.full_name || "";
  async function loadUsers() {
    state.usersError = "";
    state.data.profiles = [];
    if (!isAdmin()) return;
    try {
      state.data.profiles = await api.list("profiles");
      if (state.data.profiles.some((u) => !("phone" in u))) state.usersError = "setup";
    } catch (err) {
      state.usersError = err.message || "Error desconocido";
    }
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
      fem: true,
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
        { k: "quarter", l: "Quarter", placeholder: "Ej: 4Q" },
        { k: "close_date", l: "Cierre estimado", type: "date" },
        { k: "ref_number", l: "N° (ID planilla)", type: "number" },
        { k: "folder_url", l: "Link carpeta propuesta", type: "url", full: true, placeholder: "https://..." },
        { k: "notes", l: "Próximo paso / comentarios", type: "textarea", full: true },
      ],
    },
    invoices: {
      title: "Factura",
      fem: true,
      fields: [
        { k: "number", l: "N° de factura", req: true, placeholder: "Ej: A 0001-00001234" },
        { k: "company_id", l: "Cliente (empresa)", type: "select", req: true, options: opts("companies", (r) => r.name) },
        { k: "deal_id", l: "Negocio (opcional)", type: "select", full: true, options: () => opts("deals", (r) => {
          const co = byId("companies", r.company_id);
          return (co && !String(r.title).includes(co.name) ? co.name + " · " : "") + r.title;
        })() },
        { k: "description", l: "Concepto", full: true },
        { k: "issue_date", l: "Fecha de emisión", type: "date", req: true },
        { k: "due_date", l: "Vencimiento del pago", type: "date" },
        { k: "currency", l: "Moneda", type: "select", options: () => CURRENCIES.map((c) => ({ v: c.id, l: c.label })) },
        { k: "amount", l: "Total de la factura (con IVA)", type: "number", req: true },
        { k: "status", l: "Estado", type: "select", full: true, options: () => INV_STATUS.map((s) => ({ v: s.id, l: s.label })) },
        { k: "collected_amount", l: "Monto cobrado hasta ahora", type: "number" },
        { k: "collected_date", l: "Fecha de cobro", type: "date" },
        { k: "notes", l: "Notas (retenciones, forma de pago, etc.)", type: "textarea", full: true },
      ],
      onOpen(el) {
        const sync = () => {
          const s = el.status.value;
          el.collected_amount.closest("label").classList.toggle("hidden", s !== "parcial");
          el.collected_date.closest("label").classList.toggle("hidden", s !== "parcial" && s !== "cobrada");
          if ((s === "parcial" || s === "cobrada") && !el.collected_date.value) el.collected_date.value = today();
        };
        el.status.addEventListener("change", sync);
        el.deal_id.addEventListener("change", () => {
          const d = byId("deals", el.deal_id.value);
          if (d && d.company_id && !el.company_id.value) el.company_id.value = d.company_id;
        });
        sync();
      },
      // El monto cobrado siempre queda coherente con el estado.
      normalize(row) {
        if (!(row.amount > 0)) throw new Error("El total de la factura tiene que ser mayor que cero.");
        if (row.due_date && row.due_date < row.issue_date) throw new Error("El vencimiento no puede ser anterior a la fecha de emisión.");
        if (row.status === "cobrada") row.collected_amount = row.amount;
        else if (row.status === "parcial") {
          if (!(row.collected_amount > 0 && row.collected_amount < row.amount))
            throw new Error("En un cobro parcial, el monto cobrado tiene que ser mayor que cero y menor que el total. Si ya cobraste todo, elegí “Cobrada”.");
        } else {
          row.collected_amount = 0;
          row.collected_date = null;
        }
        if (row.collected_amount > 0 && !row.collected_date) row.collected_date = today();
        return row;
      },
    },
    activities: {
      title: "Actividad",
      fem: true,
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

  ENTITIES.profiles = {
    title: "Usuario",
    // Los que se registraron solos tienen el nombre completo en un único campo.
    prefill: (u) => (u.first_name || u.last_name ? u : Object.assign({}, u, { first_name: u.full_name })),
    noDelete: true, // borrar un usuario borraría también todos sus negocios y contactos
    fields: [
      { k: "first_name", l: "Nombre", req: true },
      { k: "last_name", l: "Apellido", req: true },
      { k: "phone", l: "Teléfono", type: "tel", placeholder: "Ej: 11 5555-1234" },
      { k: "email", l: "Mail", type: "email", req: true, locked: (r) => !!r },
      { k: "role", l: "Permisos", type: "select", full: true, locked: (r) => !!r && r.id === state.user.id, options: () => ROLES.map((r) => ({ v: r.id, l: `${r.label} (${r.detail})` })) },
    ],
    async save(row, record) {
      if (!record) return showCredentials(await api.manageUser(Object.assign({ action: "create" }, row)), userName(row));
      const { first_name, last_name, phone, role } = row;
      const changes = { first_name, last_name, phone, full_name: userName(row) };
      if (record.id !== state.user.id) changes.role = role; // nadie se saca a sí mismo el rol de admin
      await api.update("profiles", record.id, changes);
    },
  };

  let modalCtx = null;
  function openForm(table, record, defaults) {
    const ent = ENTITIES[table];
    const r = (record && ent.prefill ? ent.prefill(record) : record) || defaults || {};
    modalCtx = { table, record };
    $("#modal-title").textContent = (record ? "Editar " : ent.fem ? "Nueva " : "Nuevo ") + ent.title.toLowerCase();
    $("#modal-fields").innerHTML = ent.fields
      .map((f) => {
        const v = r[f.k] ?? "";
        const cls = f.full ? ' class="full"' : "";
        const req = (f.req ? " required" : "") + (f.locked && f.locked(record) ? " disabled" : "");
        if (f.type === "select") {
          const o = f.options().map((x) => `<option value="${esc(x.v)}"${x.v === v ? " selected" : ""}>${esc(x.l)}</option>`).join("");
          return `<label${cls}>${f.l}<select name="${f.k}"${req}>${o}</select></label>`;
        }
        if (f.type === "textarea") return `<label${cls}>${f.l}<textarea name="${f.k}">${esc(v)}</textarea></label>`;
        if (f.type === "checkbox") return `<label class="check${f.full ? " full" : ""}"><input type="checkbox" name="${f.k}"${v ? " checked" : ""}/> ${f.l}</label>`;
        const ph = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : "";
        return `<label${cls}>${f.l}<input name="${f.k}" type="${f.type || "text"}" value="${esc(v)}"${req}${ph}${f.type === "number" ? ' min="0" step="any"' : ""}/></label>`;
      })
      .join("");
    $("#modal-delete").classList.toggle("hidden", !record || !!ent.noDelete);
    $("#modal-reset").classList.toggle("hidden", !(table === "profiles" && record && record.id !== state.user.id));
    $("#modal-error").classList.add("hidden");
    if (ent.onOpen) ent.onOpen($("#modal-form").elements);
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
    return ent.normalize ? ent.normalize(row) : row;
  }

  $("#modal-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const { table, record } = modalCtx;
    const submit = $("#modal-form button[type=submit]");
    submit.disabled = true; // evita altas dobles por doble clic
    try {
      const row = readForm();
      if (ENTITIES[table].save) await ENTITIES[table].save(row, record);
      else if (record) await api.update(table, record.id, row);
      else await api.insert(table, row);
      $("#modal").close();
      toast("Guardado");
      await refresh();
    } catch (err) {
      showModalError(err);
    } finally {
      submit.disabled = false;
    }
  });
  // El formulario está en la capa superior (showModal), así que el error se muestra dentro de él.
  function showModalError(err, action = "guardar") {
    const raw = String((err && err.message) || err);
    let txt = raw;
    if (/multiple \(or no\) rows|0 rows|Cannot coerce/i.test(raw)) txt = "No tenés permiso para modificar este registro (pertenece a otro usuario).";
    else if (/row-level security/i.test(raw)) txt = "No tenés permiso para guardar este registro.";
    else if (/Failed to fetch|NetworkError/i.test(raw)) txt = "No hay conexión con la base de datos. Revisá tu internet o que Supabase esté activo.";
    else if (/JWT|expired|not authenticated/i.test(raw)) txt = "Tu sesión venció. Cerrá sesión y volvé a ingresar.";
    else if (/profiles_role_check/i.test(raw)) txt = "Falta correr el archivo supabase/permisos.sql en Supabase (SQL Editor → New query → Run).";
    else if (/foreign key constraint/i.test(raw) && /invoices/i.test(raw)) txt = "Esta empresa tiene facturas cargadas. Primero eliminá o reasigná sus facturas.";
    else if (/check constraint/i.test(raw)) txt = "Algún valor no es válido para la base de datos (" + raw + ").";
    const el = $("#modal-error");
    el.textContent = "No se pudo " + action + ": " + txt + (txt === raw ? "" : "  [Detalle: " + raw + "]");
    el.classList.remove("hidden");
    el.scrollIntoView({ block: "nearest" });
    console.error("Error al " + action, err);
  }
  $("#modal-cancel").addEventListener("click", () => $("#modal").close());

  // Contraseña provisoria: se muestra una sola vez, para que el admin se la pase a la persona.
  function showCredentials({ email, password }, name) {
    $("#cred-name").textContent = name || email;
    $("#cred-email").textContent = email;
    $("#cred-password").textContent = password;
    $("#cred-copy").textContent = "Copiar datos";
    $("#credentials").showModal();
  }
  $("#cred-close").addEventListener("click", () => $("#credentials").close());
  $("#cred-copy").addEventListener("click", async () => {
    const msg = `Acceso a SI-NEX: ${location.origin + location.pathname}\nUsuario: ${$("#cred-email").textContent}\nContraseña provisoria: ${$("#cred-password").textContent}`;
    try {
      await navigator.clipboard.writeText(msg);
      $("#cred-copy").textContent = "Copiado ✓";
    } catch {
      $("#cred-copy").textContent = "No se pudo copiar: seleccionalo a mano";
    }
  });
  $("#modal-reset").addEventListener("click", async (e) => {
    const { record } = modalCtx;
    if (!confirm("¿Generar una contraseña provisoria nueva para " + record.email + "? La actual deja de funcionar.")) return;
    e.target.disabled = true;
    try {
      const cred = await api.manageUser({ action: "reset", id: record.id });
      $("#modal").close();
      showCredentials(cred, userName(record));
    } catch (err) {
      showModalError(err);
    } finally {
      e.target.disabled = false;
    }
  });
  $("#modal-delete").addEventListener("click", async () => {
    const { table, record } = modalCtx;
    if (!confirm("¿Eliminar este registro?")) return;
    try {
      await api.remove(table, record.id);
      $("#modal").close();
      toast("Eliminado");
      await refresh();
    } catch (err) {
      showModalError(err, "eliminar");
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
        if (!state.invError) {
          const unpaid = d.invoices.filter(invOpen);
          cards.push(["Por cobrar", `<div class="money-lines">${sumByCurrency(unpaid, invBalance)}</div>`]);
          cards.push(["Facturas vencidas", unpaid.filter(invOverdue).length]);
        }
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
    facturas: {
      title: "Facturación",
      newTable: "invoices",
      ready: () => !state.invError,
      render() {
        if (state.invError) {
          const missing = /invoices/.test(state.invError) && /schema cache|does not exist/i.test(state.invError);
          return `<div class="panel"><div class="empty">${
            missing
              ? "Falta un paso para activar este módulo: correr el archivo <b>supabase/facturas.sql</b> en Supabase (SQL Editor → New query → Run) y recargar esta página."
              : "No se pudieron cargar las facturas: " + esc(state.invError)
          }</div></div>`;
        }
        const f = state.invFilters;
        const all = state.data.invoices;
        const months = [...new Set(all.map((x) => x.issue_date.slice(0, 7)))].sort().reverse();
        if (f.month && !months.includes(f.month)) f.month = "";
        // Los totales respetan búsqueda, mes y moneda, pero no el filtro de estado.
        const base = all.filter((x) => {
          const co = byId("companies", x.company_id);
          const d = byId("deals", x.deal_id);
          if (f.currency && x.currency !== f.currency) return false;
          if (f.month && !x.issue_date.startsWith(f.month)) return false;
          return match(x.number, co && co.name, d && d.title, x.description, x.notes);
        });
        const byStatus = {
          abiertas: invOpen,
          vencidas: invOverdue,
          parcial: (x) => x.status === "parcial",
          cobrada: (x) => x.status === "cobrada",
          anulada: (x) => x.status === "anulada",
        };
        const list = base
          .filter((x) => !f.status || byStatus[f.status](x))
          .sort((a, b) => (a.issue_date === b.issue_date ? (a.created_at < b.created_at ? 1 : -1) : a.issue_date < b.issue_date ? 1 : -1));
        const valid = base.filter((x) => x.status !== "anulada");
        const cards = [
          ["Facturado", sumByCurrency(valid, (x) => Number(x.amount))],
          ["Cobrado", sumByCurrency(valid, (x) => Number(x.collected_amount || 0))],
          ["Por cobrar", sumByCurrency(valid, invBalance)],
          ["Vencido", sumByCurrency(valid.filter(invOverdue), invBalance), "danger"],
        ];
        const sel = (k, label, list) =>
          `<select data-inv-filter="${k}" aria-label="${label}"><option value="">${label}</option>${list
            .map((o) => `<option value="${esc(o.v)}"${f[k] === o.v ? " selected" : ""}>${esc(o.l)}</option>`)
            .join("")}</select>`;
        const monthLabel = (m) => new Date(m + "-01T00:00:00").toLocaleDateString("es-AR", { month: "long", year: "numeric" });
        const head = `<div class="cards">${cards
          .map(([l, v, cls]) => `<div class="card"><div class="label">${l}</div><div class="value money-lines ${cls || ""}">${v}</div></div>`)
          .join("")}</div>
          <div class="toolbar">
            ${sel("status", "Todos los estados", [
              { v: "abiertas", l: "Por cobrar" },
              { v: "vencidas", l: "Vencidas" },
              { v: "parcial", l: "Cobro parcial" },
              { v: "cobrada", l: "Cobradas" },
              { v: "anulada", l: "Anuladas" },
            ])}
            ${sel("month", "Todos los meses", months.map((m) => ({ v: m, l: monthLabel(m) })))}
            ${sel("currency", "Todas las monedas", CURRENCIES.map((c) => ({ v: c.id, l: c.label })))}
            <span class="toolbar-sum">${list.length} ${list.length === 1 ? "factura" : "facturas"}</span>
          </div>`;
        if (all.length && !list.length) return head + `<div class="panel"><div class="empty">Ninguna factura coincide con la búsqueda o los filtros.</div></div>`;
        const rows = list.map((x) => {
          const co = byId("companies", x.company_id);
          return {
            id: x.id,
            cells: [
              `<b>${esc(x.number)}</b>`,
              esc(co ? co.name : ""),
              `<span class="num">${moneyCur(x.amount, x.currency)}</span>`,
              `<span class="num">${invOpen(x) ? moneyCur(invBalance(x), x.currency) : '<span class="muted">—</span>'}</span>`,
              invTag(x),
              invOpen(x) && canEdit(x) ? `<button class="btn small" data-collect="${x.id}">Marcar cobrada</button>` : x.status === "cobrada" ? `<span class="muted small">Cobrada el ${fmtDate(x.collected_date)}</span>` : "",
              fmtDate(x.due_date),
              fmtDate(x.issue_date),
              `<span class="clip" title="${esc(x.description)}">${esc(x.description)}</span>`,
            ],
          };
        });
        return head + table(["N°", "Cliente", "Total", "Falta cobrar", "Estado", "Cobro", "Vencimiento", "Emisión", "Concepto"], rows, "invoices");
      },
      after() {
        document.querySelectorAll("[data-inv-filter]").forEach((el) =>
          el.addEventListener("change", () => {
            state.invFilters[el.dataset.invFilter] = el.value;
            render();
          })
        );
        document.querySelectorAll("[data-collect]").forEach((b) =>
          b.addEventListener("click", async () => {
            const inv = byId("invoices", b.dataset.collect);
            if (!inv) return;
            b.disabled = true;
            try {
              await api.update("invoices", inv.id, { status: "cobrada", collected_amount: inv.amount, collected_date: today() });
              toast("Factura " + inv.number + " cobrada");
              await refresh();
            } catch (err) {
              b.disabled = false;
              toast("Error: " + err.message);
            }
          })
        );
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

  VIEWS.usuarios = {
    title: "Usuarios",
    newTable: "profiles",
    adminOnly: true,
    ready: () => !state.usersError,
    render() {
      if (state.usersError)
        return `<div class="panel"><div class="empty">${
          state.usersError === "setup"
            ? "Falta un paso para activar esta pantalla: correr el archivo <b>supabase/usuarios.sql</b> en Supabase (SQL Editor → New query → Run) y recargar esta página."
            : "No se pudieron cargar los usuarios: " + esc(state.usersError)
        }</div></div>`;
      if (!state.data.profiles) return `<div class="panel"><div class="empty">Cargando…</div></div>`;
      const users = state.data.profiles
        .filter((u) => match(userName(u), u.email, u.phone))
        .sort((a, b) => (userName(a) || a.email || "").localeCompare(userName(b) || b.email || "", "es"));
      if (!users.length) return `<div class="panel"><div class="empty">Ningún usuario coincide con la búsqueda.</div></div>`;
      const rows = users.map((u) => ({
        id: u.id,
        cells: [
          `<b>${esc(u.first_name || u.full_name)}</b>`,
          `<b>${esc(u.last_name)}</b>`,
          esc(u.phone),
          esc(u.email),
          `<span class="tag${u.role === "admin" ? " done" : ""}">${esc(roleOf(u.role).label)}</span>`,
        ],
      }));
      return table(["Nombre", "Apellido", "Teléfono", "Mail", "Permisos"], rows, "profiles");
    },
  };

  // Vista actual; las de administrador no se muestran a los demás usuarios.
  const currentView = () => {
    const v = VIEWS[state.view];
    return v && (!v.adminOnly || isAdmin()) ? v : VIEWS.inicio;
  };

  function render() {
    const v = currentView();
    $("#nav-usuarios").classList.toggle("hidden", !isAdmin());
    $("#new-btn").classList.toggle("hidden", !!v.ready && !v.ready());
    $("#view-title").textContent = v.title;
    $("#search").classList.toggle("hidden", state.view === "inicio");
    document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === state.view));
    $("#view").innerHTML = v.render();
    if (v.after) v.after();
  }

  $("#view").addEventListener("click", (e) => {
    if (e.target.closest("a[href], button")) return; // links y botones de la fila no abren el formulario
    const el = e.target.closest("[data-table][data-id]");
    if (!el) return;
    const rec = byId(el.dataset.table, el.dataset.id);
    if (rec) openForm(el.dataset.table, rec);
  });
  $("#new-btn").addEventListener("click", () => {
    const v = currentView();
    openForm(v.newTable, null, v.newTable === "deals" ? { stage: "prospecto", last_interaction: today() } : v.newTable === "activities" ? { type: "tarea", due_date: today() } : v.newTable === "invoices" ? { issue_date: today(), currency: "ARS", status: "pendiente" } : {});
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
    await loadUsers();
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
    first: { title: "Elegí tu contraseña", sub: "Es tu primer ingreso con una contraseña provisoria. Elegí una propia para continuar.", btn: "Guardar y entrar" },
  };
  const choosingPassword = (mode) => mode === "recovery" || mode === "first";
  function setAuthMode(mode) {
    authMode = mode;
    const t = AUTH_TEXT[mode];
    const f = $("#auth-form").elements;
    $("#auth-title").textContent = t.title;
    $("#auth-subtitle").textContent = t.sub;
    $("#auth-submit").textContent = t.btn;
    $("#name-field").classList.toggle("hidden", mode !== "signup");
    $("#email-field").classList.toggle("hidden", choosingPassword(mode));
    f.email.required = !choosingPassword(mode);
    $("#password-field").classList.toggle("hidden", mode === "forgot");
    f.password.required = mode !== "forgot";
    f.password.autocomplete = mode === "login" ? "current-password" : "new-password";
    $("#password2-field").classList.toggle("hidden", !choosingPassword(mode));
    f.password2.required = choosingPassword(mode);
    $("#forgot-link").classList.toggle("hidden", mode !== "login");
    $("#auth-toggle").classList.toggle("hidden", mode === "recovery");
    $("#auth-toggle").textContent = mode === "login" ? "¿No tenés cuenta? Registrate" : "Volver a ingresar";
    $("#auth-msg").textContent = "";
    $("#auth-msg").className = "auth-msg";
  }
  $("#auth-toggle").addEventListener("click", (e) => {
    e.preventDefault();
    if (authMode === "first") api.signOut();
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
      if (choosingPassword(authMode)) {
        if (f.password.value !== f.password2.value) throw new Error("Las contraseñas no coinciden.");
        await api.updatePassword(f.password.value);
        history.replaceState(null, "", location.pathname + "#/inicio");
        f.password.value = f.password2.value = "";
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
    if (state.user.mustChange) {
      state.user = null; // todavía no entra: primero elige su contraseña
      $("#app-view").classList.add("hidden");
      $("#auth-view").classList.remove("hidden");
      if (authMode !== "first") {
        $("#auth-form").elements.password.value = "";
        setAuthMode("first");
      }
      return;
    }
    $("#auth-view").classList.add("hidden");
    $("#app-view").classList.remove("hidden");
    $("#user-email").textContent = state.user.email;
    $("#user-role").textContent = { admin: "Administrador (ve todo)", member: "Usuario (ve todo)" }[state.user.role] || "Usuario (ve solo lo suyo)";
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
