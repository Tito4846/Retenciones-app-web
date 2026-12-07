import { DatePipe } from '@angular/common';
import { Component, ElementRef, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { CuitPipe, formatearCuit } from '../../core/cuit.pipe';
import { Adjunto, CambioPartida, Partida } from '../../core/models/lote.models';
import { LotesStore } from '../../core/services/lotes.store';
import { ACCION_SUGERIDA, CONFIANZA, diferenciaFila, ESTADO_FILA, EstadoFila, leerImporte, resueltaPorLaApp, sugerenciaAplicable } from './revision.reglas';
import { peso, pesos } from './revision.util';

const FALTANTE = 'bg-red-50 text-red-700 ring-red-200';
const OBSERVADA = 'bg-amber-50 text-amber-800 ring-amber-200';

const MOTIVOS: Record<string, { texto: string; clase: string }> = {
  D01: { texto: 'Diferencia de monto', clase: OBSERVADA },
  P01: { texto: 'Agente sin confirmar', clase: OBSERVADA },
  P02: { texto: 'CUIT distinta', clase: OBSERVADA },
  P03: { texto: 'Fuera de tolerancia', clase: OBSERVADA },
  P04: { texto: 'Emparejada a mano', clase: OBSERVADA },
  N01: { texto: 'Falta en el Mayor', clase: FALTANTE },
  N02: { texto: 'Falta en ARCA', clase: FALTANTE },
};

type Panel = 'ajustar' | 'descartar' | 'detalle' | null;

/**
 * Una excepción del lote: sus datos, el estado en un color, las acciones en la misma
 * fila y una zona para soltar el comprobante que la respalda. Es el `<tbody>` entero
 * (dos filas: los datos y el panel que se abre debajo).
 */
@Component({
  selector: 'tbody[appFilaPartida]',
  imports: [CuitPipe, DatePipe],
  host: {
    class: 'transition-colors hover:bg-slate-50/70 [&_tr:first-child_td]:border-t [&_td]:border-line',
    '[class.bg-brand-50]': 'encima()',
    '[class.outline-2]': 'encima()',
    '[class.outline-dashed]': 'encima()',
    '[class.outline-brand-400]': 'encima()',
    '[class.-outline-offset-2]': 'encima()',
    '[attr.aria-busy]': 'subiendo() || null',
    '(dragenter)': 'sobre($event)',
    '(dragover)': 'sobre($event)',
    '(dragleave)': 'salir($event)',
    '(drop)': 'soltar($event)',
    '(document:click)': 'clicAfuera($event)',
    '(document:keydown.escape)': 'menu.set(false)',
  },
  template: `
    @let p = partida();
    @let e = estados[estado()];
    <tr class="align-middle [&>td]:px-3 [&>td]:py-3" [class.opacity-60]="estado() === 'descartada'">
      <td>
        <div class="flex min-w-0 items-start gap-2">
          <span class="mt-1.5 h-2 w-2 shrink-0 rounded-full" [class]="e.punto" [title]="e.texto" aria-hidden="true"></span>
                    <div class="min-w-0">
            <p class="font-semibold break-words text-ink">{{ nombre() }}</p>
            <p class="mt-0.5 text-xs tabular-nums">
              <span class="font-medium" [class]="e.texto_clase">{{ e.texto }}</span>
              @if (p.razon_social && p.cuit) { <span class="text-slate-500"> · CUIT {{ p.cuit | cuit }}</span> }
            </p>
          </div>
        </div>
      </td>
      <!-- Corta entre palabras («Cobranza N°» / número), nunca dentro del número -->
      <td class="tabular-nums">
        @if (comprobante().tipo) { <p class="text-xs text-slate-500">{{ comprobante().tipo }}</p> }
        <p class="font-medium whitespace-nowrap">{{ comprobante().numero }}</p>
      </td>
      <td class="text-right whitespace-nowrap tabular-nums">
        @if (p.importe_ajustado !== null) {
          <span class="underline decoration-muted decoration-dotted underline-offset-2"
            [title]="p.importe_erp === null ? 'Ajustado (no estaba en el Mayor)' : 'Ajustado · antes ' + pesos(p.importe_erp)">{{ pesos(p.importe_ajustado) }}</span>
        } @else if (p.importe_erp === null) {
          <span class="text-xs text-slate-400 italic" title="No está en el Libro Mayor">No está</span>
        } @else {
          {{ pesos(p.importe_erp) }}
        }
      </td>
      <td class="text-right whitespace-nowrap tabular-nums">
        @if (p.importe_fisco === null) {
          <span class="text-xs text-slate-400 italic" title="No está en ARCA">No está</span>
        } @else {
          {{ pesos(p.importe_fisco) }}
        }
      </td>
      <td class="text-right whitespace-nowrap tabular-nums">
        <span class="inline-block rounded-md px-2 py-0.5 font-semibold"
          [class]="diferencia() !== 0 ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'">{{ pesos(diferencia() / 100) }}</span>
      </td>
      <td>
        <div class="flex flex-wrap gap-1">
          @for (m of motivos(); track m.texto) {
            <span class="inline-block rounded-md px-2 py-0.5 text-xs leading-tight font-medium ring-1 ring-inset" [class]="m.clase" [title]="m.ayuda || m.texto">{{ m.texto }}</span>
          }
        </div>
        @if (p.confianza) {
          <p class="mt-1 flex items-center gap-1.5 text-xs text-slate-500" [title]="p.detalle_diagnostico ?? ''">
            <span class="h-1.5 w-1.5 rounded-full" [class]="confianza[p.confianza].punto" aria-hidden="true"></span>{{ confianza[p.confianza].texto }}
          </p>
          <span class="sr-only">{{ p.detalle_diagnostico }}</span>
        }
      </td>
      <td class="text-right whitespace-nowrap" [class.z-20]="menu()">
        <!-- Una acción principal a la vista; descartar / volver a incluir y el detalle, en el menú ⋮ -->
        <div #zonaMenu class="relative inline-flex items-center justify-end gap-1.5">
          @if (editar() && sugerida(); as s) {
            <!-- La acción que sugiere el clasificador, en un clic (justificar a mano queda en el menú ⋮) -->
            <button type="button" (click)="aplicarSugerencia()" [disabled]="store.ocupado()" [title]="s.ayuda"
              class="rounded-lg border border-brand-700 bg-brand-700 px-4 py-1.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-800 disabled:cursor-not-allowed disabled:opacity-40">{{ s.boton }}</button>
          }
          @if (editar()) {
            @if (!sugerida()) {
            <button type="button" (click)="abrir('ajustar')" [disabled]="store.ocupado() || estado() === 'descartada'"
              title="Justificar o ajustar el importe de esta excepción" [attr.aria-expanded]="panel() === 'ajustar'"
              class="rounded-lg border px-4 py-1.5 text-sm font-semibold shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40"
              [class]="panel() === 'ajustar' ? 'border-brand-800 bg-brand-800 text-white ring-2 ring-brand-300' : 'border-brand-700 bg-brand-700 text-white hover:bg-brand-800'">{{ p.accion_sugerida === 'REVISAR_MANUAL' ? 'Revisar' : 'Conciliar' }}</button>
            }
            <button type="button" (click)="menu.set(!menu())" aria-haspopup="menu" [attr.aria-expanded]="menu()" aria-label="Más acciones" title="Más acciones"
              class="relative flex h-8 w-8 items-center justify-center rounded-lg border transition-colors"
              [class]="menu() || panel() === 'descartar' || panel() === 'detalle' ? 'border-slate-400 bg-slate-100 text-ink' : 'border-[#cbd5e1] bg-white text-slate-600 hover:bg-slate-50 hover:text-ink'">
              <svg viewBox="0 0 24 24" fill="currentColor" class="h-4 w-4" aria-hidden="true"><circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" /></svg>
              @if (adjuntos().length) {
                <span class="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-700 px-1 text-[9px] font-bold text-white tabular-nums"
                  [attr.aria-label]="adjuntos().length + ' comprobantes'">{{ adjuntos().length }}</span>
              }
            </button>
            @if (menu()) {
              <div role="menu" aria-label="Acciones de la excepción"
                class="absolute top-full right-0 z-30 mt-1 w-56 overflow-hidden rounded-lg border border-line bg-white py-1 text-left text-sm shadow-lg">
                @if (sugerida()) {
                  <button type="button" role="menuitem" (click)="menu.set(false); abrir('ajustar')" [disabled]="store.ocupado()" [class]="itemMenu">Justificar a mano</button>
                }
                @if (estado() === 'descartada') {
                  <button type="button" role="menuitem" (click)="menu.set(false); restaurar()" [disabled]="store.ocupado()" [class]="itemMenu">Volver a incluir en el cruce</button>
                } @else {
                  <button type="button" role="menuitem" (click)="menu.set(false); abrir('descartar')" [disabled]="store.ocupado()" [class]="itemMenu + ' text-red-700'">Descartar del cruce</button>
                }
                <button type="button" role="menuitem" (click)="menu.set(false); abrir('detalle')" [class]="itemMenu">
                  Ver detalle y comprobantes@if (adjuntos().length) { <span class="text-slate-500"> ({{ adjuntos().length }})</span> }
                </button>
              </div>
            }
          } @else {
            <button type="button" (click)="abrir('detalle')" [attr.aria-expanded]="panel() === 'detalle'" title="Ver el detalle y los comprobantes de esta excepción"
              class="rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors"
              [class]="panel() === 'detalle' ? 'border-slate-400 bg-slate-100 text-ink' : 'border-[#cbd5e1] bg-white text-ink hover:bg-slate-50'">
              Ver detalle@if (adjuntos().length) { <span class="text-slate-500"> ({{ adjuntos().length }})</span> }
            </button>
          }
        </div>
      </td>
    </tr>

    @if (encima() || subiendo() || rechazo() || panel() || nota()) {
    <tr>
      <td colspan="7" class="px-3 pb-3 text-xs">
        <!-- w-0 min-w-full: el texto de la nota no ensancha la tabla (se corta con …) -->
        <div class="w-0 min-w-full">
        @if (encima()) {
          <p class="rounded-md bg-white/70 py-1 text-center font-semibold text-brand-700">Soltá para adjuntarlo a {{ nombre() }}</p>
        } @else if (subiendo()) {
          <p class="text-brand-700">Adjuntando…</p>
        } @else if (nota()) {
          <p class="ml-4 truncate rounded-lg px-3 py-1.5 ring-1 ring-inset"
            [class]="porLaApp() ? 'bg-emerald-50/60 text-slate-700 ring-emerald-100' : p.editado_por ? 'bg-amber-50/60 text-slate-700 ring-amber-100' : 'bg-slate-50 text-slate-700 ring-slate-200'"
            [title]="(justificacion() ? justificacion() + ' · ' : '') + p.comentario">
            @if (porLaApp()) {
              <span class="mr-1.5 font-semibold text-emerald-800"
                [title]="p.editado_por === 'La app' ? 'La completó la app al generar el lote' : 'Sugerencia aceptada por ' + p.editado_por">✓ Resuelta por la app ·</span>
            } @else if (p.editado_por) {
              <span class="mr-1.5 font-semibold text-amber-800"
                [title]="'Arreglo manual de ' + p.editado_por">Arreglo manual · {{ p.editado_por }} ·</span>
            }
            @if (justificacion()) { <span class="font-semibold">{{ justificacion() }}</span> }
            @if (p.comentario) { <span>{{ justificacion() ? ' · ' : '' }}{{ p.comentario }}</span> }
          </p>
        }
        @if (rechazo(); as r) { <p class="mt-1 font-semibold text-red-700" role="alert">{{ r }}</p> }

        @switch (panel()) {
          @case ('ajustar') {
            <form (submit)="$event.preventDefault(); guardarAjuste()" class="mt-2 grid gap-2 rounded-lg border border-line bg-canvas p-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
              @if (p.detalle_diagnostico) {
                <p class="text-slate-600 sm:col-span-2"><span class="font-semibold text-ink">{{ p.motivo_detectado }}:</span> {{ p.detalle_diagnostico }}</p>
              }
              <label class="block">
                <span class="font-semibold">Justificación</span>
                <select [value]="borrador().justificacion" (change)="campo('justificacion', $any($event.target).value)"
                  class="mt-1 w-full rounded-md border border-line bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-400">
                  <option value="">Elegí una…</option>
                  @for (j of justificaciones(); track j[0]) { <option [value]="j[0]">{{ j[1] }}</option> }
                </select>
              </label>
              <label class="block">
                <span class="font-semibold">Importe ajustado</span>
                <input type="text" inputmode="decimal" [value]="borrador().importe" (input)="campo('importe', $any($event.target).value)"
                  [placeholder]="p.importe_fisco ?? '0,00'" aria-describedby="ayuda-importe"
                  class="mt-1 w-full rounded-md border bg-white px-2 py-1.5 text-right text-sm tabular-nums outline-none focus:border-brand-400"
                  [class]="importeInvalido() ? 'border-red-400' : 'border-line'" />
              </label>
              <label class="block sm:col-span-2">
                <span class="font-semibold">Comentario</span>
                <textarea rows="2" [value]="borrador().comentario" (input)="campo('comentario', $any($event.target).value)"
                  placeholder="Ej.: NC 0003-00001234 del agente, registrada en diciembre"
                  class="mt-1 w-full rounded-md border border-line bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-400"></textarea>
              </label>
              <p id="ayuda-importe" class="text-muted sm:col-span-2">
                Importe ajustado: lo que debería decir el Mayor. Vacío = sin ajuste. Para que la fila quede en cero usá {{ pesos(p.importe_fisco) }}.
              </p>
              <div class="flex justify-end gap-2 sm:col-span-2">
                <button type="button" (click)="panel.set(null)" class="rounded-md px-3 py-1.5 font-semibold text-muted hover:bg-white">Cancelar</button>
                <button type="submit" [disabled]="store.ocupado() || importeInvalido()"
                  class="rounded-md bg-brand-700 px-3 py-1.5 font-semibold text-white hover:bg-brand-800 disabled:opacity-50">Guardar</button>
              </div>
            </form>
          }
          @case ('descartar') {
            <form (submit)="$event.preventDefault(); descartar()" class="mt-2 rounded-lg border border-red-200 bg-red-50 p-3">
              <label class="block">
                <span class="font-semibold text-red-900">Por qué se descarta del cruce</span>
                <textarea rows="2" [value]="motivo()" (input)="motivo.set($any($event.target).value)"
                  placeholder="Ej.: Retención duplicada en ARCA, el agente la anuló"
                  class="mt-1 w-full rounded-md border border-red-200 bg-white px-2 py-1.5 text-sm outline-none focus:border-red-400"></textarea>
              </label>
              <p class="mt-1 text-red-900/80">Deja de sumar en los totales, pero queda registrada y se puede volver a incluir.</p>
              <div class="mt-2 flex justify-end gap-2">
                <button type="button" (click)="panel.set(null)" class="rounded-md px-3 py-1.5 font-semibold text-muted hover:bg-white">Cancelar</button>
                <button type="submit" [disabled]="store.ocupado() || !motivo().trim()"
                  class="rounded-md bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-700 disabled:opacity-50">Descartar</button>
              </div>
            </form>
          }
          @case ('detalle') {
            <div class="mt-2 grid gap-x-6 gap-y-1 rounded-lg border border-line bg-canvas p-3 sm:grid-cols-2">
              @if (p.motivo_detectado) {
                <p class="sm:col-span-2"><span class="text-muted">Diagnóstico:</span> <span class="font-semibold">{{ p.motivo_detectado }}</span>
                  ({{ p.confianza ? confianza[p.confianza].texto.toLowerCase() : '' }}) — {{ p.detalle_diagnostico }}</p>
              }
              <p><span class="text-muted">Impuesto:</span> {{ p.impuesto || '—' }}</p>
              <p><span class="text-muted">Criterio del cruce:</span> {{ p.criterio || '—' }}</p>
              <p><span class="text-muted">Fecha ARCA:</span> {{ p.fecha_fisco ? (p.fecha_fisco | date: 'dd/MM/yyyy') : '—' }}</p>
              <p><span class="text-muted">Fecha Mayor:</span> {{ p.fecha_erp ? (p.fecha_erp | date: 'dd/MM/yyyy') : '—' }}</p>
              <p><span class="text-muted">Certificado:</span> {{ p.certificado || '—' }}</p>
              <p><span class="text-muted">Asiento:</span> {{ p.documento_erp || '—' }}</p>
              @for (f of p.faltas; track f) { <p class="text-amber-800 sm:col-span-2">• {{ f }}</p> }
              <div class="sm:col-span-2">
                <p class="mt-1 font-semibold">Comprobantes de esta partida</p>
                @if (adjuntos().length) {
                  <ul class="mt-1 flex flex-wrap gap-1.5">
                    @for (a of adjuntos(); track a.id) {
                      <li class="flex max-w-full items-center gap-1.5 rounded-full border border-line bg-white px-2.5 py-1">
                        <button type="button" (click)="store.bajarAdjunto(loteId(), a.id, a.nombre)" class="min-w-0 truncate font-semibold text-brand-700 hover:underline">{{ a.nombre }}</button>
                        <span class="shrink-0 text-muted tabular-nums">{{ peso(a.tamano) }}</span>
                        @if (editar()) {
                          <button type="button" (click)="store.retirarAdjunto(loteId(), a.id).subscribe()" [disabled]="store.ocupado()" [attr.aria-label]="'Quitar ' + a.nombre"
                            class="shrink-0 text-muted hover:text-red-700 disabled:opacity-50">✕</button>
                        }
                      </li>
                    }
                  </ul>
                } @else {
                  <p class="text-muted">Ninguno todavía.</p>
                }
                @if (editar()) {
                  <label class="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1 font-semibold hover:border-brand-300 focus-within:ring-2 focus-within:ring-brand-400">
                    Adjuntar archivo…
                    <input type="file" multiple class="sr-only" [attr.accept]="extensiones()" (change)="elegir($event)" [disabled]="store.ocupado()" />
                  </label>
                }
              </div>
            </div>
          }
        }
        </div>
      </td>
    </tr>
    }
  `,
})
export class FilaPartida {
  protected readonly store = inject(LotesStore);
  protected readonly estados = ESTADO_FILA;
  protected readonly confianza = CONFIANZA;
  protected readonly pesos = pesos;
  protected readonly peso = peso;

  readonly partida = input.required<Partida>({ alias: 'appFilaPartida' });
  readonly estado = input.required<EstadoFila>();
  readonly adjuntos = input<Adjunto[]>([]);
  readonly loteId = input.required<string>();
  readonly version = input.required<number>();
  readonly editar = input(false);

  protected readonly panel = linkedSignal<string, Panel>({ source: () => this.partida().clave, computation: () => null });
  /** El menú ⋮ de la fila (descartar o volver a incluir, ver detalle). */
  protected readonly menu = linkedSignal<string, boolean>({ source: () => this.partida().clave, computation: () => false });
  private readonly zonaMenu = viewChild<ElementRef<HTMLElement>>('zonaMenu');
  protected readonly itemMenu =
    'block w-full px-3 py-2 text-left font-medium hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40';
  protected readonly motivo = signal('');
  protected readonly borrador = signal({ justificacion: '', comentario: '', importe: '' });
  protected readonly encima = signal(false);
  protected readonly subiendo = signal(false);
  protected readonly rechazo = signal<string | null>(null);

  protected readonly diferencia = computed(() => diferenciaFila(this.partida()));
  /** El comprobante en dos partes: el tipo («Cobranza N°») arriba y el número, entero, abajo. */
  protected readonly comprobante = computed(() => {
    const palabras = (this.partida().certificado || this.partida().documento_erp || '—').trim().split(/\s+/);
    const numero = palabras.pop() ?? '—';
    return { tipo: palabras.join(' '), numero };
  });
  /** La razón social, o la CUIT si el agente no trae nombre. */
  protected readonly nombre = computed(() => {
    const p = this.partida();
    return p.razon_social?.trim() || formatearCuit(p.cuit) || 'Sin CUIT';
  });
  protected readonly porLaApp = computed(() => resueltaPorLaApp(this.partida()));
  protected readonly nota = computed(() => {
    const p = this.partida();
    return !!(p.justificacion || p.comentario || p.editado_por);
  });
  protected readonly justificaciones = computed(() => Object.entries(this.store.catalogo()?.justificaciones ?? {}));
  protected readonly justificacion = computed(() => {
    const j = this.partida().justificacion;
    return this.store.catalogo()?.justificaciones[j] ?? j;
  });
  protected readonly extensiones = computed(() => (this.store.catalogo()?.adjuntos_permitidos ?? ['.pdf', '.jpg', '.jpeg', '.png']).join(','));
  protected readonly importeInvalido = computed(() => !!this.borrador().importe.trim() && leerImporte(this.borrador().importe) === null);

  /** La acción sugerida que se ejecuta con el botón principal, si nadie tocó la fila todavía. */
  protected readonly sugerida = computed(() => {
    const p = this.partida();
    return sugerenciaAplicable(p) && p.accion_sugerida ? ACCION_SUGERIDA[p.accion_sugerida] : null;
  });

  protected readonly motivos = computed(() => {
    const p = this.partida();
    const catalogo = this.store.catalogo();
    if (p.motivo_detectado && p.confianza) {
      return [{ texto: p.motivo_detectado, clase: CONFIANZA[p.confianza].clase, ayuda: `${CONFIANZA[p.confianza].texto}. ${p.detalle_diagnostico ?? ''}` }];
    }
    const motivo = MOTIVOS[p.codigo] ?? { texto: p.estado, clase: OBSERVADA };
    const lista = [{ ...motivo, ayuda: catalogo?.codigos[p.codigo] ?? p.estado }];
    if (p.flags.includes('FUERA_PER')) lista.push({ texto: 'Fuera de período', clase: OBSERVADA, ayuda: catalogo?.flags['FUERA_PER'] ?? '' });
    return lista;
  });

  /** Un clic fuera del menú lo cierra. */
  protected clicAfuera(evento: Event): void {
    if (this.menu() && !this.zonaMenu()?.nativeElement.contains(evento.target as Node)) this.menu.set(false);
  }

  protected abrir(panel: Panel): void {
    if (this.panel() === panel) return this.panel.set(null);
    const p = this.partida();
    if (panel === 'ajustar') this.borrador.set({ justificacion: p.justificacion, comentario: p.comentario, importe: p.importe_ajustado ?? '' });
    if (panel === 'descartar') this.motivo.set(p.comentario);
    this.rechazo.set(null);
    this.panel.set(panel);
  }

  protected campo(nombre: 'justificacion' | 'comentario' | 'importe', valor: string): void {
    this.borrador.update((b) => ({ ...b, [nombre]: valor }));
  }

  protected guardarAjuste(): void {
    const b = this.borrador();
    const p = this.partida();
    const cambios: CambioPartida = { justificacion: b.justificacion, comentario: b.comentario.trim() };
    const importe = b.importe.trim() ? leerImporte(b.importe) : null;
    if (importe !== p.importe_ajustado) cambios.importe_ajustado = importe;
    this.guardar(cambios);
  }

  protected descartar(): void {
    this.guardar({ excluida: true, comentario: this.motivo().trim() });
  }

  protected restaurar(): void {
    this.guardar({ excluida: false });
  }

  protected aplicarSugerencia(): void {
    this.store.aplicarSugerencia(this.loteId(), this.partida().clave, this.version()).subscribe((ok) => ok && this.panel.set(null));
  }

  private guardar(cambios: CambioPartida): void {
    this.store.actualizarPartida(this.loteId(), this.partida().clave, this.version(), cambios).subscribe((ok) => ok && this.panel.set(null));
  }


  protected sobre(evento: DragEvent): void {
    if (!this.editar() || !evento.dataTransfer?.types.includes('Files')) return;
    evento.preventDefault();
    evento.dataTransfer.dropEffect = 'copy';
    this.encima.set(true);
  }

  /** Pasar por encima de una celda también dispara dragleave: solo cuenta si sale de la fila. */
  protected salir(evento: DragEvent): void {
    const fila = evento.currentTarget as HTMLElement;
    if (!fila.contains(evento.relatedTarget as Node | null)) this.encima.set(false);
  }

  protected soltar(evento: DragEvent): void {
    if (!this.editar()) return;
    evento.preventDefault();
    this.encima.set(false);
    this.adjuntar(evento.dataTransfer?.files);
  }

  protected elegir(evento: Event): void {
    const entrada = evento.target as HTMLInputElement;
    this.adjuntar(entrada.files);
    entrada.value = '';
  }

  private adjuntar(lista: FileList | null | undefined): void {
    const archivos = Array.from(lista ?? []);
    if (!archivos.length || this.store.ocupado()) return;
    const permitidas = this.extensiones().split(',');
    const malos = archivos.filter((a) => !permitidas.includes(a.name.slice(a.name.lastIndexOf('.')).toLowerCase()));
    this.rechazo.set(malos.length ? `No se adjuntó ${malos.map((a) => a.name).join(', ')}: tipo de archivo no permitido.` : null);
    const buenos = archivos.filter((a) => !malos.includes(a));
    // De a uno: cada subida devuelve el lote entero y la siguiente parte de ahí.
    const siguiente = (i: number): void => {
      if (i >= buenos.length) return this.subiendo.set(false);
      this.store.adjuntarAPartida(this.loteId(), this.partida().clave, buenos[i]).subscribe((ok) => (ok ? siguiente(i + 1) : this.subiendo.set(false)));
    };
    if (buenos.length) {
      this.subiendo.set(true);
      siguiente(0);
    }
  }
}
