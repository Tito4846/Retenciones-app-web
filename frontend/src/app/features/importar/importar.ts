import { DecimalPipe } from '@angular/common';
import {
  Component,
  DestroyRef,
  WritableSignal,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ConciliacionStore } from '../../core/services/conciliacion.store';
import { Router } from '@angular/router';
import { ConexionesStore } from '../../core/services/conexiones.store';
import { Ayuda } from '../../core/ui/ayuda.directive';
import { ConsultaArca } from './consulta-arca';

type TipoArchivo = 'arca' | 'mayor';

interface ZonaCarga {
  tipo: TipoArchivo;
  titulo: string;
  /** Qué archivo va: en el tooltip de la zona. */
  ayuda: string;
  formatos: string;
  accept: string;
  archivo: File | null;
}

@Component({
  selector: 'app-importar',
  imports: [Ayuda, ConsultaArca, DecimalPipe],
  templateUrl: './importar.html',
})
export class Importar {
  protected readonly store = inject(ConciliacionStore);
  protected readonly conexiones = inject(ConexionesStore);
  private readonly router = inject(Router);

  /** Con los bots o subiendo los archivos: siempre arranca en automático. */
  protected readonly modos: { id: 'automatico' | 'manual'; etiqueta: string; ayuda: string }[] = [
    { id: 'automatico', etiqueta: 'Automático', ayuda: 'Los bots traen ARCA y el Libro Mayor de Xubio' },
    { id: 'manual', etiqueta: 'Manual', ayuda: 'Subís los dos archivos a mano' },
  ];
  protected readonly modo = signal<'automatico' | 'manual'>('automatico');

  protected readonly zonas = computed<ZonaCarga[]>(() => [
    {
      tipo: 'arca',
      titulo: 'Excel de ARCA · Mis Retenciones',
      ayuda: 'Mis Retenciones filtrado por la CUIT, el impuesto y las fechas.',
      formatos: 'CSV · XLSX · TXT',
      accept: '.csv,.xlsx,.xls,.txt',
      archivo: this.store.archivoArca(),
    },
    {
      tipo: 'mayor',
      titulo: 'Excel de Xubio · Libro Mayor',
      ayuda: 'El Libro Mayor de la cuenta de retenciones de ese impuesto, mismas fechas.',
      formatos: 'CSV · XLSX',
      accept: '.csv,.xlsx,.xls',
      archivo: this.store.archivoMayor(),
    },
  ]);

  /** Zona de arrastre que tiene un archivo encima (para resaltarla). */
  protected readonly arrastrando = signal<TipoArchivo | null>(null);

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => this.conexiones.seguir(destroyRef));
    // Un cruce manual que falló o se canceló vuelve con su pestaña abierta.
    if (this.store.origen() === 'archivos') this.modo.set('manual');
  }

  /** Con una conciliación en marcha, la pantalla no cambia: los botones llevan a verla. */
  private irAlCruceEnCurso(): boolean {
    if (!this.store.ocupado()) return false;
    this.router.navigate(['/conciliacion']);
    return true;
  }

  protected conciliar(): void {
    if (this.irAlCruceEnCurso()) return;
    this.store.conciliar();
    this.router.navigate(['/conciliacion']);
  }

  protected conciliarDesdeConexiones(): void {
    if (this.irAlCruceEnCurso()) return;
    this.store.conciliarDesdeConexiones();
    this.router.navigate(['/conciliacion']);
  }

  protected onArchivoSeleccionado(event: Event, tipo: TipoArchivo): void {
    const input = event.target as HTMLInputElement;
    this.archivoDe(tipo).set(input.files?.item(0) ?? null);
    input.value = '';
  }

  protected onDragOver(event: DragEvent, tipo: TipoArchivo): void {
    event.preventDefault();
    this.arrastrando.set(tipo);
  }

  protected onDrop(event: DragEvent, tipo: TipoArchivo): void {
    event.preventDefault();
    this.arrastrando.set(null);
    const archivo = event.dataTransfer?.files.item(0);
    if (archivo) this.archivoDe(tipo).set(archivo);
  }

  protected quitar(tipo: TipoArchivo): void {
    this.archivoDe(tipo).set(null);
  }

  private archivoDe(tipo: TipoArchivo): WritableSignal<File | null> {
    return tipo === 'arca' ? this.store.archivoArca : this.store.archivoMayor;
  }
}
