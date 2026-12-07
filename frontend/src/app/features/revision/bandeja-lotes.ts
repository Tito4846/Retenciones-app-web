import { Component, computed, effect, inject, model, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { EstadoLote, LoteListado } from '../../core/models/lote.models';
import { LotesStore } from '../../core/services/lotes.store';
import { SesionService } from '../../core/services/sesion.service';
import { CONCILIADO, ESTADOS, nombreEmpresa, periodo, pesos, tieneNombre } from './revision.util';

type Bandeja = 'mias' | 'espera' | 'cerrados';

const PESTANAS: { id: Bandeja; titulo: string }[] = [
  { id: 'mias', titulo: 'Mis Tareas' },
  { id: 'espera', titulo: 'Esperando Revisión' },
  { id: 'cerrados', titulo: 'Cerrados' },
];

/** Columna izquierda: la bandeja de lotes. Elegir uno lo abre en el panel de la derecha. */
@Component({
  selector: 'app-bandeja-lotes',
  imports: [RouterLink],
  host: { class: 'flex min-h-0 flex-col rounded-2xl border border-line bg-white' },
  template: `
    <div class="space-y-2 border-b border-line p-3">
      <div class="flex items-baseline justify-between gap-2 px-1">
        <h2 class="text-sm font-semibold">{{ supervisor() ? 'Solicitudes de revisión' : 'Mis lotes' }}</h2>
        @if (supervisor() && nuevas()) {
          <span class="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900 tabular-nums">{{ nuevas() }} {{ nuevas() === 1 ? 'nueva' : 'nuevas' }}</span>
        }
      </div>
      <div class="grid grid-cols-3 gap-1 rounded-lg bg-canvas p-1 text-xs font-semibold" role="tablist" aria-label="Bandejas">
        @for (t of pestanas; track t.id) {
          <button type="button" role="tab" [attr.aria-selected]="bandeja() === t.id" (click)="elegida.set(t.id)"
            class="flex flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 leading-tight"
            [class]="bandeja() === t.id ? 'bg-white text-ink shadow-sm' : 'text-muted hover:text-ink'">
            {{ t.titulo }}
            <span class="rounded-full px-1.5 tabular-nums"
              [class]="t.id === 'mias' && cantidades().mias ? 'bg-amber-500 text-white' : 'bg-line/60 text-muted'">{{ cantidades()[t.id] }}</span>
          </button>
        }
      </div>
      <input type="search" [value]="busqueda()" (input)="busqueda.set($any($event.target).value)" aria-label="Buscar lotes"
        placeholder="Buscar cliente, CUIT, período o persona…"
        class="w-full rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-brand-400" />
    </div>
    <ul class="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
      @for (l of visibles(); track l.id) {
        @let paraMi = store.esperaA(l, yo());
        <li>
          <!-- Lo justo para elegir: nombre, monto, CUIT y período, pendientes y estado. En qué está, al pasar el mouse. -->
          <button type="button" (click)="seleccion.set(l.id)" class="w-full border-l-4 px-4 py-3 text-left transition-colors"
            [attr.aria-current]="store.detalle()?.lote?.id === l.id ? 'true' : null" [title]="situacion(l)"
            [class]="(store.detalle()?.lote?.id === l.id ? 'bg-brand-50 ' : 'hover:bg-canvas ') + (paraMi ? 'border-amber-400' : 'border-transparent')">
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
          } @else if (bandeja() === 'mias' && store.lotes().length) {
            No tenés nada pendiente.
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

  /** null = la elige sola: «Mis tareas» si hay algo. */
  protected readonly elegida = signal<Bandeja | null>(null);
  protected readonly bandeja = computed<Bandeja>(() => this.elegida() ?? (this.cantidades().mias ? 'mias' : 'espera'));
  protected readonly busqueda = signal('');
  protected readonly yo = computed(() => this.sesion.usuario()?.id ?? '');
  protected readonly supervisor = this.sesion.esSupervisor;

  protected readonly cantidades = computed(() => {
    const cuenta = { mias: 0, espera: 0, cerrados: 0 };
    for (const l of this.store.lotes()) cuenta[this.lugar(l)]++;
    return cuenta;
  });

  /** Solicitudes que todavía no tomó nadie y que no preparó este supervisor. */
  protected readonly nuevas = computed(() => {
    const yo = this.yo();
    return this.store.lotes().filter((l) => l.estado === 'pendiente' && !l.autores.includes(yo)).length;
  });

  protected readonly visibles = computed(() => {
    const texto = this.busqueda().trim().toLowerCase();
    const bandeja = this.bandeja();
    return this.store.lotes().filter(
      (l) =>
        this.lugar(l) === bandeja &&
        (!texto || `${l.empresa} ${l.cuit_empresa} ${l.periodo} ${l.maker_nombre} ${l.autor_version ?? ''} ${l.checker_nombre ?? ''}`.toLowerCase().includes(texto)),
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

  /**
   * Cada lote está en una sola bandeja: lo que ya es tuyo para mover, lo que
   * espera (incluidos los enviados que todavía no tomó ningún supervisor) y lo
   * cerrado.
   */
  private lugar(l: LoteListado): Bandeja {
    if (this.cerrado(l.estado)) return 'cerrados';
    return this.store.enMisTareas(l, this.yo()) ? 'mias' : 'espera';
  }

  private cerrado(estado: EstadoLote): boolean {
    return estado === 'aprobado' || estado === 'anulado';
  }

  protected monto(l: LoteListado): string {
    return l.resumen.importe_declarado ?? l.resumen.importe_fisco ?? l.total_fisco;
  }

  protected excepciones(l: LoteListado): number {
    const { excepciones, por_estado } = l.resumen;
    if (excepciones !== undefined) return excepciones;
    return Object.entries(por_estado ?? {}).reduce((n, [estado, cuantas]) => (estado === CONCILIADO ? n : n + cuantas), 0);
  }

  /** En una línea, en qué está el lote y quién tiene que moverlo. */
  protected situacion(l: LoteListado): string {
    const yo = this.yo();
    switch (l.estado) {
      case 'borrador':
        return l.maker_id === yo ? 'Te toca completarlo y enviarlo' : `Lo está preparando ${l.maker_nombre}`;
      case 'pendiente':
        return l.autores.includes(yo) ? 'Esperando supervisor' : 'Para revisar';
      case 'en_revision':
        return l.checker_id === yo ? 'Lo estás revisando vos' : `Lo está revisando ${l.checker_nombre}`;
      case 'rechazado':
        return l.maker_id === yo ? 'Te lo devolvieron: hay que corregir' : `Devuelto a ${l.maker_nombre}`;
      case 'aprobado':
        return `Aprobado${l.checker_nombre ? ' por ' + l.checker_nombre : ''}`;
      default:
        return 'Anulado';
    }
  }
}
