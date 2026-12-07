import { Catalogo, Partida } from '../../core/models/lote.models';
import { contarSinCompletar, contarSugerenciasAltas, esRedondeo, estadoFila, leerImporte, progreso, sugerenciaAplicable } from './revision.reglas';
import { CONCILIADO } from './revision.util';

const CATALOGO = { codigos_con_respaldo: ['D01', 'P04'], justificaciones_con_respaldo: ['ajuste', 'error_carga'] } as Catalogo;

function partida(cambios: Partial<Partida> = {}): Partida {
  return {
    clave: 'k1', estado: 'Diferencia de Monto', codigo: 'D01', faltas: [], excluida: 0, adjuntos: 0,
    justificacion: '', comentario: '', importe_fisco: '100.00', importe_erp: '90.00', importe_ajustado: null,
    ...cambios,
  } as Partida;
}

describe('estadoFila', () => {
  it('rojo «Falta acción» cuando falta de un lado y no está completa', () => {
    expect(estadoFila(partida({ codigo: 'N01', faltas: ['Falta elegir'] }), CATALOGO)).toBe('falta_accion');
  });

  it('amarillo cuando es una diferencia sin completar', () => {
    expect(estadoFila(partida({ faltas: ['Falta escribir'] }), CATALOGO)).toBe('en_revision');
  });

  it('rojo «Falta comprobante» si está justificada pero pide respaldo y no tiene', () => {
    expect(estadoFila(partida({ justificacion: 'ajuste', comentario: 'NC 12' }), CATALOGO)).toBe('falta_comprobante');
  });

  it('verde con el comprobante en la fila o un respaldo general del lote', () => {
    const justificada = partida({ justificacion: 'ajuste', comentario: 'NC 12' });
    expect(estadoFila({ ...justificada, adjuntos: 1 }, CATALOGO)).toBe('resuelta');
    expect(estadoFila(justificada, CATALOGO, true)).toBe('resuelta');
  });

  it('descartada y conciliada no cuentan como pendientes', () => {
    const lista = [partida({ excluida: 1, faltas: [] }), partida({ estado: CONCILIADO }), partida({ faltas: ['x'] })];
    expect(contarSinCompletar(lista, [], CATALOGO)).toBe(1);
  });
});

describe('esRedondeo', () => {
  const conRedondeo = { ...CATALOGO, redondeo_maximo: '1.00' } as Catalogo;

  it('una diferencia de importe de hasta $ 1 es redondeo y no pide comprobante', () => {
    const redondeo = partida({ importe_erp: '99.40', justificacion: 'aceptada', comentario: 'Redondeo' });
    expect(esRedondeo(redondeo, conRedondeo)).toBe(true);
    expect(estadoFila(redondeo, conRedondeo)).toBe('resuelta');
  });

  it('más de $ 1, otro código o sin dato del servidor: no', () => {
    expect(esRedondeo(partida({ importe_erp: '98.99' }), conRedondeo)).toBe(false);
    expect(esRedondeo(partida({ codigo: 'P04', importe_erp: '99.40' }), conRedondeo)).toBe(false);
    expect(esRedondeo(partida({ importe_erp: '99.40' }), CATALOGO)).toBe(false);
  });
});

describe('progreso', () => {
  it('calcula (total − sin completar) / total', () => {
    expect(progreso(4, 1)).toBe(75);
    expect(progreso(0, 0)).toBe(100);
    expect(progreso(3, 3)).toBe(0);
  });
});

describe('leerImporte', () => {
  it('entiende el formato argentino y el de punto decimal', () => {
    expect(leerImporte('$ 1.234,56')).toBe('1234.56');
    expect(leerImporte('1234.5')).toBe('1234.50');
    expect(leerImporte('1.234')).toBe('1234.00');
    expect(leerImporte('1,234.56')).toBe('1234.56');
    expect(leerImporte('abc')).toBeNull();
    expect(leerImporte('')).toBeNull();
  });
});

describe('sugerencias del clasificador', () => {
  it('se aplican con un clic solo si nadie tocó la fila y no es «revisar a mano»', () => {
    expect(sugerenciaAplicable(partida({ accion_sugerida: 'DIFERIR_PERIODO', confianza: 'ALTA' }))).toBe(true);
    expect(sugerenciaAplicable(partida({ accion_sugerida: 'REVISAR_MANUAL', confianza: 'MEDIA' }))).toBe(false);
    expect(sugerenciaAplicable(partida({ accion_sugerida: 'DIFERIR_PERIODO', comentario: 'lo vi yo' }))).toBe(false);
    expect(sugerenciaAplicable(partida({ accion_sugerida: 'ANULAR_INTERNO', excluida: 1 }))).toBe(false);
    expect(sugerenciaAplicable(partida({ accion_sugerida: null }))).toBe(false);
  });

  it('cuenta solo las de confianza alta pendientes', () => {
    const filas = [
      partida({ accion_sugerida: 'ANULAR_INTERNO', confianza: 'ALTA' }),
      partida({ accion_sugerida: 'GENERAR_ASIENTO', confianza: 'MEDIA' }),
      partida({ accion_sugerida: 'AUTO_CONCILIAR', confianza: 'ALTA', justificacion: 'aceptada' }),
    ];
    expect(contarSugerenciasAltas(filas)).toBe(1);
  });
});
