import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Kysely, Transaction } from "kysely";
import type { Modo, SuplantacionActiva } from "../shared/suplantacion.js";
import type { AuthDeps } from "./auth.js";
import type { Database } from "./db.js";
import { sesionDe } from "./sesiones.js";

export type PersonaRef = { id: number; nombre: string };

export type SuplantacionEnCurso = {
  id: number;
  actor: PersonaRef;
  sujeto: PersonaRef;
  motivo: string;
  inicio: Date;
  finPrevisto: Date;
  modo: Modo;
  motivoActuar: string | null;
};

/** Quién hace la petición y a quién ve: la sesión ya resuelta, con la caducidad aplicada. */
export type Identidad = {
  sesionId: string;
  /** La persona que ha iniciado sesión; es quien debe ser administradora para controlar la suplantación. */
  actorId: number;
  /** De quién son los datos que se devuelven: el sujeto mientras dura la suplantación, si no el actor. */
  efectivoId: number;
  suplantacion: SuplantacionEnCurso | null;
};

/** Lo que se anota en `auditoria` al responder una petición hecha durante una suplantación. */
export type AuditoriaPeticion = {
  suplantacionId: number;
  actorId: number;
  actorNombre: string;
  sujetoId: number;
  motivoActuar: string | null;
  detalle: Record<string, unknown>;
};

declare module "fastify" {
  interface FastifyRequest {
    identidad: Identidad | null;
    auditoria: AuditoriaPeticion | null;
  }
}

const METODOS_SEGUROS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Los únicos POST que siguen permitidos en solo lectura y sin confirmación (por patrón de ruta). */
const RUTAS_DE_CONTROL = new Set([
  "/api/suplantacion",
  "/api/suplantacion/actuar",
  "/api/suplantacion/salir",
  "/api/auth/logout",
]);

export const SOLO_LECTURA = "Solo lectura: estás viendo como otra persona";
const FALTA_CONFIRMACION = "Confirma la acción: falta la cabecera X-Confirmar-Actuar.";

/** Ruta sin la cadena de consulta. */
export const rutaDe = (request: FastifyRequest) => request.url.split("?")[0] ?? request.url;

export function consultaSuplantaciones(db: Kysely<Database>) {
  return db
    .selectFrom("suplantaciones as s")
    .innerJoin("usuarios as a", "a.id", "s.actor_id")
    .innerJoin("usuarios as u", "u.id", "s.sujeto_id")
    .select([
      "s.id",
      "s.actor_id",
      "a.nombre as actor_nombre",
      "s.sujeto_id",
      "u.nombre as sujeto_nombre",
      "s.motivo",
      "s.inicio",
      "s.fin_previsto",
      "s.fin_real",
      "s.modo_actuar_desde",
      "s.motivo_actuar",
      "s.finalizada_por",
    ]);
}
export type FilaSuplantacion = Awaited<
  ReturnType<ReturnType<typeof consultaSuplantaciones>["executeTakeFirstOrThrow"]>
>;

export const modoDe = (fila: Pick<FilaSuplantacion, "modo_actuar_desde">): Modo =>
  fila.modo_actuar_desde ? "actuar" : "ver";

export function cargarSuplantacion(db: Kysely<Database>, id: number) {
  return consultaSuplantaciones(db).where("s.id", "=", id).executeTakeFirst();
}

const aEnCurso = (f: FilaSuplantacion): SuplantacionEnCurso => ({
  id: f.id,
  actor: { id: f.actor_id, nombre: f.actor_nombre },
  sujeto: { id: f.sujeto_id, nombre: f.sujeto_nombre },
  motivo: f.motivo,
  inicio: f.inicio,
  finPrevisto: f.fin_previsto,
  modo: modoDe(f),
  motivoActuar: f.motivo_actuar,
});

/** La forma que se envía a la interfaz. */
export const suplantacionPublica = (s: SuplantacionEnCurso): SuplantacionActiva => ({
  actor: s.actor,
  sujeto: s.sujeto,
  motivo: s.motivo,
  finPrevisto: s.finPrevisto.toISOString(),
  modo: s.modo,
});

export const aSuplantacionPublica = (f: FilaSuplantacion) => suplantacionPublica(aEnCurso(f));

async function cerrar(
  trx: Transaction<Database>,
  id: number,
  por: "actor" | "caducada",
  fin: Date,
): Promise<boolean> {
  const { numUpdatedRows } = await trx
    .updateTable("suplantaciones")
    .set({ fin_real: fin, finalizada_por: por })
    .where("id", "=", id)
    .where("fin_real", "is", null)
    .executeTakeFirst();
  if (numUpdatedRows === 0n) return false;
  await trx
    .updateTable("sesiones")
    .set({ sujeto_id: null, suplantacion_id: null })
    .where("suplantacion_id", "=", id)
    .execute();
  return true;
}

/** Termina la suplantación y devuelve la sesión a la persona administradora. `false` si ya estaba terminada. */
export function finalizar(db: Kysely<Database>, id: number, fin: Date): Promise<boolean> {
  return db.transaction().execute((trx) => cerrar(trx, id, "actor", fin));
}

/** Cierra como «caducada» las suplantaciones vencidas, con su evento en la auditoría. */
async function caducar(
  db: Kysely<Database>,
  request: FastifyRequest,
  vencidas: Pick<FilaSuplantacion, "id" | "actor_id" | "sujeto_id" | "fin_previsto">[],
): Promise<void> {
  for (const v of vencidas) {
    await db.transaction().execute(async (trx) => {
      if (!(await cerrar(trx, v.id, "caducada", v.fin_previsto))) return;
      await trx
        .insertInto("auditoria")
        .values({
          momento: v.fin_previsto,
          actor_id: v.actor_id,
          sujeto_id: v.sujeto_id,
          suplantacion_id: v.id,
          metodo: request.method,
          ruta: rutaDe(request),
          ip: request.ip,
          resultado: null,
          detalle: { evento: "caducada" },
        })
        .execute();
    });
  }
}

/** Cierra todas las vencidas, las use o no alguien (p. ej. la sesión ya no existe). */
export async function caducarVencidas(
  { db, ahora }: AuthDeps,
  request: FastifyRequest,
): Promise<void> {
  const vencidas = await db
    .selectFrom("suplantaciones")
    .select(["id", "actor_id", "sujeto_id", "fin_previsto"])
    .where("fin_real", "is", null)
    .where("fin_previsto", "<=", ahora())
    .execute();
  await caducar(db, request, vencidas);
}

/** Resuelve la sesión de la petición; si su suplantación ha vencido, la cierra y devuelve a la persona administradora. */
async function resolverIdentidad(
  { db, ahora }: AuthDeps,
  request: FastifyRequest,
): Promise<Identidad | null> {
  const momento = ahora();
  const sesion = await sesionDe(db, request, momento);
  if (!sesion) return null;
  const propia: Identidad = {
    sesionId: sesion.id,
    actorId: sesion.usuarioId,
    efectivoId: sesion.usuarioId,
    suplantacion: null,
  };
  if (sesion.suplantacionId === null) return propia;

  const fila = await cargarSuplantacion(db, sesion.suplantacionId);
  if (!fila || fila.fin_real) return propia;
  if (fila.fin_previsto <= momento) {
    await caducar(db, request, [fila]);
    return propia;
  }
  return { ...propia, efectivoId: fila.sujeto_id, suplantacion: aEnCurso(fila) };
}

/**
 * Un único punto de control para toda petición:
 * - `onRequest` resuelve la identidad (con la caducidad) y, durante una suplantación, aplica
 *   solo lectura («ver») o la confirmación obligatoria («actuar»);
 * - `onSend` anota la petición en `auditoria` (también las rechazadas) y, si fue una escritura
 *   hecha actuando, avisa a la persona.
 */
export function registrarControlSuplantacion(app: FastifyInstance, deps: AuthDeps): void {
  const { db, ahora } = deps;
  app.decorateRequest("identidad", null);
  app.decorateRequest("auditoria", null);

  app.addHook("onRequest", async (request, reply) => {
    const identidad = await resolverIdentidad(deps, request);
    request.identidad = identidad;
    const s = identidad?.suplantacion;
    if (!s) return;

    request.auditoria = {
      suplantacionId: s.id,
      actorId: s.actor.id,
      actorNombre: s.actor.nombre,
      sujetoId: s.sujeto.id,
      motivoActuar: s.motivoActuar,
      detalle: { modo: s.modo },
    };
    if (METODOS_SEGUROS.has(request.method)) return;
    if (request.method === "POST" && RUTAS_DE_CONTROL.has(request.routeOptions.url ?? "")) return;

    if (s.modo === "ver") return reply.code(403).send({ error: SOLO_LECTURA });
    if (request.headers["x-confirmar-actuar"] !== "1") {
      return reply.code(428).send({ error: FALTA_CONFIRMACION });
    }
    request.auditoria.detalle.escritura = true;
  });

  app.addHook("onSend", async (request, reply, payload) => {
    const a = request.auditoria;
    if (!a) return payload;
    const momento = ahora();
    const ruta = rutaDe(request);
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto("auditoria")
        .values({
          momento,
          actor_id: a.actorId,
          sujeto_id: a.sujetoId,
          suplantacion_id: a.suplantacionId,
          metodo: request.method,
          ruta,
          ip: request.ip,
          resultado: reply.statusCode,
          detalle: a.detalle,
        })
        .execute();
      if (a.detalle.escritura && reply.statusCode < 400) {
        await trx
          .insertInto("avisos_usuario")
          .values({
            usuario_id: a.sujetoId,
            momento,
            texto: `${a.actorNombre} realizó ${request.method} ${ruta} actuando como tú. Motivo: ${a.motivoActuar}`,
          })
          .execute();
      }
    });
    return payload;
  });
}

/** Exige sesión y que quien la inició sea administrador, también mientras está viendo como otra persona. */
export async function requerirAdmin(
  { db }: AuthDeps,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<Identidad | null> {
  const identidad = request.identidad;
  if (!identidad) {
    await reply.code(401).send({ error: "Sesión no iniciada." });
    return null;
  }
  const actor = await db
    .selectFrom("usuarios")
    .select("es_admin")
    .where("id", "=", identidad.actorId)
    .executeTakeFirst();
  if (!actor?.es_admin) {
    await reply.code(403).send({ error: "Solo las personas administradoras pueden hacer esto." });
    return null;
  }
  return identidad;
}
