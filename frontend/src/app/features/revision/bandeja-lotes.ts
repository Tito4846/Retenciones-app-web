import { Component, computed, effect, inject, model, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LoteListado } from '../../core/models/lote.models';
import { LotesStore } from '../../core/services/lotes.store';
import { SesionService } from '../../core/services/sesion.service';
import { abierto, CONCILIADO, ESTADOS, nombreEmpresa, periodo, pesos, tieneNombre } from './revision.util';

type Bandeja = 'abiertos' | 'cerrados';

const PESTANAS: { id: Bandeja; titulo: string }[] = [
  { id: 'abiertos', titulo: 'Por confirmar' },
  { id: 'cerrados', titulo: 'Cerrados' },
];

/** Columna izquierda: la bandeja de lotes. Elegir uno lo abre en el panel de la derecha. */
@Component({
  selector: 'app-bandeja-lotes',
  imports: [RouterLink],
  host: { class: 'flex min-h-0 flex-col rounded-2xl border border-line bg-white' },
  template: `
    <div class="space-y-2 border-b border-line p-3">
      <h2 class="px-1 text-sm font-semibold">Lotes</h2>
      <div class="grid grid-cols-2 gap-1 rounded-lg bg-canvas p-1 text-xs font-semibold" role="tablist" aria-label="Bandejas">
        @for (t of pestanas; track t.id) {
          <button type="button" role="tab" [attr.aria-selected]="bandeja() === t.id" (click)="elegida.set(t.id)"
            class="flex flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 leading-tight"
            [class]="bandeja() === t.id ? 'bg-white text-ink shadow-sm' : 'text-muted hover:text-ink'">
            {{ t.titulo }}
            <span class="rounded-full px-1.5 tabular-nums"
              [class]="t.id === 'abiertos' && cantidades().abiertos ? 'bg-amber-500 text-white' : 'bg-line/60 text-muted'">{{ cantidades()[t.id] }}</span>
          </button>
        }
      </div>
      <input type="search" [value]="busqueda()" (input)="busqueda.set($any($event.target).value)" aria-label="Buscar lotes"
        placeholder="Buscar cliente, CUIT o período…"
        class="w-full rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-brand-400" />
    </div>
    <ul class="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
      @for (l of visibles(); track l.id) {
        <li>
          <!-- Lo justo para elegir: nombre, monto, CUIT y período, pendientes y estado. En qué está, al pasar el mouse. -->
          <button type="button" (click)="seleccion.set(l.id)" class="w-full border-l-4 px-4 py-3 text-left transition-colors"
            [attr.aria-current]="store.detalle()?.lote?.id === l.id ? 'true' : null" [title]="situacion(l)"
            [class]="(store.detalle()?.lote?.id === l.id ? 'bg-brand-50 ' : 'hover:bg-canvas ') + 'border-transparent'">
            <div class="flex items-baseline justify-between gap-2">
              <p class="min-w-0 truncate font-semibold" [title]="nombreEmpresa(l.empresa, l.cuit_empresa)">{{ nombreEmpresa(l.empresa, l.cuit_empresa) }}</p>
              <p class="shrink-0 text-sm font-semibold tabular-nums">{{ pesos(monto(l)) }}</p>
            </div>
            <p class="mt-0.5 truncate text-xs text-slate-600 tabular-nums">
              @if (l.cuit_empresa && tieneNombre(l.empresa)) { CUIT {{ l.cuit_empresa }} · }{{ periodo(l.periodo) }}
            </p>
            <div class="mt-2 flex items-center justify-between gap-2 text-xs">
              <p class="min-w-0 truncate font-semibold">
                @if (excepciones(l); as n) {
                  <span [class]="l.sin_completar ? 'text-amber-800' : 'text-emerald-700'">{{ l.sin_completar ? (l.sin_completar === 1 ? '1 pendiente' : l.sin_completar + ' pendientes') : 'Sin pendientes' }}</span>
                } @else {
                  <span class="text-emerald-700">Sin excepciones</span>
                }
                @if (l.observaciones_abiertas) { <span class="text-red-700"> · {{ l.observaciones_abiertas }} obs.</span> }
              </p>
              <span class="shrink-0 rounded-full px-2 py-0.5 font-semibold ring-1" [class]="estados[l.estado].clase">{{ estados[l.estado].titulo }}</span>
            </div>
          </button>
        </li>
      } @empty {
        <li class="px-4 py-10 text-center text-sm text-muted">
          @if (store.cargando()) {
            Cargando…
          } @else if (bandeja() === 'abiertos' && store.lotes().length) {
            No hay lotes por confirmar.
          } @else if (store.lotes().length) {
            No hay lotes acá.
          } @else {
            Todavía no hay lotes. Se arman solos al terminar una conciliación en <a routerLink="/importar" class="font-semibold text-brand-700 underline">Importar</a>.
          }
        </li>
      }
    </ul>
  `,
})
export class BandejaLotes {
  protected readonly store = inject(LotesStore);
  private readonly sesion = inject(SesionService);
  protected readonly estados = ESTADOS;
  protected readonly pestanas = PESTANAS;
  protected readonly pesos = pesos;
  protected readonly periodo = periodo;
  protected readonly nombreEmpresa = nombreEmpresa;
  protected readonly tieneNombre = tieneNombre;

  /** El lote elegido. null = todavía ninguno: se abre el primero de la lista. */
  readonly seleccion = model<string | null>(null);

  /** null = la elige sola: «Por confirmar» si hay algo. */
  protected readonly elegida = signal<Bandeja | null>(null);
  protected readonly bandeja = computed<Bandeja>(() => this.elegida() ?? (this.cantidades().abiertos || !this.cantidades().cerrados ? 'abiertos' : 'cerrados'));
  protected readonly busqueda = signal('');
  protected readonly yo = computed(() => this.sesion.usuario()?.id ?? '');

  protected readonly cantidades = computed(() => {
    const cuenta = { abiertos: 0, cerrados: 0 };
    for (const l of this.store.lotes()) cuenta[this.lugar(l)]++;
    return cuenta;
  });

  protected readonly visibles = computed(() => {
    const texto = this.busqueda().trim().toLowerCase();
    const bandeja = this.bandeja();
    return this.store.lotes().filter(
      (l) =>
        this.lugar(l) === bandeja &&
        (!texto || `${l.empresa} ${l.cuit_empresa} ${l.periodo}`.toLowerCase().includes(texto)),
    );
  });

  constructor() {
    // Por usuario: al cambiar de cuenta se vuelve a pedir con sus permisos.
    let abierto: string | undefined;
    effect(() => {
      const id = this.seleccion() ?? this.visibles()[0]?.id ?? null;
      const clave = `${this.yo()}:${id}`;
      if (clave === abierto) return;
      abierto = clave;
      untracked(() => this.store.abrir(id));
    });
  }

  /** Abierto (por confirmar) o cerrado (confirmado o anulado). */
  private lugar(l: LoteListado): Bandeja {
    return abierto(l.estado) ? 'abiertos' : 'cerrados';
  }

  protected monto(l: LoteListado): string {
    return l.resumen.importe_declarado ?? l.resumen.importe_fisco ?? l.total_fisco;
  }

  protected excepciones(l: LoteListado): number {
    const { excepciones, por_estado } = l.resumen;
    if (excepciones !== undefined) return excepciones;
    return Object.entries(por_estado ?? {}).reduce((n, [estado, cuantas]) => (estado === CONCILIADO ? n : n + cuantas), 0);
  }

  /** En una línea, en qué está el lote (al pasar el mouse). */
  protected situacion(l: LoteListado): string {
    if (l.estado === 'aprobado') return `Confirmado${l.checker_nombre ? ' por ' + l.checker_nombre : ''}`;
    if (l.estado === 'anulado') return 'Anulado';
    return `Por confirmar · lo preparó ${l.maker_nombre}`;
  }
}
