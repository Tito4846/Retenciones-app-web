import { Component, computed, effect, inject, model, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LoteListado } from '../../core/models/lote.models';
import { LotesStore } from '../../core/services/lotes.store';
import { SesionService } from '../../core/services/sesion.service';
import { abierto, CONCILIADO, ESTADOS, nombreEmpresa, periodo, pesos, tieneNombre } from './revision.util';

type Bandeja = 'abiertos' | 'cerrados';

const PLEGADA = 'lotes.bandeja.plegada';

const PESTANAS: { id: Bandeja; titulo: string }[] = [
  { id: 'abiertos', titulo: 'Por confirmar' },
  { id: 'cerrados', titulo: 'Cerrados' },
];

/** Franja de arriba: la lista de lotes, en tarjetas chicas que se pueden ocultar. Elegir uno lo abre abajo. */
@Component({
  selector: 'app-bandeja-lotes',
  imports: [RouterLink],
  host: { class: 'block rounded-2xl border border-line bg-white shadow-sm' },
  template: `
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
      <button type="button" (click)="alternar()" [attr.aria-expanded]="!plegada()" aria-controls="lista-lotes"
        class="flex items-center gap-2 rounded-lg px-2 py-1 text-sm font-semibold hover:bg-canvas">
        <svg class="h-4 w-4 text-muted transition-transform" [class.-rotate-90]="plegada()" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path fill-rule="evenodd" d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.06l3.71-3.83a.75.75 0 1 1 1.08 1.04l-4.25 4.39a.75.75 0 0 1-1.08 0L5.21 8.27a.75.75 0 0 1 .02-1.06Z" clip-rule="evenodd" />
        </svg>
        Lotes
      </button>
      <div class="flex gap-1 rounded-lg bg-canvas p-0.5 text-xs font-semibold" role="tablist" aria-label="Bandejas">
        @for (t of pestanas; track t.id) {
          <button type="button" role="tab" [attr.aria-selected]="bandeja() === t.id" (click)="elegir(t.id)"
            class="flex items-center gap-1.5 rounded-md px-2.5 py-1"
            [class]="bandeja() === t.id ? 'bg-white text-ink shadow-sm' : 'text-muted hover:text-ink'">
            {{ t.titulo }}
            <span class="rounded-full px-1.5 tabular-nums"
              [class]="t.id === 'abiertos' && cantidades().abiertos ? 'bg-amber-500 text-white' : 'bg-line/60 text-muted'">{{ cantidades()[t.id] }}</span>
          </button>
        }
      </div>
      @if (!plegada()) {
        <input type="search" [value]="busqueda()" (input)="busqueda.set($any($event.target).value)" aria-label="Buscar lotes"
          placeholder="Buscar cliente, CUIT o período…"
          class="w-64 rounded-lg border border-line px-3 py-1.5 text-sm outline-none focus:border-brand-400" />
      }
      <button type="button" (click)="alternar()" class="ml-auto text-xs font-semibold text-brand-700 hover:underline">
        {{ plegada() ? 'Mostrar lotes' : 'Ocultar' }}
      </button>
    </div>
    @if (!plegada()) {
      <ul id="lista-lotes" class="flex gap-2 overflow-x-auto border-t border-line px-3 py-2.5">
        @for (l of visibles(); track l.id) {
          @let elegido = store.detalle()?.lote?.id === l.id;
          <li class="w-64 shrink-0">
            <!-- Lo justo para elegir: nombre y estado; período, monto y pendientes. En qué está, al pasar el mouse. -->
            <button type="button" (click)="seleccion.set(l.id)" class="w-full rounded-xl border px-3 py-2 text-left transition-colors"
              [attr.aria-current]="elegido ? 'true' : null" [title]="situacion(l)"
              [class]="elegido ? 'border-brand-400 bg-brand-50' : 'border-line hover:bg-canvas'">
              <div class="flex items-center justify-between gap-2">
                <p class="min-w-0 truncate text-sm font-semibold" [title]="nombreEmpresa(l.empresa, l.cuit_empresa)">{{ nombreEmpresa(l.empresa, l.cuit_empresa) }}</p>
                <span class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1" [class]="estados[l.estado].clase">{{ estados[l.estado].titulo }}</span>
              </div>
              <p class="mt-1 flex items-center justify-between gap-2 text-xs tabular-nums">
                <span class="min-w-0 truncate text-slate-600">{{ periodo(l.periodo) }} · {{ pesos(monto(l)) }}</span>
                <span class="shrink-0 font-semibold">
                  @if (excepciones(l)) {
                    <span [class]="l.sin_completar ? 'text-amber-800' : 'text-emerald-700'">{{ l.sin_completar ? (l.sin_completar === 1 ? '1 pendiente' : l.sin_completar + ' pend.') : 'Sin pend.' }}</span>
                  } @else {
                    <span class="text-emerald-700">Sin excep.</span>
                  }
                  @if (l.observaciones_abiertas) { <span class="text-red-700"> · {{ l.observaciones_abiertas }} obs.</span> }
                </span>
              </p>
            </button>
          </li>
        } @empty {
          <li class="px-2 py-3 text-sm text-muted">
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
    }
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
  /** Oculta, la lista deja más lugar al lote; se recuerda entre visitas. */
  protected readonly plegada = signal(localStorage.getItem(PLEGADA) === '1');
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

  protected alternar(): void {
    this.plegada.update((v) => !v);
    localStorage.setItem(PLEGADA, this.plegada() ? '1' : '0');
  }

  /** Cambiar de bandeja con la lista oculta la vuelve a mostrar: si no, no se ve qué cambió. */
  protected elegir(b: Bandeja): void {
    this.elegida.set(b);
    if (this.plegada()) this.alternar();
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
