# Administrador de Redes — Plan Completo

> Documento vivo. Se actualiza a medida que el proyecto toma decisiones y se construye.
> Última actualización: 26-ago-2026.

## 0. Decisiones cerradas

| Decisión | Elección | Impacto |
|---|---|---|
| Stack backend | **Node 22 + Fastify + TypeScript** | ORM: Drizzle. Jobs: BullMQ. Tests: Vitest. |
| UI | **Bilingüe es-AR + en desde día 1** (react-i18next) | Todas las strings en `i18n/{es,en}/...`. Locale del browser como default, override en user preferences. |
| Despliegue | **Servidor de producción con Docker** (VPS propio) | Dominio propio + Caddy + Let's Encrypt DNS-01. Caddy en `:80/:443`, port forward del router o firewall. |
| 2FA | **Obligatorio para todos los usuarios** (no opcional) | TOTP (RFC 6238) con QR enrollment, códigos de backup, recovery por admin con audit trail. Se aplica desde la Fase 1. |
| Multi-tenant | Single-tenant con migration path | Una sola DB, una sola deployment. Migración a multi-tenant es agregar `tenant_id` + RLS cuando se necesite. |
| Media público | URL del propio dominio (Caddy sirve MinIO o volumen) | Sin dependencia cloud. Webhook URL = `https://redes.dominio.com/webhooks/instagram`. Media URL = `https://redes.dominio.com/media/{hash}`. |

---

## 1. Visión y objetivos

Construir una plataforma **self-hosted** para administrar múltiples cuentas de redes sociales (Instagram primero, extensible a otras plataformas), con:

- **Panel web** para que un equipo de operadores publique, responda, vea métricas y programe contenido.
- **API propia** para que otras aplicaciones (n8n, Zapier, scripts internos, otros productos) consuman el estado y disparen publicaciones.
- **Despliegue local** con Docker, accesible desde la LAN, seguro para exponerlo de forma controlada a Internet si hace falta.
- **Multi-plataforma** desde el día 1 en el diseño (aunque la primera implementación sea solo Instagram), para no quedar atrapado en un modelo de datos Instagram-céntrico.

Casos de uso target:

1. Operador mira el feed unificado de comentarios y DMs de N cuentas.
2. Editor redacta un post, lo agenda para las 19:00, y otro operador lo aprueba.
3. Sistema dispara webhook hacia n8n cuando llega un comentario con una palabra clave.
4. Otra app nuestra consulta `GET /api/v1/accounts/instagram/{id}/posts/{postId}/insights` para mostrar analytics en un dashboard distinto.

---

## 2. Estado actual de la API de Instagram (agosto 2026)

### 2.1 Lo que SÍ se puede hacer

La **Instagram Graph API** (v26.0) es la única vía oficial. La **Basic Display API fue removida en diciembre 2024** y no hay reemplazo para cuentas personales. Las cuentas personales **no se pueden administrar vía API de ningún modo**.

| Capacidad | Endpoint / permiso | Notas |
|---|---|---|
| Leer perfil propio | `GET /me` con `instagram_business_basic` | username, id, bio, foto, cuenta verificada |
| Leer posts propios | `GET /{ig-user-id}/media` | con paginación cursor-based |
| Leer métricas de un post | `GET /{ig-media-id}/insights` | likes, comments, saves, shares, reach, impressions, video_views |
| Leer métricas de cuenta | `GET /{ig-user-id}/insights` | alcance, interacciones, vistas de perfil, por día/rango |
| Leer comentarios | `GET /{ig-media-id}/comments` | con replies anidadas |
| Responder / ocultar / borrar comentarios | `POST /{ig-media-id}/comments`, `POST /{comment-id}` | `instagram_business_manage_comments` |
| Publicar imagen, reel, carrusel (≤10), story | dos pasos: crear contenedor `POST /{ig-user-id}/media` + publicar `POST /{ig-user-id}/media_publish` | `instagram_business_content_publish` |
| Borrar post propio | `DELETE /{ig-media-id}` | agregado en diciembre 2025 |
| Menciones y tags | webhooks `mentions`, `mentioned_comment` | llegan a tu endpoint |
| DMs (conversaciones) | `instagram_business_manage_messages` | **solo 24h después de que el usuario te escribe**; ventana 24h para responder |
| Hashtag search | `GET /ig_hashtag_search` | **solo Facebook Login**, 30 hashtags únicos / 7 días |
| Business Discovery (ver otros perfiles) | `GET /{ig-user-id}?fields=business_discovery.username(...)` | **solo Facebook Login**; la cuenta target debe ser Business/Creator |

### 2.2 Lo que NO se puede hacer (restricciones duras)

Esto es lo que define los límites de producto. **Ningún workaround oficial existe**:

- ❌ Publicar en cuentas personales (deben convertirse a Business/Creator).
- ❌ Editar un post ya publicado (caption, tags, media). Solo se puede borrar.
- ❌ Programar nativamente — la API publica "ahora". El scheduler lo construís vos.
- ❌ Subir archivos locales directamente — la API exige una URL HTTPS pública del archivo (ver §4).
- ❌ Historias con stickers, encuestas, links, countdowns.
- ❌ Live streams (crear ni gestionar).
- ❌ Highlights, guides, posts pineados.
- ❌ Búsqueda por ubicación, keyword o usuario — solo hashtag.
- ❌ Ver listas de followers/followings de nadie.
- ❌ Agregar música con licencia a reels — solo audio original.
- ❌ Shopping/product tags en el flujo de publicación estándar.
- ❌ Filtros, IGTV, formatos de imagen distintos a JPEG (PNG, WebP, MPO, JPS: rechazados).
- ❌ Hashtag search vía Instagram Login — solo Facebook Login.
- ❌ DMs outbound: el cliente tiene que escribirte primero (ventana 24h).

### 2.3 Rate limits

| Límite | Cuota | Ventana | Alcance |
|---|---|---|---|
| Llamadas generales (Standard Access) | 200 × N usuarios | 1h | Por app |
| Content publishing | 25–50 posts | 24h | Por cuenta IG |
| BUC (Business Use Case) | calls / 200 × engaged users | 1h | Por business |
| Hashtag search | 30 únicos | 7 días rolling | Por cuenta IG |
| DMs automatizados | 200 | 1h | Por cuenta IG |
| Hashtag search (Facebook Login) | 30 únicos | 7 días | Por cuenta |
| Respuestas privadas a comentarios | 750 | 1h | Por cuenta |
| Webhook response time | < 5s | por request | Por endpoint |

**Implicación de diseño**: el scheduler de publicaciones tiene que llevar contador diario por cuenta, y un circuit-breaker que respete el rolling window. No podés simplemente "tirar 60 posts a la vez" esperando que funcione.

### 2.4 Webhooks (eventos en tiempo real)

Meta envía webhooks HTTPS a un endpoint público con TLS válido (no se aceptan self-signed). Eventos disponibles:

- `comments` — nuevos comentarios en tus posts.
- `live_comments` — comentarios en vivo.
- `mentions` — cuando te @mencionan en un comentario o caption.
- `mentioned_comment` — mención en un comentario.
- `messages` — DMs entrantes (requiere Messenger Platform).
- `story_insights` — métricas 24h después de que expira la story.

Requisitos:
- `GET /webhooks?hub.mode=subscribe&hub.challenge=...&hub.verify_token=...` para verificación inicial.
- `POST` con header `X-Hub-Signature-256` (HMAC-SHA256 del body con tu App Secret) — **siempre validar**.
- Responder 200 OK en menos de 5 segundos o Meta reintenta.
- Necesitás **Advanced Access** para que Meta te envíe webhooks en producción (no solo en dev/test).

### 2.5 Tokens y ciclo de vida

| Tipo | Vida | Renovación |
|---|---|---|
| Short-lived user token | ~1 hora | Inmediato: exchange por long-lived |
| Long-lived user token | 60 días | Antes de expirar, llamar `/refresh_access_token` |
| Page access token (Facebook Login) | permanente *si* se obtiene del long-lived user token y se solicita `long-lived` explícito | Solo si el user revoca permisos, expira |

**Reglas operativas críticas**:
- Guardar siempre la fecha de expiración y correr un job diario que renueve tokens a < 7 días de vencer.
- Si vence, el user tiene que volver a hacer el flow OAuth completo. Hay que notificar con tiempo.
- Cada cuenta IG conectada = 1 token independiente. Si tenés 5 cuentas, son 5 jobs de refresh.

---

## 3. Arquitectura propuesta

### 3.1 Decisión multi-tenant

**Recomendado: single-tenant en datos, multi-user en identidad.**

- Una sola base de datos, una sola deployment, **N usuarios** con login propio.
- Cada usuario tiene roles y permisos sobre cuentas conectadas.
- Las "cuentas conectadas" (IG, futuras plataformas) son recursos que se asignan a roles.
- Si en el futuro querés exponer esto como SaaS a otros, se puede partir en tenant con poco esfuerzo (agregar `tenant_id` a todas las tablas y middleware de scoping).

Razón: hoy es para uso interno. Multi-tenant completo desde el día 1 suma complejidad (RLS, scoped queries, billing, separación de datos) que no se va a usar. Mejor partir simple y migrar cuando haga falta.

### 3.2 Stack tecnológico

| Capa | Elección | Justificación |
|---|---|---|
| Backend | **Node.js 22 + Fastify + TypeScript** | Async nativo (perfecto para APIs con rate limits), ecosistema maduro, mismo lenguaje que el frontend reduce context switch. |
| Frontend | **React 18 + Vite + TanStack Query + Zustand** | Mismo stack que ChatCentral. TanStack Query maneja cache y refetch; Zustand para estado UI chico. |
| UI | **shadcn/ui + Tailwind + Radix** | Componentes accesibles, customizables, no vendor-locked. |
| DB | **PostgreSQL 16** | JSONB para payloads flexibles de Meta, RLS opcional para futuro tenant isolation, FTS para búsqueda de comentarios. |
| Cache/Queue | **Redis 7** | BullMQ para jobs (publish scheduled, token refresh, sync). Pub/Sub para notificaciones in-app. Rate limit counters. |
| Storage de media | **MinIO (S3-compatible)** local + volumen Docker | Self-hosted, sin dependencia cloud. |
| Reverse proxy | **Caddy** | TLS automático (Let's Encrypt si hay dominio, self-signed para LAN), config mínima, gzip, security headers. |
| Orquestación | **Docker Compose** con imágenes multi-arch | Un solo `docker compose up` para levantar todo. |
| WebSockets | **Fastify + `@fastify/websocket`** | Para notificaciones in-app y eventos live. |
| Auth local | **Argon2id** para passwords + JWT firmado (RS256) + refresh tokens rotativos | Argon2id es el ganador del Password Hashing Competition. |
| Scheduler | **BullMQ delayed jobs** | Redis-backed, sobrevive reinicios, retry con backoff. |
| Observabilidad | **Pino** (logs estructurados) + health endpoints + opcional OpenTelemetry | Empezar simple, no Prometheus/Grafana hasta que duela. |

### 3.3 Diagrama de componentes (alto nivel)

```
┌─────────────────────────────────────────────────────────────────┐
│  Navegador (operator)                                           │
│  React + Vite  ──HTTPS──►  Caddy (reverse proxy + TLS)         │
└─────────────────────────────────────────────────────────────────┘
                │
                ▼
┌─────────────────────────────────────────────────────────────────┐
│  Backend (Fastify)                                              │
│  ┌──────────────┐  ┌──────────────┐  ┌────────────────────┐    │
│  │ REST API     │  │ WS server    │  │ Webhook receiver   │    │
│  │ /api/v1/...  │  │ /ws          │  │ /webhooks/instagram│    │
│  └──────┬───────┘  └──────┬───────┘  └─────────┬──────────┘    │
│         │                 │                    │               │
│         └────────┬────────┴────────────────────┘               │
│                  ▼                                              │
│  ┌──────────────────────────────────────────────────────┐      │
│  │ Service layer (business logic)                        │      │
│  │  - AuthService, RbacService, AuditService             │      │
│  │  - InstagramAdapter (interface)                      │      │
│  │  - InstagramGraphAdapter (impl, v26)                 │      │
│  │  - TiktokAdapter / XAdapter / ... (futuro)           │      │
│  │  - PublishScheduler, CommentSync, InsightsSync       │      │
│  └──────────────────────────────────────────────────────┘      │
│                  │                                              │
│   ┌──────────────┼──────────────┐                              │
│   ▼              ▼              ▼                              │
│ Postgres       Redis (BullMQ)   MinIO                          │
│ - app data     - jobs           - media files                  │
│ - audit log    - rate limits    - thumbnails                   │
│ - tokens       - pub/sub                                      │
└─────────────────────────────────────────────────────────────────┘
                │
                ▼
┌─────────────────────────────────────────────────────────────────┐
│  Meta / X / TikTok (outbound)                                  │
│  graph.facebook.com / graph.instagram.com / api.x.com / ...    │
└─────────────────────────────────────────────────────────────────┘
                ▲
                │ webhooks
                │
       (HTTPS reverse, validados con HMAC)
```

### 3.4 Adapter pattern (clave para multi-plataforma)

```typescript
// Interfaz común
interface SocialAdapter {
  platform: 'instagram' | 'tiktok' | 'x' | 'facebook';

  // OAuth
  getAuthorizationUrl(state: string): string;
  exchangeCode(code: string): Promise<TokenSet>;

  // Account
  getAccount(externalId: string): Promise<Account>;
  listConnectedAccounts(): Promise<Account[]>;

  // Content
  listMedia(externalAccountId: string, cursor?: string): Promise<Paginated<Media>>;
  getMedia(mediaId: string): Promise<Media>;
  getMediaInsights(mediaId: string): Promise<Insights>;
  getAccountInsights(externalAccountId: string, range: DateRange): Promise<Insights>;

  // Comments
  listComments(mediaId: string, cursor?: string): Promise<Paginated<Comment>>;
  replyToComment(commentId: string, text: string): Promise<Comment>;
  hideComment(commentId: string): Promise<void>;
  deleteComment(commentId: string): Promise<void>;

  // Publishing
  publishImage(externalAccountId: string, mediaUrl: string, caption: string): Promise<PublishResult>;
  publishCarousel(...): Promise<PublishResult>;
  publishReel(...): Promise<PublishResult>;
  deleteMedia(mediaId: string): Promise<void>;

  // Webhooks
  verifyWebhookSignature(headers: Headers, body: string): boolean;
  parseWebhookEvent(body: unknown): WebhookEvent;
}
```

Cada adapter traduce el modelo común a su API nativa. El resto del sistema (UI, DB, API pública) no sabe qué plataforma es.

---

## 4. El problema del "media público" (restricción crítica)

Instagram **no acepta uploads directos** vía API. Necesitás pasarle una URL HTTPS pública, sin redirects, sin auth, con `Content-Type` correcto, accesible por los servidores de Meta. Esto rompe el modelo "self-hosted" clásico.

**Opciones evaluadas:**

| Opción | Pros | Contras | Veredicto |
|---|---|---|---|
| **A. ngrok / Cloudflare Tunnel / Tailscale Funnel** | Funciona ya, gratis hasta cierto uso | Dependencia externa, punto único de falla, la URL cambia si no pagás | Útil para dev, frágil para prod |
| **B. Tailscale/Headscale en la red** | Cero config de DNS, solo members del tailnet pueden acceder | Meta **no resuelve nombres .ts.net** — los webhooks fallarían | ❌ No sirve para webhooks |
| **C. Dominio propio + Caddy + Let's Encrypt (DNS-01)** | "Producción de verdad", URLs estables | Necesitás un dominio (~AR$15k/año) y un puerto abierto en el router | Recomendado si vas a usar a largo plazo |
| **D. Solo LAN, sin acceso desde Internet** | Cero superficie de ataque, no necesitás dominio | No podés recibir webhooks de Meta. Sin webhooks, perdés comentarios en tiempo real, menciones, DMs | Solo viable si no te interesan esos eventos |
| **E. Storage S3 público (Backblaze B2 / Cloudflare R2 free tier)** | URLs públicas estables, $0 hasta 10GB | Dependencia cloud, pero barata | Buena alternativa a C |

**Decisión recomendada por fase**:
- **Dev / single-user**: ngrok gratis + MinIO local. Webhooks al ngrok. Para media, ngrok + endpoint propio que sirve desde MinIO.
- **Producción LAN-only** (corto plazo, si el operador está siempre en la casa): Caddy con dominio propio + DNS-01. Los webhooks funcionan porque tenés URL pública estable.
- **Producción seria**: dominio + Caddy + R2/B2 para media (URLs globales, baja latencia desde Meta).

**Implicación de implementación**: el módulo de media tiene que ser un **storage adapter** desde el día 1 (S3-compatible), con dos backends: local (MinIO, expone vía el reverse proxy) y cloud (R2/B2, URLs ya son públicas). El upload flow: usuario sube archivo → backend lo guarda en storage → backend genera URL pública (propia o del bucket) → backend usa esa URL para crear el container de IG.

---

## 5. Modelo de seguridad (análisis profundo)

### 5.1 Capas de identidad

Hay **tres identidades distintas** que no se deben mezclar:

1. **Operador humano** — usuario de la app. Login con email + password + **2FA obligatorio (TOTP)**. JWT propio + refresh token.
2. **Cuenta de red social conectada** — credenciales OAuth contra Instagram. Token largo de 60d, almacenado cifrado. No es identidad de "usuario" sino de "recurso".
3. **API consumer externo** — aplicación o script que llama a nuestra API pública. Se identifica con API key + secret (HMAC), o JWT dedicado con scopes.

Cada capa tiene su propio store, su propio TTL, su propio flujo de revocación.

### 5.1.1 2FA obligatorio (TOTP) — flujo completo

**Requerimiento duro**: todo usuario humano tiene 2FA activo. No se puede usar la app solo con password.

**Stack**: TOTP según RFC 6238, algoritmo SHA-1/256, dígitos=6, periodo=30s, ventana de drift=±1 (tolerancia 90s). Compatible con Google Authenticator, Authy, 1Password, Bitwarden, etc.

**Enrollment (primer login)**:
1. Usuario completa password correcto.
2. Backend genera `secret` de 160 bits con `crypto.randomBytes(20)`.
3. Backend crea URI `otpauth://totp/AdministradorDeRedes:{email}?secret={base32}&issuer=AdministradorDeRedes&algorithm=SHA1&digits=6&period=30`.
4. Frontend muestra QR (librería `qrcode`) + el secret en base32 para entrada manual.
5. Usuario escanea, ingresa un código de 6 dígitos para confirmar.
6. Backend verifica con `speakeasy.totp.verify({ secret, encoding: 'base32', token, window: 1 })`.
7. Si OK: marca `mfa_enrolled_at`, genera **10 códigos de backup** (8 chars alfanuméricos cada uno, `crypto.randomBytes(5).toString('base64url')`), los hashea con Argon2id y guarda los hashes. Muestra los códigos al usuario UNA vez con instrucción de guardar en lugar seguro.
8. Si el usuario pierde el dispositivo: usa un código de backup (one-time, se marca usado), o pide a un Owner/Admin que resetee su 2FA (acción auditada).

**Login (después de enrollment)**:
1. POST `/auth/login` con email + password → backend responde `200 { mfa_required: true, mfa_token: "<opaque-30s-token>" }` (no emite JWT todavía).
2. Frontend muestra el segundo factor (input de 6 dígitos o selector de "usar código de backup").
3. POST `/auth/login/mfa` con `mfa_token` + código → backend verifica y emite JWT + refresh token.
4. `mfa_token` expira en 30 segundos, single-use, atado a la IP del paso 1 para reducir superficie.

**Campos en DB**:
```sql
ALTER TABLE users
  ADD COLUMN mfa_secret_ciphertext BYTEA,        -- cifrado con ENCRYPTION_KEY
  ADD COLUMN mfa_secret_iv BYTEA,
  ADD COLUMN mfa_secret_tag BYTEA,
  ADD COLUMN mfa_enrolled_at TIMESTAMPTZ,
  ADD COLUMN mfa_last_used_counter BIGINT,      -- anti-replay (TOTP code reuse)
  ADD COLUMN mfa_backup_codes_hashes JSONB,     -- ["argon2id$...", ...]
  ADD COLUMN mfa_backup_codes_generated_at TIMESTAMPTZ;

CREATE TABLE mfa_pending_login (
  token          TEXT PRIMARY KEY,
  user_id        UUID NOT NULL,
  ip             INET,
  user_agent     TEXT,
  expires_at     TIMESTAMPTZ NOT NULL,
  consumed       BOOLEAN NOT NULL DEFAULT false
);
```

**Rate limit del factor 2**: 5 intentos por `mfa_token` (después, el token se invalida y el login se reinicia). 10 intentos globales de TOTP/backup code por usuario por hora → lockout 1h con notificación por email.

**Reset de 2FA** (usuario perdió dispositivo y códigos de backup):
1. Owner o Admin accede a `Users → {user} → Reset 2FA`.
2. Confirma con su propio 2FA (cascada de seguridad).
3. Backend: marca `mfa_enrolled_at = NULL`, borra `mfa_secret_*` y `mfa_backup_codes_hashes`, escribe `audit_event { action: 'user.mfa_reset', actor_id: admin.id, target: user.id, reason_if_provided }`.
4. Usuario debe re-enrollar en el próximo login.

**Edge cases cubiertos**:
- Cambio de hora del celular → ventana de drift permite ±1 step.
- QR no escaneable → fallback de entrada manual con secret en base32.
- Cambio de dispositivo → usar código de backup, o pedir reset.
- Secret leak en logs → el secret está cifrado en DB; en respuestas HTTP nunca se devuelve el secret (solo al enrollment).
- Replay attack → guardamos `mfa_last_used_counter` y rechazamos códigos con timestamp ≤ al último usado.
- Backup codes leak parcial → usuario puede regenerar códigos (invalida los anteriores, audit log).

### 5.2 RBAC (roles y permisos)

**Roles predefinidos:**

| Rol | Puede |
|---|---|
| **Owner** | Todo, incluyendo invitar usuarios, borrar cuentas conectadas, ver audit log, rotar API keys. |
| **Admin** | Conectar/desconectar cuentas, gestionar usuarios (excepto otros Admin/Owner), configurar notificaciones. |
| **Editor** | Crear/editar/programar posts, responder comentarios, enviar DMs. No puede borrar cuentas conectadas. |
| **Moderator** | Solo responder/ocultar/borrar comentarios y DMs. No puede publicar posts. |
| **Viewer** | Solo lectura: ver posts, insights, comentarios. No mutar nada. |
| **API Service** | Cuenta no humana, con scopes de API explícitos. Ej: "solo lectura de insights", "puede publicar en cuenta X". |

**Scopes granulares (no solo roles)** — algunas acciones se otorgan por scope, no por rol:

```
account:read            account:connect         account:disconnect
post:read               post:create             post:schedule
post:publish            post:delete
comment:read            comment:reply           comment:hide           comment:delete
dm:read                 dm:send
insights:read
user:invite             user:manage             user:read
api_key:manage          audit:read              settings:manage
notification:manage     webhook_out:manage
```

**Asignación de permisos**:
- Por rol (plantilla) + **asignación de cuentas** ("Editor Juan puede actuar sobre cuenta IG @foo y @bar, pero no @baz").
- Es decir: **dos dimensiones**, no una. Un usuario puede ser Editor y tener acceso solo a 2 de 5 cuentas.

**Implementación**:
- Tabla `users`, `roles`, `permissions`, `role_permissions`, `user_account_grants`.
- Middleware `requirePermission(scope, accountId)` que valida en cada endpoint mutador.
- Tests: matriz rol × scope × cuenta-grant = pass/fail.

### 5.3 Almacenamiento de tokens sociales

Los tokens de Instagram son **secrets de alta sensibilidad**. Si se filtran, alguien puede hacerse pasar por tu cuenta.

**Reglas operativas**:
1. **Cifrado en reposo** con AES-256-GCM. La clave maestra (`ENCRYPTION_KEY`) vive en variable de entorno, **nunca** en la DB ni en el repo. Rotación: si la rotás, hay que re-cifrar todos los tokens existentes.
2. **Columna separada** `ig_access_token_ciphertext` (BYTEA) + `ig_access_token_iv` (BYTEA) + `ig_access_token_auth_tag` (BYTEA). Nunca concatenar, siempre columnas separadas.
3. **Nunca loguear** el token. Logger con un helper `safeTokenPreview(token)` que muestra los últimos 4 chars (`"****abcd"`).
4. **Refresh proactivo**: job diario que mira `token_expires_at < now + 7d` y renueva. Si vence, marcar la cuenta como `disconnected` y notificar a Owner/Admin.
5. **Detección de anomalías**: si Meta devuelve error de token inválido en una llamada, marcar la cuenta como `needs_reauth` y pedir reconnect.

**Key management**:
- Local: `ENCRYPTION_KEY` en `.env` (no commiteado, `.gitignore`).
- Producción seria: usar un KMS (AWS KMS, GCP KMS, Vault). Para empezar self-hosted, alcanza con variable de entorno bien protegida en el host.

### 5.4 API pública (para integraciones externas)

El usuario quiere poder conectar con n8n / otros sistemas. El modelo de auth:

**Opción A: API Key + Secret con HMAC** (recomendado para integraciones server-to-server)
```
Headers:
  X-API-Key:    pk_live_abc123
  X-Timestamp:  1693000000
  X-Signature:  hex(hmac_sha256(secret, "GET\n/api/v1/accounts\n1693000000\n"))
```
- Ventaja: stateless, fácil de implementar en otros lenguajes.
- El timestamp evita replay (rechazar si >5min de skew).
- La firma cubre método + path + body + timestamp.

**Opción B: OAuth2 client_credentials** (si en el futuro se expone a terceros)
- Cada consumer tiene client_id + client_secret.
- POST /oauth/token → access_token (1h) + refresh_token.

**Para empezar**: solo A. Simple y suficiente.

**Scopes de la API pública** (subconjunto de los de RBAC, expuestos como strings):

```
accounts:read      posts:read          posts:publish
posts:delete       comments:read       comments:reply
comments:moderate  insights:read       webhooks:manage
```

Cada API key tiene una lista de scopes asignados al crearla. Rate limit por key (no por IP) — típicamente 100 req/min por defecto, configurable.

### 5.5 Audit log (inmutable, append-only)

Cada acción que mute estado o acceda a datos sensibles genera un evento. **No se puede borrar, no se puede editar.**

**Esquema**:
```sql
CREATE TABLE audit_event (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_type      TEXT NOT NULL,         -- 'user' | 'api_key' | 'system' | 'webhook'
  actor_id        UUID,                  -- null si system
  actor_label     TEXT NOT NULL,         -- "juan@ejemplo.com" / "pk_live_abc" / "token_refresh_job"
  source_ip       INET,
  user_agent      TEXT,
  action          TEXT NOT NULL,         -- "post.published" / "user.invited" / "comment.replied"
  resource_type   TEXT,                  -- "post" / "comment" / "user" / "account"
  resource_id     TEXT,
  account_id      UUID,                  -- scoping por cuenta IG cuando aplica
  outcome         TEXT NOT NULL,         -- "success" | "failure" | "denied"
  metadata        JSONB,                 -- diffs, ids externos, errores
  request_id      UUID,                  -- para correlación con logs
  prev_hash       BYTEA,                 -- hash del evento anterior (hash chain)
  hash            BYTEA NOT NULL         -- hash de este evento
);

-- Append-only enforcement
CREATE RULE no_audit_update AS ON UPDATE TO audit_event DO INSTEAD NOTHING;
CREATE RULE no_audit_delete AS ON DELETE TO audit_event DO INSTEAD NOTHING;

-- Indexes
CREATE INDEX idx_audit_actor_time ON audit_event(actor_id, occurred_at DESC);
CREATE INDEX idx_audit_account_time ON audit_event(account_id, occurred_at DESC) WHERE account_id IS NOT NULL;
CREATE INDEX idx_audit_action ON audit_event(action, occurred_at DESC);
```

**Acciones que disparan audit** (mínimo viable):
- Login / logout / failed login
- Token refresh / token expired
- Cuenta IG conectada / desconectada
- Post creado, programado, publicado, falló, borrado
- Comentario respondido / ocultado / borrado
- DM enviado
- Usuario invitado / rol cambiado / desactivado
- API key creada / rotada / revocada
- Settings cambiados (notificaciones, webhooks out, etc.)
- Webhook in recibido (id del evento Meta)
- Webhook out disparado (id, status code)

**Visibilidad**: solo Owner y Admin pueden ver el audit log, y solo de las cuentas a las que tienen acceso. Filtrable por actor, acción, fecha, cuenta. Exportable a CSV/JSON.

**Tamper evidence**: cada evento guarda el hash del anterior (hash chain). Cualquier intento de borrar/modificar rompe la cadena. Verificación periódica de la cadena por un job.

### 5.6 Defensa perimetral

| Capa | Control |
|---|---|
| **TLS** | Obligatorio. Caddy lo maneja. Self-signed para LAN pura, Let's Encrypt (DNS-01) si hay dominio. |
| **CORS** | Whitelist estricto de origins permitidos. Por defecto: solo el dominio del propio frontend. |
| **CSP** | Header estricto, no `unsafe-inline` salvo que sea necesario (shadcn necesita nonce). |
| **HSTS** | Activado si hay dominio público. |
| **Rate limit** | Por IP para endpoints públicos (login, OAuth callback). Por usuario para endpoints autenticados. Por API key para `/api/v1/...`. Por cuenta IG para llamadas al adapter. |
| **Brute force** | Lockout progresivo tras N intentos fallidos de login (5 → 15min, 10 → 1h, 20 → ban 24h). Notificación al usuario por email si pasa el primer escalón. |
| **CSRF** | Doble cookie o token en header para mutaciones. API stateless usa HMAC que ya previene CSRF. |
| **SQL injection** | Parametrized queries (knex/pg). Nunca concatenar. |
| **XSS** | React escapa por default. CSP adicional. |
| **Path traversal** | Validación estricta de filenames en upload. Whitelist de extensiones. |
| **Secrets en logs** | Helper `redact()` aplicado a todo el logger. Test: que un log de error de OAuth no incluya el token. |
| **Headers** | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`. |
| **Health** | `/health` (liveness, no auth) y `/ready` (readiness, chequea DB/Redis). No exponer info sensible. |

### 5.7 Encriptación y secretos

- **En tránsito**: TLS 1.2+ obligatorio, cipher suites modernos.
- **En reposo**: DB cifrada con `pgcrypto` para campos ultra-sensibles (DNI, datos personales identificables si los hubiera). Volúmenes Docker cifrados si el host lo soporta (LUKS / FileVault / BitLocker).
- **Secretos de la app**: `APP_SECRET`, `ENCRYPTION_KEY`, `JWT_PRIVATE_KEY`, `META_APP_SECRET`, `META_APP_ID` en `.env`. `.env` en `.gitignore` desde el día 1. Template `.env.example` con valores dummy.
- **Rotación de secretos**: documentar el procedimiento (generar nuevo, reiniciar, re-cifrar). No automatizar hasta que duela la primera vez.

---

## 6. Sistema de notificaciones

### 6.1 Eventos que disparan notificaciones

| Evento | Severidad | Default |
|---|---|---|
| Nuevo comentario en tu post | info | ON |
| Mención (@) en comentario o caption | info | ON |
| DM recibido | info | ON |
| Comentario con palabra bloqueada por moderación | warning | ON |
| Post programado **publicado OK** | info | ON (digest) |
| Post programado **falló al publicar** | error | ON (inmediato) |
| Token de cuenta IG vence en <7 días | warning | ON |
| Token de cuenta IG **venció** | error | ON (inmediato) |
| Rate limit de Meta cerca del límite (80%) | warning | ON |
| Usuario invitado / rol cambiado | info | ON (digest) |
| Login desde IP nueva | warning | ON (inmediato al usuario, no a Owner) |
| API key creada / revocada | info | ON (inmediato) |
| Backup completado | info | OFF (digest semanal) |
| Disco del storage >80% | warning | ON |

### 6.2 Canales de entrega

1. **In-app** (WebSocket push) — siempre. Banner + contador en la campana + panel de notificaciones.
2. **Email** — para errores y digest. SMTP configurable (StartTLS).
3. **Webhook out** (HTTP POST saliente) — para integrar con n8n, Slack, Discord, lo que sea. El usuario define la URL y un secret HMAC. El payload es JSON con el evento normalizado.
4. **Push (PWA)** — opcional, agregar después si se necesita mobile.

### 6.3 Preferencias de notificación

Granularidad: **por evento × por cuenta IG × por canal**.

```
                          in-app    email    webhook_out
post.published             ✅        digest    ✅ (default)
post.failed                ✅        ✅        ✅
comment.new                ✅        off       ✅
comment.spam_detected      ✅        ✅        ✅
dm.new                     ✅        off       ✅
token.expiring             ✅        ✅        ✅
user.invited               ✅        digest    off
```

Adicional: **horario de silencio** (no enviar emails entre 22:00 y 08:00 salvo errores críticos). **Resumir / digest** (en vez de 50 emails de comentarios, uno cada 4 horas).

### 6.4 Modelo de datos

```sql
CREATE TABLE notification (
  id              UUID PRIMARY KEY,
  user_id         UUID NOT NULL REFERENCES users(id),
  event_type      TEXT NOT NULL,
  severity        TEXT NOT NULL,
  title           TEXT NOT NULL,
  body            TEXT,
  payload         JSONB,                -- data específica del evento
  account_id      UUID,                 -- scoping
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at         TIMESTAMPTZ,
  delivered_via   TEXT[] NOT NULL DEFAULT '{}'::TEXT[]  -- ['in_app', 'email', 'webhook_out']
);

CREATE TABLE notification_preference (
  user_id         UUID NOT NULL,
  event_type      TEXT NOT NULL,
  channel         TEXT NOT NULL,        -- 'in_app' | 'email' | 'webhook_out'
  enabled         BOOLEAN NOT NULL DEFAULT true,
  account_id      UUID,                 -- null = default para todas las cuentas
  PRIMARY KEY (user_id, event_type, channel, COALESCE(account_id, '00000000-0000-0000-0000-000000000000'))
);

CREATE TABLE webhook_out_subscription (
  id              UUID PRIMARY KEY,
  user_id         UUID NOT NULL,
  url             TEXT NOT NULL,
  secret          TEXT NOT NULL,        -- HMAC secret
  event_types     TEXT[] NOT NULL,
  enabled         BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 7. Despliegue local + acceso remoto

### 7.1 Docker Compose (todo-en-uno)

```yaml
# docker-compose.yml (resumido)
services:
  caddy:
    image: caddy:2-alpine
    ports: ["80:80", "443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config

  backend:
    build: ./backend
    environment:
      - DATABASE_URL=postgres://...
      - REDIS_URL=redis://...
      - MINIO_*
      - ENCRYPTION_KEY
      - META_APP_ID
      - META_APP_SECRET
    depends_on: [postgres, redis, minio]
    # No expone puertos al host — solo Caddy llega

  frontend:
    build: ./frontend
    environment:
      - VITE_API_BASE=/api
    # Build estático, lo sirve Caddy

  postgres:
    image: postgres:16-alpine
    volumes: [pgdata:/var/lib/postgresql/data]
    environment: [POSTGRES_PASSWORD, POSTGRES_DB]

  redis:
    image: redis:7-alpine
    volumes: [redisdata:/data]

  minio:
    image: minio/minio:latest
    command: server /data --console-address ":9001"
    volumes: [miniodata:/data]
    # Acceso solo desde la red interna de Docker
```

### 7.2 Imágenes multi-arch

`Dockerfile` con `buildx` para generar imágenes `linux/amd64` (Intel/AMD, Windows WSL, Mac Intel) y `linux/arm64` (Apple Silicon, Raspberry Pi, ARM Linux). Sin esto, en Mac M1/M2 la emulación x86 vuelve la app 5-10x más lenta.

### 7.3 Acceso desde la LAN

Dos opciones:

**A. Solo LAN (sin abrir puertos al router)**:
- Caddy escucha en `:80`/`:443` y sirve con TLS self-signed o HTTP plano.
- Los operadores instalan el certificado self-signed en sus máquinas (o aceptan la advertencia del browser la primera vez).
- Webhooks de Meta **no funcionan** en este modo. Si se necesitan webhooks, hay que pasar a opción B.

**B. LAN + un puerto al router** (recomendado para producción hogareña):
- Caddy en `:443` con Let's Encrypt (DNS-01 con tu registrador: Cloudflare, Porkbun, etc.).
- Port forward del router: externo 443 → interno IP-del-host:443.
- URL pública: `https://redes.tudominio.com`.
- Webhooks funcionan. Media se sirve desde esa misma URL.

**C. Tailscale/Headscale para operadores**:
- Los operadores se conectan por Tailscale (capa de red, no aplicación).
- Acceso a `https://redes.local.ts.net` desde cualquier dispositivo con Tailscale.
- Combinable con A o B.

### 7.4 Instalador

`./install.sh` que:
1. Detecta SO y arch.
2. Genera `docker-compose.override.yml` con puertos y volumes según el host.
3. Genera `.env` con secrets aleatorios seguros (`openssl rand -hex 32`).
4. Pide al usuario el dominio (si eligió opción B) y configura Caddy.
5. Corre `docker compose up -d --build`.
6. Muestra URL y credenciales del admin inicial.

### 7.5 Hardening del servidor de producción (VPS)

Checklist obligatorio antes de exponer a Internet. Va en un script `scripts/harden-server.sh` y en un documento `docs/SERVER-HARDENING.md`.

**SSH**:
- Key-only auth, passwords deshabilitados en `/etc/ssh/sshd_config`.
- Cambiar puerto default (ej: 2222) para reducir ruido de bots.
- `AllowUsers` con lista explícita.
- `fail2ban` con jail SSH (3 intentos → 1h ban).

**Firewall**:
- `ufw` (o `nftables`) con default deny.
- Permitir solo: 22/TCP (SSH, en el puerto custom), 80/TCP (Caddy, redirect a 443), 443/TCP (Caddy).
- Denegado: 5432 (Postgres), 6379 (Redis), 9000/9001 (MinIO), 3000 (backend), 5173 (frontend) — todo queda en la red interna de Docker, **nunca expuesto al host**.

**Sistema operativo**:
- `unattended-upgrades` habilitado para security patches automáticos.
- `apt list --upgradable` revisado semanalmente.
- Kernel actualizado.
- No instalar servicios innecesarios (solo Docker + fail2ban + ufw).

**Docker**:
- Docker daemon con `userland-proxy=false`, `no-new-privileges=true` en `daemon.json`.
- Containers corren como usuario no-root donde sea posible.
- `--read-only` flag en volumes que no necesitan escribir.
- Imágenes con tag específico, no `:latest` (reproducibilidad).
- `docker scan` o Trivy en CI para CVE scan.

**Backups off-site**:
- Cron diario: `pg_dump` cifrado con `gpg` + sync a Backblaze B2 o S3.
- Sync de MinIO a B2/S3 incremental.
- Retention: 7 daily, 4 weekly, 6 monthly.
- Test de restore mensual (cron con alerta si falla).

**Monitoreo mínimo**:
- Healthcheck externo (UptimeRobot free o similar) que pega a `/health` cada 5min.
- Alerta por email/Slack si `/health` da != 200.
- Alerta si disco > 80% o < 5GB libres.
- Alerta si cert TLS expira en < 14 días (Caddy lo renueva solo, pero por las dudas).

**Logs centralizados**:
- Docker logs rotados por `logrotate` o `json-file` driver con `max-size=10m, max-file=3`.
- Opcional: Loki + Grafana para búsqueda.

**Failover / recovery**:
- Snapshot del VPS completo (DigitalOcean / Hetzner / Linode tienen esto) antes de cambios grandes.
- Documento de recovery: "si el VPS muere, restaurar desde snapshot o levantar nuevo + restaurar DB desde último backup cifrado".

---

## 8. Modelo de datos (core)

Tablas principales (Postgres):

```sql
-- Identidad local
users              (id, email, password_hash, display_name, status, mfa_secret, created_at, last_login_at)
sessions           (id, user_id, refresh_token_hash, user_agent, ip, expires_at, revoked_at)
roles              (id, name)  -- 'owner' | 'admin' | 'editor' | 'moderator' | 'viewer' | 'api_service'
permissions        (id, scope)  -- 'post:publish', 'comment:reply', etc.
role_permissions   (role_id, permission_id)
user_roles         (user_id, role_id)

-- Cuentas conectadas (multi-plataforma)
connected_accounts (id, user_id_owner, platform, external_id, handle, display_name,
                    avatar_url, access_token_ciphertext, access_token_iv, access_token_tag,
                    refresh_token_ciphertext, ..., token_expires_at, scopes_granted,
                    status, connected_at, last_synced_at)
user_account_grants (user_id, account_id, granted_permissions TEXT[])

-- Contenido (modelo unificado, campos IG-specific nullable)
media              (id, account_id, external_id, platform, media_type, caption,
                    permalink, thumbnail_url, media_url, alt_text,
                    published_at, created_via, created_by_user_id, status)
media_metrics      (id, media_id, captured_at, likes, comments, shares, saves,
                    reach, impressions, video_views)
account_metrics    (id, account_id, captured_at, window, followers, reach, profile_views, ...)

comments           (id, media_id, external_id, parent_external_id, author_handle,
                    author_avatar, text, like_count, reply_count, hidden, deleted,
                    created_at, fetched_at)
comment_replies    (id, parent_comment_id, external_id, text, sent_by_user_id, sent_at)

-- Publicación
publish_jobs       (id, account_id, created_by_user_id, kind, payload JSONB,
                    scheduled_for, status, attempts, last_error, external_media_id,
                    created_at, completed_at)

-- DMs (si se implementa)
conversations      (id, account_id, external_thread_id, participant_handle, last_message_at)
messages           (id, conversation_id, external_id, direction, text, sent_at, fetched_at)

-- Notificaciones
notification              (...)
notification_preference   (...)
webhook_out_subscription  (...)

-- Audit
audit_event        (id, occurred_at, actor_type, actor_id, actor_label, source_ip,
                    user_agent, action, resource_type, resource_id, account_id,
                    outcome, metadata JSONB, request_id, prev_hash, hash)

-- API pública
api_keys           (id, name, key_prefix, key_hash, secret_hash, created_by_user_id,
                    scopes TEXT[], rate_limit_per_min, last_used_at, expires_at, revoked_at)
```

---

## 9. Endpoints (API pública v1)

```
# Auth
POST   /api/v1/auth/login
POST   /api/v1/auth/logout
POST   /api/v1/auth/refresh
POST   /api/v1/auth/password/change

# Conectadas
GET    /api/v1/accounts                    # lista cuentas conectadas
GET    /api/v1/accounts/{id}               # detalle
DELETE /api/v1/accounts/{id}               # desconecta (requiere account:disconnect)

# OAuth Instagram
GET    /api/v1/oauth/instagram/start
GET    /api/v1/oauth/instagram/callback

# Posts
GET    /api/v1/accounts/{id}/media
GET    /api/v1/accounts/{id}/media/{mediaId}
GET    /api/v1/accounts/{id}/media/{mediaId}/insights
POST   /api/v1/accounts/{id}/media         # crea + publica (o schedule)
DELETE /api/v1/accounts/{id}/media/{mediaId}

# Comentarios
GET    /api/v1/accounts/{id}/media/{mediaId}/comments
POST   /api/v1/accounts/{id}/media/{mediaId}/comments
POST   /api/v1/comments/{commentId}/hide
DELETE /api/v1/comments/{commentId}

# Insights
GET    /api/v1/accounts/{id}/insights?from=&to=&metric=

# Webhooks out (subscribers)
GET    /api/v1/webhooks/subscriptions
POST   /api/v1/webhooks/subscriptions
DELETE /api/v1/webhooks/subscriptions/{id}

# API keys
GET    /api/v1/api-keys
POST   /api/v1/api-keys
DELETE /api/v1/api-keys/{id}

# Notificaciones
GET    /api/v1/notifications
PATCH  /api/v1/notifications/{id}          # mark as read
GET    /api/v1/notifications/preferences
PATCH  /api/v1/notifications/preferences

# Audit
GET    /api/v1/audit?actor=&action=&from=&to=

# Webhook in (Meta)
GET    /webhooks/instagram                 # verification handshake
POST   /webhooks/instagram                 # eventos
```

Documentado con OpenAPI 3.1 (Swagger UI incluido en dev, JSON en `/api/v1/openapi.json`).

---

## 10. Plan de implementación por fases

Cada fase termina con:
- Tests (unit + integration) pasando.
- `docker compose up --build` valida toda la stack.
- Un commit aislado en un feature branch, con PR para review.

### Fase 0 — Bootstrap (1-2 sesiones)
- Estructura de monorepo (`backend/`, `frontend/`, `docs/`).
- `docker-compose.yml` con Postgres + Redis + MinIO + Caddy + backend + frontend, todo en una red interna.
- Backend: Fastify con `/health`, `/ready`, logger Pino, config desde `.env`, health check de DB/Redis.
- Frontend: Vite + React + shadcn, página de "Hola mundo" servida por Caddy.
- Script `install.sh` que genera `.env` con secrets aleatorios.
- Migraciones con `node-pg-migrate`.
- CI: GitHub Actions para lint + typecheck + tests + build de las imágenes.

### Fase 1 — Identidad local + 2FA + RBAC (3-4 sesiones)
- Tablas `users`, `roles`, `permissions`, `user_roles`, `mfa_pending_login`.
- Argon2id para passwords, JWT RS256 con refresh tokens rotativos.
- **2FA TOTP obligatorio** (ver §5.1.1): enrollment con QR, verificación por código, backup codes hasheados, reset auditado.
- Login con flujo de 2 pasos (`/auth/login` → `/auth/login/mfa`).
- Middleware `requireAuth` y `requirePermission(scope, accountId?)`.
- Frontend: login page, enrollment wizard, layout con sidebar, user menu (con indicador de 2FA activo), página de "Códigos de backup".
- Tests: matrix de permisos, anti-replay TOTP, expiración de `mfa_token`, rate limit de 2FA.

### Fase 2 — Conexión Instagram (OAuth) (2-3 sesiones)
- Tablas `connected_accounts` con cifrado de tokens.
- Endpoint `GET /api/v1/oauth/instagram/start` y `/callback`.
- Flujo: usuario hace click → redirect a Meta → vuelve con code → exchange por token → guardar cifrado.
- Job diario de refresh de tokens (< 7 días de expirar).
- Frontend: pantalla "Conectar cuenta Instagram", lista de cuentas conectadas, estado de cada una.
- Setup de Meta App y test con cuenta propia.

### Fase 3 — Lectura de datos (media + insights + comments) (3-4 sesiones)
- Adapter Instagram con métodos GET (listMedia, getMedia, getMediaInsights, getAccountInsights, listComments).
- Sincronización inicial: job que trae últimos N posts al conectar.
- Polling incremental cada X minutos para nuevos posts/comments (después se reemplaza con webhooks).
- Frontend: vista de cuenta con grid de posts, drill-down con insights, lista de comentarios.
- Rate limit local: tracking de 200 req/h, circuit breaker.

### Fase 4 — Webhooks Meta (2-3 sesiones)
- Endpoint `GET /webhooks/instagram` con handshake.
- Endpoint `POST /webhooks/instagram` con validación de `X-Hub-Signature-256`.
- Suscripción a `comments`, `mentions`, `live_comments` (lo que esté aprobado).
- Procesamiento: encolar job que fetch el detalle y guardar.
- Idempotencia por `event_id` de Meta (evitar duplicados en retries).
- Documentación: cómo configurar el tunnel/dominio público para que Meta llegue.

### Fase 5 — Publicación (3-4 sesiones)
- Storage adapter: local (MinIO) + cloud (R2/B2) — ambos S3-compatible.
- Upload UI: drag&drop, preview, validación de formato (JPEG, MP4, MOV) y tamaño.
- Crear post en draft → schedule → BullMQ delayed job → al disparar, llamar al adapter para crear container + publish.
- Tracking de rate limit diario (25–50 posts/24h por cuenta).
- UI: calendario de programación, estado de jobs (queued / publishing / published / failed), retry manual.
- Manejo de errores: si falla, marcar y notificar; permitir reintentar.

### Fase 6 — Comentarios y DMs (3-4 sesiones)
- Listar comentarios con replies anidadas.
- Responder / ocultar / borrar.
- Búsqueda por texto.
- Moderación automática: palabras bloqueadas → ocultar + notificar.
- DMs: lista de conversaciones, responder, plantilla, ventana 24h tracking.
- Webhook `messages` entrante.

### Fase 7 — Notificaciones (2-3 sesiones)
- Tablas y modelo descripto en §6.
- WebSocket para push in-app.
- Worker de email con queue (no bloquear request).
- Webhook out: suscripción + entrega con HMAC + retry.
- UI: panel de preferencias granular.
- Test: usuario recibe notificación en el canal correcto, no recibe en canales deshabilitados.

### Fase 8 — API pública (2-3 sesiones)
- API keys con scopes.
- Middleware de auth con HMAC.
- Rate limit por key.
- OpenAPI 3.1 + Swagger UI en dev.
- Documentación con curl examples.
- Audit log de cada llamada.

### Fase 9 — Multi-plataforma (cuando se quiera)
- Implementar `TiktokAdapter` o `XAdapter`.
- El resto del sistema no necesita cambios — solo agregar el adapter y los campos específicos de la plataforma en `connected_accounts` y `media`.

### Fase 10 — Hardening (continuo, no es una fase puntual)
- Tests E2E con Playwright.
- Backup automático de Postgres (cron + `pg_dump` cifrado).
- Backup de MinIO (sync a otro disco / B2).
- Métricas con OpenTelemetry.
- Documentación de disaster recovery.

---

## 11. Decisiones

### Cerradas (26-ago-2026)
1. **Backend**: Node 22 + Fastify + TypeScript.
2. **Multi-tenant**: single-tenant con migration path.
3. **Despliegue**: servidor de producción con Docker (no LAN, no tunnel).
4. **Media público**: URL del propio dominio (Caddy sirve desde MinIO/volumen).
5. **2FA**: obligatorio para todos los usuarios (TOTP RFC 6238, códigos de backup, recovery auditado).
6. **UI**: bilingüe es-AR + en con react-i18next desde día 1.

### Pendientes para cuando lleguemos a la fase correspondiente
- **Fase 1**: SSO (Google/Microsoft) o solo email+password+2FA. Asumido: solo email+password+2FA.
- **Fase 2**: Meta App propia vs. compartida. Recomendado: propia (necesaria para Advanced Access).
- **Fase 5**: Push notifications PWA. Asumido: no por ahora.
- **Fase 6**: SLA de moderación automática (palabras bloqueadas). Lista inicial: a definir con vos.
- **Fase 7**: SMTP provider (StartMail, Mailgun, SES). Asumido: SMTP genérico configurable.

---

## 12. Riesgos identificados y mitigación

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Meta revoca el Advanced Access | Alto: webhooks y permisos caen | Empezar en dev mode con cuentas propias. App Review con caso claro y demo funcional. Backup: degradar a polling. |
| Cambios de API sin aviso | Medio: hay que migrar endpoints | Pinear versión de API (`v22.0` por ahora), tests E2E contra Meta que detecten breaking changes. |
| Token de admin se filtra | Crítico: alguien toma control de la app | MFA TOTP obligatorio para Owner/Admin. Audit log de logins. Rate limit + lockout. |
| ngrok/Cloudflare se cae | Bajo si solo se usa como tunnel | Tener switch a dominio propio. |
| Disco del host lleno | Medio: falla DB o storage | Monitoreo con alerta a 80% y 95%. Backup rotation. |
| Alguien sube contenido que viola ToS | Medio: Meta puede suspender la app | No publicar contenido explícito. Rate limit por usuario. Audit trail. Términos de uso internos. |
| Pérdida de secrets en `.env` | Alto: tokens de IG expuestos | `.gitignore` desde día 1. Script de instalación genera nuevos. Rotación documentada. |

---

## 13. Out of scope (por ahora)

- Live streams (Meta no expone).
- Stories con stickers/polls (Meta no expone).
- Edición de posts ya publicados.
- Soporte de cuentas personales.
- Auto-DM masivo / growth hacking (anti-spam de Meta).
- Analytics cross-platform (comparar IG vs TikTok vs X) — la arquitectura lo permite, la UI no es objetivo inicial.
- Billing / multi-customer (si se quiere SaaS).

---

**Próximo paso**: una vez confirmes las decisiones del §11, arranco con la Fase 0 (bootstrap del monorepo + Docker Compose + backend/frontend mínimos con health checks).
