import { AccionSugerida, Adjunto, Catalogo, Confianza, Partida } from '../../core/models/lote.models';
import { centavos, CONCILIADO } from './revision.util';

/**
 * Reglas del lote sin nada de pantalla: qué color lleva cada partida, qué traba la
 * aprobación y cuánto avanzó. Las usan la tabla, la barra de botones y la bandeja,
 * así las tres dicen siempre lo mismo.
 */

/** Rojo: falta acción o comprobante · Amarillo: diferencia en revisión · Verde: resuelta. */
export type EstadoFila = 'falta_accion' | 'falta_comprobante' | 'en_revision' | 'resuelta' | 'descartada';

/** Faltante de un lado (ARCA o el Mayor): no es una diferencia menor, hay que hacer algo. */
const FALTANTES = new Set(['N01', 'N02']);

export const ESTADO_FILA: Record<EstadoFila, { texto: string; clase: string; punto: string; texto_clase: string }> = {
  falta_accion: { texto: 'Falta acción', clase: 'bg-red-50 text-red-700 ring-red-200', punto: 'bg-red-500', texto_clase: 'text-red-700' },
  falta_comprobante: { texto: 'Falta comprobante', clase: 'bg-red-50 text-red-700 ring-red-200', punto: 'bg-red-500', texto_clase: 'text-red-700' },
  en_revision: { texto: 'Diferencia en revisión', clase: 'bg-amber-50 text-amber-800 ring-amber-200', punto: 'bg-amber-500', texto_clase: 'text-amber-700' },
  resuelta: { texto: 'Conciliado', clase: 'bg-emerald-50 text-emerald-700 ring-emerald-200', punto: 'bg-emerald-500', texto_clase: 'text-emerald-700' },
  descartada: { texto: 'Descartada', clase: 'bg-zinc-100 text-zinc-600 ring-zinc-200', punto: 'bg-zinc-400', texto_clase: 'text-zinc-500' },
};

/** Si la partida necesita un archivo que la respalde (ajustes, errores de carga, diferencias de importe). */
export function pideRespaldo(p: Partida, catalogo: Catalogo | null): boolean {
  if (p.estado === CONCILIADO || p.excluida) return false;
  // Lo que resolvió la app trae su razón: el comprobante se pide para los arreglos manuales.
  if (resueltaPorLaApp(p) || esRedondeo(p, catalogo)) return false;
  return !!catalogo && (catalogo.codigos_con_respaldo.includes(p.codigo) || catalogo.justificaciones_con_respaldo.includes(p.justificacion));
}

/**
 * El estado de una fila. `respaldoGeneral`: el lote ya tiene comprobantes sin
 * partida (los de antes de poder soltarlos en cada fila): cuentan para todas.
 */
export function estadoFila(p: Partida, catalogo: Catalogo | null, respaldoGeneral = false): EstadoFila {
  if (p.excluida) return 'descartada';
  if (p.estado === CONCILIADO) return 'resuelta';
  if (p.faltas.length) return FALTANTES.has(p.codigo) ? 'falta_accion' : 'en_revision';
  if (pideRespaldo(p, catalogo) && !p.adjuntos && !respaldoGeneral) return 'falta_comprobante';
  return 'resuelta';
}

/** Lo que todavía no está resuelto: todo lo rojo y lo amarillo. */
export function sinCompletar(estado: EstadoFila): boolean {
  return estado !== 'resuelta' && estado !== 'descartada';
}

export function hayRespaldoGeneral(adjuntos: Adjunto[]): boolean {
  return adjuntos.some((a) => !a.clave_partida);
}

/** Cuántas excepciones del lote siguen sin completar, con la misma regla que pinta las filas. */
export function contarSinCompletar(partidas: Partida[], adjuntos: Adjunto[], catalogo: Catalogo | null): number {
  const general = hayRespaldoGeneral(adjuntos);
  return partidas.filter((p) => sinCompletar(estadoFila(p, catalogo, general))).length;
}

/** Diferencia de importe de hasta el redondeo del servidor ($ 1): no pide comprobante. */
export function esRedondeo(p: Partida, catalogo: Catalogo | null): boolean {
  const maximo = centavos(catalogo?.redondeo_maximo);
  if (p.codigo !== 'D01' || !maximo || p.importe_fisco === null || p.importe_erp === null) return false;
  const diferencia = Math.abs(centavos(p.importe_fisco) - centavos(p.importe_erp));
  return diferencia > 0 && diferencia <= maximo;
}

/** Porcentaje resuelto de las excepciones, 0 a 100. Sin excepciones = 100. */
export function progreso(totalExcepciones: number, pendientes: number): number {
  if (totalExcepciones <= 0) return 100;
  const hechas = Math.min(totalExcepciones, Math.max(0, totalExcepciones - pendientes));
  return Math.round((hechas / totalExcepciones) * 100);
}

/** «1.234,56», «1234.56» o «$ 1.234» → «1234.56». null si no es un importe. */
export function leerImporte(texto: string): string | null {
  let limpio = texto.replace(/[$\s]/g, '');
  if (!limpio) return null;
  const coma = limpio.lastIndexOf(',');
  const punto = limpio.lastIndexOf('.');
  // El último separador es el decimal; el otro, de miles.
  if (coma > punto) limpio = limpio.replace(/\./g, '').replace(',', '.');
  else if (punto > coma && coma >= 0) limpio = limpio.replace(/,/g, '');
  else if (punto >= 0) {
    // Solo puntos: «1.234» o «1.234.567» son miles (así se escribe en Argentina); «1234.5», decimal.
    const partes = limpio.split('.');
    if (partes.length > 2 || partes[1].length === 3) limpio = partes.join('');
  }
  if (!/^\d+(\.\d{1,2})?$/.test(limpio)) return null;
  return Number(limpio).toFixed(2);
}

/** La diferencia de la fila en centavos, con el ajuste si lo tiene. */
export function diferenciaFila(p: Partida): number {
  return centavos(p.importe_fisco) - centavos(p.importe_ajustado ?? p.importe_erp);
}

/** El botón de la fila según la acción que sugiere el clasificador. */
export const ACCION_SUGERIDA: Record<AccionSugerida, { boton: string; ayuda: string }> = {
  AUTO_CONCILIAR: { boton: 'Aceptar', ayuda: 'Acepta el par y, si hay una diferencia menor, toma el importe de ARCA.' },
  DIFERIR_PERIODO: { boton: 'Diferir', ayuda: 'La justifica como diferencia temporal: se registra en otro período.' },
  ANULAR_INTERNO: { boton: 'Anular', ayuda: 'Saca del cruce el asiento duplicado (se puede volver a incluir). Anulalo también en Xubio.' },
  RECLASIFICAR_IMPUESTO: { boton: 'Reclasificar', ayuda: 'La justifica como error de carga del impuesto: falta adjuntar el respaldo.' },
  GENERAR_ASIENTO: { boton: 'Cargar en Mayor', ayuda: 'Ajusta el Mayor con el importe de ARCA: cargá el asiento en Xubio y adjuntá el certificado.' },
  RECLAMAR_AGENTE: { boton: 'Reclamar', ayuda: 'La deja aceptada con la nota de reclamarle al agente que la declare en ARCA.' },
  REVISAR_MANUAL: { boton: 'Tomar ARCA', ayuda: 'Los datos no alcanzan para estar seguros: se toma lo que informa ARCA (razón e importe ajustado). Revisalo y cambialo si hace falta.' },
};

/** Color del motivo según la confianza del diagnóstico. */
export const CONFIANZA: Record<Confianza, { texto: string; clase: string; punto: string }> = {
  ALTA: { texto: 'Confianza alta', clase: 'bg-emerald-50 text-emerald-800 ring-emerald-200', punto: 'bg-emerald-500' },
  MEDIA: { texto: 'Confianza media', clase: 'bg-amber-50 text-amber-800 ring-amber-200', punto: 'bg-amber-500' },
  BAJA: { texto: 'Confianza baja', clase: 'bg-red-50 text-red-700 ring-red-200', punto: 'bg-red-500' },
};

/** Nadie la tocó todavía: ni justificada, ni comentada, ni descartada (igual que en el servidor). */
export function sinTocar(p: Partida): boolean {
  return !p.excluida && !p.justificacion && !(p.comentario ?? '').trim();
}

/** La sugerencia se puede ejecutar con un clic (lo de «revisar a mano» abre el formulario). */
export function sugerenciaAplicable(p: Partida): boolean {
  return !!p.accion_sugerida && sinTocar(p);
}

/** Las que resuelve «Resolver sugerencias de alta confianza». */
export function contarSugerenciasAltas(partidas: Partida[]): number {
  return partidas.filter((p) => p.confianza === 'ALTA' && sugerenciaAplicable(p)).length;
}

/** La completó la app (al generar el lote o con su sugerencia); si no, es un arreglo manual. */
export function resueltaPorLaApp(p: Partida): boolean {
  return p.editado_rol === 'app';
}
