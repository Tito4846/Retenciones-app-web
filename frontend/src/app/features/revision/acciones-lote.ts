import { Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { DetalleLote } from '../../core/models/lote.models';
import { LotesStore, ResolucionAutomatica } from '../../core/services/lotes.store';
import { Permisos } from './revision.util';

type Confirmacion = 'confirmar' | 'anular' | 'eliminar';

/**
 * Pie fijo: sin circuito de aprobación. Mientras el lote está abierto se puede
 * dejar que la app resuelva sola lo seguro y cerrarlo con «Confirmar lote».
 */
@Component({
  selector: 'app-acciones-lote',
  host: { class: 'block border-t border-line bg-white p-3' },
  template: `
    @let lote = detalle().lote;
    @let p = permisos();
    @if (confirmar(); as tipo) {
      <div class="mb-3 rounded-lg border px-4 py-3" [class]="tipo === 'confirmar' ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'">
        @if (tipo === 'confirmar') {
          <p class="text-sm text-emerald-900">
            Vas a confirmar la versión {{ lote.version_vigente }} de <strong>{{ lote.empresa }}</strong>.
            Queda cerrado: no se va a poder editar ni borrar nada, y su Excel queda como el definitivo.
          </p>
          @if (aMirar().length) {
            <p class="mt-1 text-sm font-semibold text-amber-800">Se confirma con esto sin resolver: {{ aMirar().join(' · ') }}. Queda registrado.</p>
          }
        } @else if (tipo === 'eliminar') {
          <p class="text-sm text-red-900">
            Vas a borrar <strong>{{ lote.empresa }}</strong> del todo: versiones, partidas, comprobantes y exportaciones. No se puede deshacer.
            En la auditoría queda solo que lo eliminaste.
          </p>
        } @else {
          <label class="block text-sm">
            <span class="font-semibold">Por qué se anula</span>
            <textarea rows="3" [value]="motivo()" (input)="motivo.set($any($event.target).value)"
              class="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 outline-none focus:border-brand-400"
              placeholder="Ej.: Se rehízo la conciliación con el Mayor corregido"></textarea>
          </label>
          <p class="text-xs text-muted">Al menos {{ minimo() }} caracteres.</p>
        }
        <div class="mt-2 flex justify-end gap-2">
          <button type="button" (click)="confirmar.set(null)" class="rounded-lg px-3 py-2 text-sm font-semibold text-muted hover:bg-white">Cancelar</button>
          <button type="button" (click)="confirmarAccion()" [disabled]="store.ocupado() || (tipo === 'anular' && motivo().trim().length < minimo())"
            class="rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            [class]="tipo === 'confirmar' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-red-600 hover:bg-red-700'">
            {{ tipo === 'confirmar' ? 'Sí, confirmar' : tipo === 'eliminar' ? 'Sí, eliminar' : 'Anular lote' }}
          </button>
        </div>
      </div>
    }

    <div class="flex flex-wrap items-center justify-end gap-2">
      <p class="mr-auto min-w-[12rem] flex-1 text-sm" [class]="trabas().length || aMirar().length ? 'text-amber-800' : 'text-slate-600'">{{ leyenda() }}</p>
      @if (p.eliminar) {
        <button type="button" (click)="confirmar.set('eliminar')" class="px-2 text-sm font-semibold text-red-700 hover:underline">Eliminar lote</button>
      }
      @if (p.anular) {
        <button type="button" (click)="confirmar.set('anular')"
          class="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-100 hover:text-red-700">Anular</button>
      }
      @if (p.confirmar) {
        @let bloqueado = trabas().length > 0;
        <!-- Un botón disabled no muestra tooltip: lo dispara el envoltorio -->
        <span class="group relative inline-flex" [attr.tabindex]="bloqueado ? 0 : null" [attr.aria-describedby]="bloqueado ? 'por-que-no-confirmar' : null">
          <button type="button" (click)="confirmar.set('confirmar')" [disabled]="store.ocupado() || bloqueado"
            class="flex items-center gap-2 rounded-lg bg-brand-800 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50">
            Confirmar lote
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="h-4 w-4" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
          </button>
          @if (bloqueado) {
            <span id="por-que-no-confirmar" role="tooltip"
              class="pointer-events-none invisible absolute right-0 bottom-full z-40 mb-2 w-72 rounded-lg bg-ink px-3 py-2 text-left text-xs text-white opacity-0 shadow-lg transition group-hover:visible group-hover:opacity-100 group-focus:visible group-focus:opacity-100">
              <span class="block font-semibold">Todavía no se puede confirmar:</span>
              @for (m of trabas(); track m) { <span class="mt-1 block">• {{ m }}</span> }
              <span class="absolute top-full right-6 border-4 border-transparent border-t-ink" aria-hidden="true"></span>
            </span>
          }
        </span>
      }
    </div>
  `,
})
export class AccionesLote {
  protected readonly store = inject(LotesStore);

  readonly detalle = input.required<DetalleLote>();
  readonly permisos = input.required<Permisos>();
  /** Lo que frena la confirmación (lo traba el servidor). */
  readonly trabas = input<string[]>([]);
  /** Lo que quedó sin resolver: se informa, no frena. */
  readonly pendiente = input<string[]>([]);
  readonly eliminado = output<void>();

  private readonly loteId = computed(() => this.detalle().lote.id);
  protected readonly confirmar = linkedSignal<string, Confirmacion | null>({ source: this.loteId, computation: () => null });
  protected readonly motivo = linkedSignal({ source: this.loteId, computation: () => '' });
  protected readonly minimo = computed(() => this.store.catalogo()?.motivo_minimo ?? 15);

  /** Se muestra a quien puede confirmar: a los demás no les cambia nada. */
  protected readonly aMirar = computed(() => (this.permisos().confirmar ? this.pendiente() : []));

  /** A la izquierda de los botones: qué falta, o en qué quedó el lote. */
  protected readonly leyenda = computed(() => {
    const lote = this.detalle().lote;
    if (this.trabas().length) return `Para confirmar: ${this.trabas().join(' · ')}`;
    if (this.permisos().confirmar) {
      const mirar = this.aMirar().join(' · ');
      return mirar ? `Queda: ${mirar}.` : 'Todo resuelto: listo para confirmar.';
    }
    if (lote.estado === 'aprobado') return `Confirmado${lote.checker_nombre ? ' por ' + lote.checker_nombre : ''}.`;
    if (lote.estado === 'anulado') return 'Anulado.';
    return 'Por confirmar.';
  });

  protected confirmarAccion(): void {
    const tipo = this.confirmar();
    const { id, version_vigente } = this.detalle().lote;
    const fin = (ok: boolean) => ok && (this.confirmar.set(null), this.motivo.set(''));
    if (tipo === 'confirmar') this.store.confirmar(id, version_vigente).subscribe(fin);
    if (tipo === 'anular') this.store.anular(id, this.motivo()).subscribe(fin);
    if (tipo === 'eliminar') this.store.eliminar(id).subscribe((ok) => ok && this.eliminado.emit());
  }
}
