# AGENTS.md

Lanzadera web: portal de entrada a las aplicaciones de Defensa y Seguridad y administración de accesos y permisos.

**Stack:** TypeScript · Fastify + Kysely/pg + Zod · React + Vite + TanStack Query · Biome · Vitest · PostgreSQL 16 · Argon2.

## Cómo ejecutarlo

- `docker compose up -d` → app en http://localhost:8000 (PostgreSQL no publica puertos). Datos de prueba: `docker compose exec -e ALLOW_DEV_SEED=1 app node dist/server/seed.js`.
- `pnpm dev` → servidor y Vite en local (necesita `DATABASE_URL` y `SESSION_SECRET` de ≥32 caracteres; `pnpm db:migrate`, `ALLOW_DEV_SEED=1 pnpm db:seed`).
- `pnpm test` → Vitest contra una PostgreSQL real (`DATABASE_URL`); en CI es un servicio `postgres:16`. Antes del PR: `pnpm check`, `pnpm typecheck`, `pnpm build`.
- Acceso provisional, **solo local y pruebas**: `lucia.martin@ejemplo.test` (usuaria), `marta.iglesias@ejemplo.test` (admin), contraseña `Lanzadera-dev-2026`.

## Reglas de trabajo

- PR pequeño contra `main`; el título es un Conventional Commit (`feat: ...`, `fix: ...`).
- CI en verde y squash con auto-merge. Cada merge a `main` publica la imagen.
- Issue solo para trabajo planificado. Un retoque pequeño no planificado va como PR directo, y su título indica de dónde viene la petición.
- Nada de datos reales, nombres de máquina, detalles de infraestructura ni secretos en el repo.
- Todo el SQL vive en el esquema `lanzadera`. Los datos de resumen son sintéticos hasta conectar cada aplicación.
