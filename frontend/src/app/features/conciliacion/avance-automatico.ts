import { Component, computed, inject } from '@angular/core';
import { PasoAutomatico } from '../../core/models/conciliacion.models';
import { ConciliacionStore } from '../../core/services/conciliacion.store';
import { ConexionesStore } from '../../core/services/conexiones.store';

type EstadoPaso = 'pendiente' | 'actual' | 'hecho' | 'error';

const PASOS: { id: PasoAutomatico; titulo: string; ayuda: string }[] = [
  { id: 'arca', titulo: 'Retenciones en ARCA', ayuda: 'Mis Retenciones del período, el impuesto y el tipo' },
  { id: 'xubio', titulo: 'Libro Mayor de Xubio', ayuda: 'Mismas fechas, la cuenta de ese impuesto y tipo' },
  { id: 'cruce', titulo: 'Conciliación', ayuda: 'Cruce por certificado, CUIT, importe y fecha' },
];

/** Avance de «Traer y conciliar»: los tres pasos de los bots, en la pantalla de Conciliación. */
@Component({
  selector: 'app-avance-automatico',
  host: { class: 'block w-full text-left' },
  template: `
    @if (renovandoArca()) {
      <p class="mb-3 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
        <span class="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-amber-200 border-t-amber-600"></span>
        {{ conexiones.arca()?.mensaje }} La consulta sigue cuando termine.
      </p>
    }
    <div class="mb-5 flex items-center gap-3">
      <div class="h-2 flex-1 overflow-hidden rounded-full bg-line/60">
        <div class="h-full rounded-full transition-all duration-500" [class]="store.fase() === 'error' ? 'bg-red-500' : 'bg-brand-600'" [style.width.%]="porcentaje()"></div>
      </div>
      <span class="shrink-0 text-sm font-semibold tabular-nums text-muted">{{ hechos() }} de {{ pasos.length }} pasos</span>
    </div>
    <ol class="grid gap-4 md:grid-cols-3">
      @for (paso of pasos; track paso.id; let i = $index) {
        @let estado = estadoPaso(paso.id);
        <li class="flex flex-col gap-3 rounded-xl border-2 bg-white p-5 shadow-sm transition-colors"
          [class]="estado === 'actual' ? 'border-brand-400 ring-4 ring-brand-100' : estado === 'error' ? 'border-red-300 bg-red-50' : estado === 'hecho' ? 'border-emerald-300' : 'border-line'">
          <div class="flex items-center justify-between gap-3">
            <span class="text-xs font-semibold tracking-wide uppercase" [class]="estado === 'pendiente' ? 'text-muted/70' : 'text-muted'">Paso {{ i + 1 }}</span>
            <span class="rounded-full px-2.5 py-0.5 text-xs font-semibold"
              [class]="estado === 'actual' ? 'bg-brand-50 text-brand-700' : estado === 'error' ? 'bg-red-100 text-red-700' : estado === 'hecho' ? 'bg-emerald-50 text-emerald-700' : 'bg-canvas text-muted'">
              {{ estado === 'actual' ? 'En curso' : estado === 'error' ? 'Error' : estado === 'hecho' ? 'Listo' : 'En espera' }}
            </span>
          </div>
          <div class="flex items-start gap-3">
            <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
              [class]="estado === 'hecho' ? 'bg-emerald-500 text-white' : estado === 'error' ? 'bg-red-500 text-white' : estado === 'actual' ? 'bg-brand-50' : 'bg-canvas text-muted'">
              @switch (estado) {
                @case ('hecho') {
                  <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                }
                @case ('actual') {
                  <span class="h-6 w-6 animate-spin rounded-full border-[3px] border-brand-100 border-t-brand-600"></span>
                }
                @case ('error') {
                  <span class="text-lg font-bold">!</span>
                }
                @default {
                  <span class="text-sm font-semibold">{{ i + 1 }}</span>
                }
              }
            </span>
            <div class="min-w-0 flex-1">
              <p class="text-base font-semibold" [class.text-muted]="estado === 'pendiente'">{{ paso.titulo }}</p>
              <p class="mt-0.5 text-sm break-words" [class]="estado === 'error' ? 'text-red-700' : 'text-muted'">
                @if (estado === 'actual' && store.detallePaso()) {
                  {{ store.detallePaso() }}
                } @else if (estado === 'error') {
                  {{ store.error() }}
                } @else {
                  {{ paso.ayuda }}
                }
              </p>
            </div>
          </div>
        </li>
      }
    </ol>
  `,
})
export class AvanceAutomatico {
  protected readonly store = inject(ConciliacionStore);
  protected readonly conexiones = inject(ConexionesStore);
  protected readonly pasos = PASOS;
  /** La sesión de ARCA venció y el bot está entrando de nuevo con los mismos datos. */
  protected readonly renovandoArca = computed(() => !!this.conexiones.arca()?.renovando);

  protected readonly hechos = computed(() => this.pasos.filter((p) => this.estadoPaso(p.id) === 'hecho').length);
  /** Lo hecho más medio paso por el que está en curso, para que la barra se mueva. */
  protected readonly porcentaje = computed(() => {
    const enCurso = this.pasos.some((p) => this.estadoPaso(p.id) === 'actual') ? 0.5 : 0;
    return ((this.hechos() + enCurso) / this.pasos.length) * 100;
  });

  protected estadoPaso(paso: PasoAutomatico): EstadoPaso {
    const fase = this.store.fase();
    if (fase === 'completado') return 'hecho';
    const actual = PASOS.findIndex((p) => p.id === (this.store.paso() ?? 'arca'));
    const indice = PASOS.findIndex((p) => p.id === paso);
    if (indice < actual) return 'hecho';
    if (indice > actual) return 'pendiente';
    return fase === 'error' ? 'error' : 'actual';
  }
}
