# lanzadera-web

Lanzadera: punto de entrada a las aplicaciones de Defensa y Seguridad y administración de accesos y permisos. Proyecto en construcción.

## Arranque rápido

```sh
docker compose up -d                           # http://localhost:8000 (migra al arrancar)
docker compose exec -e ALLOW_DEV_SEED=1 app node dist/server/seed.js   # usuarios y aplicaciones sintéticos
```

Para desarrollar: Node 24 y pnpm (`corepack enable`), luego `pnpm install` y `pnpm dev`
(variables `DATABASE_URL` y `SESSION_SECRET`; migraciones con `pnpm db:migrate`, datos con `ALLOW_DEV_SEED=1 pnpm db:seed`).
Las normas de trabajo están en [AGENTS.md](AGENTS.md).

## Acceso provisional (solo local y pruebas)

Hasta que exista la autenticación definitiva, el acceso es una lista cerrada de usuarios sintéticos.
Todos comparten la contraseña `Lanzadera-dev-2026` (solo local y pruebas).

| Usuario                                                     | Perfil                                               |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| `lucia.martin@ejemplo.test`                                 | Tramitadora, 8 aplicaciones (sin Seguridad ni BRASS) |
| `marta.iglesias@ejemplo.test`, `ivan.roldan@ejemplo.test`   | Administración                                       |
| `jorge.castillo@ejemplo.test`, `elena.navarro@ejemplo.test` | Usuarios con pocas aplicaciones                      |

Tras 5 intentos fallidos la cuenta se bloquea 15 minutos. Durante el bloqueo se responde el mismo 401
genérico que ante una contraseña incorrecta (también con la contraseña correcta), para no revelar qué correos existen.

El script de siembra se niega a ejecutarse sin `ALLOW_DEV_SEED=1`: nunca debe correr en producción.

## Ver como otra persona (suplantación)

Las personas administradoras pueden ver la Lanzadera como la ve otra persona (`/admin/personas`, «Ver como»). No se puede
suplantar a otra persona administradora ni a uno mismo. Hay que dar un motivo (≥ 10 caracteres) y una duración de 15, 30 o 60 minutos.

- **Ver** (por defecto): solo lectura. El servidor rechaza con 403 toda petición que no sea GET/HEAD/OPTIONS, salvo los
  endpoints de control (`POST /api/suplantacion`, `/actuar`, `/salir`) y `POST /api/auth/logout`.
- **Actuar**: escalada explícita con un segundo motivo. Cada escritura debe llevar la cabecera `X-Confirmar-Actuar: 1`
  (la interfaz la envía tras confirmar; sin ella, 428), queda auditada con ambas identidades y la persona vista recibe un aviso
  en `avisos_usuario`. Hoy la interfaz no tiene acciones de escritura: las futuras deben enviar esa cabecera tras pedir confirmación.
- Al vencer `fin_previsto` el servidor la cierra como «caducada» y la sesión vuelve a la persona administradora. Cerrar sesión también la termina.
- Cada petición hecha durante una suplantación (lecturas incluidas) se anota en `lanzadera.auditoria` con `actor_id`, `sujeto_id`,
  `suplantacion_id`, método, ruta, IP y código de respuesta. El historial está en `/admin/suplantaciones` (`GET /api/suplantaciones`).
- `/api/me` y `/api/resumen` responden como la persona vista; `/api/me` añade `suplantacion`. Los endpoints de administración
  se evalúan siempre con la persona administradora real.

## Detrás de un proxy

`TRUST_PROXY` indica de qué proxies se fía la app para leer `X-Forwarded-*` (y marcar la cookie como `Secure` con HTTPS).
Sin definir (valor por defecto, y en `compose.yml` local) no se fía de ninguno. Admite un número de saltos o una lista
de IP/CIDR separados por comas. Detrás de Nginx Proxy Manager debe valer `1`.
