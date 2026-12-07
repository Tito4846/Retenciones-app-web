import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { LotesStore } from '../../core/services/lotes.store';
import { SesionService } from '../../core/services/sesion.service';
import { AccionesLote } from './acciones-lote';
import { BandejaLotes } from './bandeja-lotes';
import { ExcelLote } from './excel-lote';
import { GestorLote } from './gestor-lote';
import { HistorialLote } from './historial-lote';
import { MarcadorCruce } from './marcador-cruce';
import { SeguimientoLote } from './seguimiento-lote';
import { contarSinCompletar } from './revision.reglas';
import { abierto, centavos, ESTADOS, nombreEmpresa, periodo, Permisos, pesos, tieneNombre } from './revision.util';
import { VersionesLote } from './versiones-lote';

/**
 * Lotes: bandeja a la izquierda, lote a la derecha. Cada excepción se ajusta,
 * descarta o respalda en su fila (o la app resuelve sola las seguras) y el lote
 * se cierra con «Confirmar». Las reglas (colores, avance) están en revision.reglas.
 */
@Component({
  selector: 'app-revision',
  imports: [AccionesLote, BandejaLotes, DatePipe, ExcelLote, GestorLote, HistorialLote, MarcadorCruce, RouterLink, SeguimientoLote, VersionesLote],
  templateUrl: './revision.html',
})
export class RevisionPantalla {
  protected readonly store = inject(LotesStore);
  protected readonly sesion = inject(SesionService);
  private readonly router = inject(Router);
  protected readonly estados = ESTADOS;
  protected readonly periodo = periodo;

  protected readonly d = this.store.detalle;
  /** El título: la razón social, o la CUIT si no hay. */
  protected readonly nombre = computed(() => nombreEmpresa(this.d()?.lote.empresa, this.d()?.lote.cuit_empresa));
  /** La CUIT al costado solo si el título no es ya la CUIT. */
  protected readonly cuitAparte = computed(() => tieneNombre(this.d()?.lote.empresa) && !!this.d()?.lote.cuit_empresa);
  private readonly ruta = inject(ActivatedRoute);
  /** Al llegar recién generado (o desde un aviso), ya viene elegido. */
  protected readonly seleccionId = signal<string | null>(this.ruta.snapshot.queryParamMap.get('lote'));

  constructor() {
    // Un aviso del menú con la pantalla ya abierta cambia solo el ?lote=: hay que seguirlo.
    this.ruta.queryParamMap.pipe(takeUntilDestroyed()).subscribe((q) => {
      const lote = q.get('lote');
      if (lote) this.seleccionId.set(lote);
    });
  }
  protected readonly permisos = computed<Permisos>(() => {
    const lote = this.d()?.lote;
    const trabaja = !!lote && abierto(lote.estado) && this.sesion.puedePreparar();
    return {
      editar: trabaja,
      confirmar: trabaja,
      anular: trabaja,
      eliminar: !!lote && !abierto(lote.estado) && this.sesion.esSupervisor() && !!this.store.catalogo()?.eliminar_cerrados,
    };
  });

  protected readonly totales = computed(() => {
    const t = this.d()?.totales;
    return { sistema: centavos(t?.sistema), declarado: centavos(t?.declarado), neta: centavos(t?.neta) };
  });

  /** Las excepciones en rojo o amarillo: la misma cuenta que pinta la tabla. */
  private readonly pendientes = computed(() => {
    const d = this.d();
    return d ? contarSinCompletar(d.partidas, d.adjuntos, this.store.catalogo()) : 0;
  });

  protected readonly ultimoRechazo = computed(() => [...(this.d()?.decisiones ?? [])].reverse().find((x) => x.tipo === 'rechazo') ?? null);

  /** Lo único que frena «Confirmar»: lo que traba el servidor (versión inválida, no cuadra con las fuentes). */
  protected readonly trabasConfirmar = computed(() => (this.d()?.compuertas.aprobar ?? []).map((e) => e.mensaje));
  /** Cuántas excepciones siguen sin completar: si hay, se ofrece «Resolver automáticamente». */
  protected readonly sinCompletar = computed(() => this.pendientes());

  /** Sin el lote borrado en la dirección: al recargar intentaría abrirlo. */
  protected alEliminar(): void {
    this.seleccionId.set(null);
    this.router.navigate([], { queryParams: {} });
  }

  /** Lo que quedó sin resolver, en una línea: no frena, lo evalúa quien aprueba. Los comprobantes elegidos ya cuentan. */
  protected readonly pendiente = computed(() => {
    const lista: string[] = [];
    if (this.totales().neta) lista.push(`diferencia neta de ${pesos(this.totales().neta / 100)}`);
    const n = this.pendientes();
    if (n) lista.push(`${n} ${n === 1 ? 'excepción' : 'excepciones'} sin completar`);
    if (this.d()?.pendientes.some((e) => e.codigo === 'SIN_RESPALDO')) lista.push('sin comprobantes');
    return lista;
  });
}
