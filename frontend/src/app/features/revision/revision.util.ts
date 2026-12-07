import { formatearCuit } from '../../core/cuit.pipe';
import { EstadoLote } from '../../core/models/lote.models';

/** Si el lote trae una razón social de verdad (el servidor guarda «Sin nombre» cuando no hay). */
export function tieneNombre(empresa: string | null | undefined): boolean {
  const e = (empresa ?? '').trim();
  return !!e && e.toLowerCase() !== 'sin nombre';
}

/** La razón social, o la CUIT con guiones cuando no hay nombre. */
export function nombreEmpresa(empresa: string | null | undefined, cuit: string | null | undefined): string {
  return tieneNombre(empresa) ? (empresa ?? '').trim() : formatearCuit(cuit) || 'Sin CUIT';
}

/** Sin circuito de aprobación: un lote está por confirmar, confirmado o anulado (los estados viejos cuentan como abiertos). */
const POR_CONFIRMAR = { titulo: 'Por confirmar', clase: 'bg-amber-50 text-amber-800 ring-amber-200', punto: 'bg-amber-500' };
export const ESTADOS: Record<EstadoLote, { titulo: string; clase: string; punto: string }> = {
  borrador: POR_CONFIRMAR,
  pendiente: POR_CONFIRMAR,
  en_revision: POR_CONFIRMAR,
  rechazado: POR_CONFIRMAR,
  aprobado: { titulo: 'Confirmado', clase: 'bg-emerald-50 text-emerald-700 ring-emerald-200', punto: 'bg-emerald-500' },
  anulado: { titulo: 'Anulado', clase: 'bg-zinc-100 text-zinc-500 ring-zinc-200 line-through', punto: 'bg-zinc-400' },
};

export const CONCILIADO = 'Conciliado Automático';

export const ORIGEN_VERSION: Record<string, string> = {
  generado: 'Generada del cruce',
  subido: 'Excel subido',
  edicion: 'Corrección en pantalla',
  migrado: 'Bandeja anterior',
};

/** Si el lote todavía se trabaja (no está confirmado ni anulado). */
export function abierto(estado: EstadoLote): boolean {
  return estado !== 'aprobado' && estado !== 'anulado';
}

/** Qué puede hacer quien mira el lote: mientras está abierto, quien prepara lotes lo corrige, confirma o anula. */
export interface Permisos {
  editar: boolean;
  confirmar: boolean;
  /** Borrar el lote: abierto, quien prepara (sin motivo); cerrado, un supervisor si el servidor lo permite. */
  eliminar: boolean;
}

const PESOS = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2 });

export function pesos(valor: string | number | null | undefined): string {
  return valor === null || valor === undefined || valor === '' ? '—' : PESOS.format(Number(valor));
}

/** Cuánto pasó desde una fecha, para leer de un vistazo: «hace 5 min», «ayer», «hace 3 días». */
export function hace(iso: string | null | undefined, ahora = Date.now()): string {
  if (!iso) return '';
  const minutos = Math.max(0, Math.floor((ahora - new Date(iso).getTime()) / 60_000));
  if (minutos < 1) return 'recién';
  if (minutos < 60) return `hace ${minutos} min`;
  if (minutos < 24 * 60) return `hace ${Math.floor(minutos / 60)} h`;
  const dias = Math.floor(minutos / (24 * 60));
  return dias === 1 ? 'ayer' : `hace ${dias} días`;
}

/** Quién hizo la versión, en una frase: lo primero que mira el supervisor. */
export function quienArmo(autor: string, origen: string, correccion: number | boolean): string {
  if (correccion) return `${autor} corrigió el Excel`;
  if (origen === 'subido') return `${autor} subió el Excel`;
  if (origen === 'edicion') return `${autor} corrigió en pantalla`;
  if (origen === 'migrado') return `${autor} lo trajo de la bandeja anterior`;
  return `${autor} lo generó de la conciliación`;
}

/** «Ana Prueba» → «AP». */
export function iniciales(nombre: string | null | undefined): string {
  return (nombre ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('') || '?';
}

/** El peso de un archivo para mostrar: «820 KB», «1,4 MB». */
export function peso(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toLocaleString('es-AR', { maximumFractionDigits: 1 })} MB`;
}

export function periodo(p: string): string {
  const [anio, mes] = p.split('-');
  return mes && anio?.length === 4 ? `${mes}/${anio}` : p || 'Sin período';
}

/** Las cuentas van en centavos enteros: sumando decimales se pierden centavos. */
export function centavos(valor: string | null | undefined): number {
  return Math.round(Number(valor || 0) * 100);
}
