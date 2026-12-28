// SI-NEX - Alta de usuarios (Supabase Edge Function "usuarios").
// Corre en el servidor de Supabase porque crear usuarios requiere la clave secreta,
// que nunca puede estar en el sitio público. Solo responde a administradores.
import { createClient } from "npm:@supabase/supabase-js@2.58.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Supabase carga estas claves solo; no hay que configurar nada.
function secretKey(): string {
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  const secret = keys ? JSON.parse(keys)["default"] : "";
  return secret || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
}

// Sin caracteres que se confunden (0/O, 1/l/I). El prefijo asegura mayúscula, minúscula, número y símbolo.
function temporaryPassword(): string {
  const abc = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let out = "";
  while (out.length < 12) {
    const n = crypto.getRandomValues(new Uint8Array(1))[0];
    if (n < 256 - (256 % abc.length)) out += abc[n % abc.length];
  }
  return "Nx7-" + out;
}

const text = (v: unknown, max = 120) => String(v ?? "").trim().slice(0, max);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Método no permitido." });
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, secretKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // 1. Quién llama, y si es administrador (según la base, no según lo que diga el navegador)
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: caller } = token ? await admin.auth.getUser(token) : { data: { user: null } };
    if (!caller.user) return reply(401, { error: "Tu sesión venció. Cerrá sesión y volvé a ingresar." });
    const { data: me, error: meError } = await admin.from("profiles").select("role").eq("id", caller.user.id).maybeSingle();
    if (meError) throw meError;
    if (me?.role !== "admin") return reply(403, { error: "Solo un administrador puede gestionar usuarios." });

    const body = await req.json().catch(() => ({}));
    const password = temporaryPassword();

    // 2a. Contraseña provisoria nueva para un usuario que ya existe
    if (body.action === "reset") {
      const id = text(body.id);
      if (id === caller.user.id) return reply(400, { error: "Para tu propio usuario usá “¿Olvidaste tu contraseña?”." });
      const { data, error } = await admin.auth.admin.updateUserById(id, {
        password,
        email_confirm: true,
        user_metadata: { must_change_password: true },
      });
      if (error) return reply(400, { error: error.message });
      return reply(200, { email: data.user.email, password });
    }
    if (body.action !== "create") return reply(400, { error: "Acción desconocida." });

    // 2b. Alta
    const first_name = text(body.first_name);
    const last_name = text(body.last_name);
    const phone = text(body.phone, 40) || null;
    const email = text(body.email, 254).toLowerCase();
    const role = ["admin", "member"].includes(body.role) ? body.role : "user";
    if (!first_name || !last_name) return reply(400, { error: "Completá nombre y apellido." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, { error: "El email no es válido." });

    const full_name = first_name + " " + last_name;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name, must_change_password: true },
    });
    if (error) {
      if (error.code === "email_exists") return reply(409, { error: "Ya existe un usuario con ese email." });
      return reply(400, { error: error.message });
    }

    const { error: profileError } = await admin
      .from("profiles")
      .upsert({ id: data.user.id, email, full_name, first_name, last_name, phone, role });
    if (profileError) {
      // No dejar un usuario a medias: se borra el recién creado para poder reintentar.
      await admin.auth.admin.deleteUser(data.user.id);
      throw profileError;
    }
    return reply(200, { email, password });
  } catch (err) {
    console.error(err);
    return reply(500, { error: (err as Error)?.message || "Error inesperado." });
  }
});
