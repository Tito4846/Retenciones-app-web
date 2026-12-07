import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { Adjunto, Partida } from '../../core/models/lote.models';
import { LotesStore, ResolucionAutomatica } from '../../core/services/lotes.store';
import { FilaPartida } from './fila-partida';
import { contarSugerenciasAltas, EstadoFila, estadoFila, hayRespaldoGeneral, sinCompletar } from './revision.reglas';

type Filtro = 'todas' | 'pendientes';

/** Primero lo rojo, después lo amarillo, lo resuelto y al final lo descartado. */
const ORDEN: EstadoFila[] = ['falta_accion', 'falta_comprobante', 'en_revision', 'resuelta', 'descartada'];

/** Las excepciones del lote: se ajustan, descartan y respaldan en la misma fila. */
@Component({
  selector: 'app-excepciones-lote',
  imports: [FilaPartida],
  host: { class: 'block' },
  template: `
    <ng-content />
    @if (resultado(); as r) {
      <div role="status" class="mb-2 flex items-start gap-2 rounded-lg border px-4 py-2.5 text-sm"
        [class]="r.quedan ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900'">
        <p class="min-w-0 flex-1">
          @if (r.resueltas) {
            <span class="font-semibold">Se aplicaron {{ r.resueltas === 1 ? '1 sugerencia' : r.resueltas + ' sugerencias' }} de alta confianza.</span>
          } @else {
            <span class="font-semibold">No había sugerencias de alta confianza para aplicar.</span>
          }
          @if (r.quedan) {
            {{ r.quedan === 1 ? 'Queda 1 excepción' : 'Quedan ' + r.quedan + ' excepciones' }} para mirar: cada fila dice qué se sugiere y con qué confianza.
          } @else {
            No queda ninguna excepción.
          }
        </p>
        <button type="button" (click)="resultado.set(null)" class="shrink-0 opacity-60 hover:opacity-100" aria-label="Cerrar aviso">✕</button>
      </div>
    }
    @if (altas() || (pendientes() && pendientes() < partidas().length)) {
    <div class="mb-2 flex flex-wrap items-center gap-2">
      @if (editar() && altas()) {
        <button type="button" (click)="resolverAltas()" [disabled]="store.ocupado()"
          title="Aplica de una vez las sugerencias de confianza alta: pares sin diferencia, diferencias menores, duplicados, diferencias temporales y faltantes con certificado. Lo dudoso queda para vos."
          class="flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-sm font-semibold text-emerald-900 transition-colors hover:border-emerald-400 hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-4 w-4" aria-hidden="true">
            <path d="m12 3-1.9 5.8L4 10l5.1 3.2L7.6 19 12 15.6 16.4 19l-1.5-5.8L20 10l-6.1-1.2Z" />
          </svg>
          Resolver sugerencias de alta confianza
          <span class="rounded-full bg-emerald-700 px-1.5 text-[11px] leading-4 text-white tabular-nums">{{ altas() }}</span>
        </button>
      }
      @if (pendientes() && pendientes() < partidas().length) {
      <div class="ml-auto flex gap-1 text-xs font-semibold" role="group" aria-label="Filtrar excepciones">
        <button type="button" (click)="filtro.set('todas')" [attr.aria-pressed]="filtro() === 'todas'" class="rounded-full border px-2.5 py-0.5"
          [class]="filtro() === 'todas' ? 'border-brand-700 bg-brand-700 text-white' : 'border-line bg-white hover:border-brand-300'">Todas ({{ partidas().length }})</button>
        <button type="button" (click)="filtro.set('pendientes')" [attr.aria-pressed]="filtro() === 'pendientes'" class="rounded-full border px-2.5 py-0.5"
          [class]="filtro() === 'pendientes' ? 'border-brand-700 bg-brand-700 text-white' : 'border-line bg-white hover:border-brand-300'">Sin completar ({{ pendientes() }})</button>
      </div>
      }
    </div>
    }
    <!-- Ancho automático con mínimos por columna: los títulos no se pisan y los números no se cortan -->
    <table class="w-full border-separate border-spacing-0 rounded-xl border border-line bg-white text-left text-[13px]" aria-label="Excepciones del lote">
      <thead class="sticky top-13 z-10 text-slate-600 [&_th]:bg-slate-50">
        <tr class="[&_th]:px-3.5 [&_th]:py-3 [&_th]:font-semibold [&_th]:whitespace-nowrap [&_th:first-child]:rounded-tl-xl [&_th:last-child]:rounded-tr-xl">
          <th scope="col" class="min-w-40">Agente / Proveedor</th>
          <th scope="col" class="min-w-32">Comprobante</th>
          <th scope="col" class="min-w-28 text-right" title="Importe registrado en el Libro Mayor">Monto Sistema</th>
          <th scope="col" class="min-w-28 text-right" title="Importe informado por ARCA">Monto ARCA</th>
          <th scope="col" class="min-w-28 text-right">Diferencia</th>
          <th scope="col" class="min-w-36" title="Lo que detectó el clasificador; el color es la confianza">Motivo</th>
          <!-- Si la pantalla es angosta la tabla se desplaza, pero las acciones quedan siempre a la vista -->
          <th scope="col" class="sticky right-0 w-px text-right shadow-[-10px_0_10px_-10px_rgba(15,23,42,0.18)]"><span class="sr-only">Acciones</span></th>
        </tr>
      </thead>
      @for (f of filas(); track f.partida.clave) {
        <tbody [appFilaPartida]="f.partida" [estado]="f.estado" [adjuntos]="f.adjuntos" [loteId]="loteId()" [version]="version()" [editar]="editar()"></tbody>
      }
    </table>
  `,
})
export class ExcepcionesLote {
  private readonly store = inject(LotesStore);

  readonly partidas = input.required<Partida[]>();
  readonly adjuntos = input<Adjunto[]>([]);
  readonly loteId = input.required<string>();
  readonly version = input.required<number>();
  readonly editar = input(false);

  protected readonly filtro = signal<Filtro>('todas');
  /** Lo que hizo el último «Resolver sugerencias de alta confianza» de este lote. */
  protected readonly resultado = linkedSignal<string, ResolucionAutomatica | null>({ source: this.loteId, computation: () => null });
  /** Sugerencias de confianza alta que todavía nadie aplicó. */
  protected readonly altas = computed(() => contarSugerenciasAltas(this.partidas()));

  private readonly conEstado = computed(() => {
    const catalogo = this.store.catalogo();
    const general = hayRespaldoGeneral(this.adjuntos());
    const porPartida = new Map<string, Adjunto[]>();
    for (const a of this.adjuntos()) {
      if (a.clave_partida) porPartida.set(a.clave_partida, [...(porPartida.get(a.clave_partida) ?? []), a]);
    }
    return this.partidas().map((p) => ({ partida: p, estado: estadoFila(p, catalogo, general), adjuntos: porPartida.get(p.clave) ?? [] }));
  });

  protected readonly pendientes = computed(() => this.conEstado().filter((f) => sinCompletar(f.estado)).length);

  protected readonly filas = computed(() => {
    const soloPendientes = this.filtro() === 'pendientes' && this.pendientes() > 0;
    return this.conEstado()
      .filter((f) => !soloPendientes || sinCompletar(f.estado))
      .sort((a, b) => ORDEN.indexOf(a.estado) - ORDEN.indexOf(b.estado) || a.partida.orden - b.partida.orden);
  });

  protected resolverAltas(): void {
    this.store.resolverAutomatico(this.loteId(), this.version()).subscribe((r) => r && this.resultado.set(r));
  }
}
