# CRM Nexcore

CRM básico, sin servidor propio y gratis de alojar:

- **Login por usuario** (email + contraseña) con Supabase Auth.
- **Permisos** (reglas RLS en la base): el administrador ve y edita todo; los usuarios que él da de alta ven todo menos la pantalla Usuarios y editan lo propio; quien se registra por su cuenta ve solo lo suyo hasta que lo habiliten.
- Contactos, Empresas, Negocios (tablero por etapas con arrastrar y soltar), Actividades/tareas.
- Facturación: registro de facturas (pesos o dólares) y su estado de cobro: pendiente, parcial, cobrada, vencida o anulada. Es control interno, no emite facturas ante ARCA.
- Usuarios (solo administradores): alta con nombre, apellido, teléfono y mail. Genera una contraseña provisoria que la persona cambia en su primer ingreso.
- Búsqueda en cada pantalla y panel de Inicio con totales.

Sin configurar Supabase la app arranca en **modo demo** (datos solo en el navegador), útil para probarla.

## Archivos

| Archivo | Para qué |
|---|---|
| `index.html`, `styles.css`, `app.js`, `logo.png` | La app (HTML/JS puro, sin build) |
| `config.js` | Acá van la URL y la clave pública de Supabase |
| `supabase/schema.sql` | Tablas + seguridad por usuario. Se pega una sola vez en Supabase |
| `supabase/facturas.sql` | Tabla de facturas y cobros. Se corre después de `schema.sql` |
| `supabase/usuarios.sql` | Campos de la pantalla Usuarios. Se corre después de `schema.sql` |
| `supabase/permisos.sql` | Permisos de lectura para los usuarios habilitados. Se corre después de `usuarios.sql` |
| `supabase/functions/usuarios/index.ts` | Función de servidor que da de alta usuarios. Se publica en Supabase con el nombre `usuarios` |

## Puesta en marcha (todo gratis)

### 1. Base de datos y login: Supabase
1. Crear cuenta en https://supabase.com y un proyecto nuevo (plan Free).
2. Ir a **SQL Editor → New query**, pegar todo `supabase/schema.sql` y tocar **Run**. Después, lo mismo con `supabase/facturas.sql`.
3. Ir a **Project Settings → API** y copiar **Project URL** y la **anon public key**.
4. Pegarlas en `config.js`.

### 2. Publicar el sitio: GitHub Pages
1. Crear un repositorio en GitHub (por ejemplo `crm-nexcore`) y subir estos archivos.
2. En el repo: **Settings → Pages → Source: Deploy from a branch → `main` / `(root)`**.
3. En 1-2 minutos queda en `https://<usuario>.github.io/crm-nexcore/`.

(Alternativa igual de gratis: Netlify o Vercel, importando el mismo repo.)

### 3. Ajustes finales en Supabase
- **Authentication → URL Configuration → Site URL**: poner la URL del sitio (para que el email de confirmación vuelva al CRM).
- Para hacerte administrador (ver datos de todos), en SQL Editor:
  `update public.profiles set role = 'admin' where email = 'tu-correo@ejemplo.com';`
- Para dar de alta usuarios desde la pantalla **Usuarios**: correr `supabase/usuarios.sql` y `supabase/permisos.sql`, y publicar la función en **Edge Functions → Deploy a new function → Via Editor**, con el nombre `usuarios` y el contenido de `supabase/functions/usuarios/index.ts`. Usa la clave secreta que Supabase ya le da a la función: nunca hay que copiarla en el sitio.
- Si no querés que cualquiera se registre: **Authentication → Sign In / Providers → desactivar "Allow new users to sign up"**. El alta desde la pantalla Usuarios sigue funcionando.

## Seguridad
La clave `anon` es pública por diseño. Lo que protege los datos son las políticas RLS del `schema.sql`:
nadie puede editar ni borrar registros de otro usuario salvo un `admin`, y solo los leen los usuarios habilitados (`member`).
