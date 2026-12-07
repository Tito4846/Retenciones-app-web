import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { EstadoLote, LoteListado } from '../models/lote.models';
import { LotesStore } from './lotes.store';
import { SesionService } from './sesion.service';

const EMPLEADO = 'u-empleado';

function lote(estado: EstadoLote, cambios: Partial<LoteListado> = {}): LoteListado {
  return { estado, maker_id: EMPLEADO, autores: [EMPLEADO], checker_id: null, ...cambios } as LoteListado;
}

function store(rol: 'empleado' | 'supervisor'): LotesStore {
  const supervisor = rol === 'supervisor';
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([]),
      {
        provide: SesionService,
        useValue: {
          // Sin usuario: el store no pide la bandeja al crearse.
          usuario: signal(null),
          puedePreparar: computed(() => true),
          esSupervisor: computed(() => supervisor),
        },
      },
    ],
  });
  return TestBed.inject(LotesStore);
}

describe('LotesStore · Por confirmar', () => {
  it('sin circuito de aprobación: todo lote abierto está por confirmar, sea del estado que sea', () => {
    const s = store('empleado');
    for (const estado of ['borrador', 'pendiente', 'en_revision', 'rechazado'] as EstadoLote[]) {
      expect(s.porConfirmar(lote(estado, { maker_id: 'otra-persona' }))).toBe(true);
    }
  });

  it('lo confirmado y lo anulado ya no', () => {
    const s = store('supervisor');
    expect(s.porConfirmar(lote('aprobado'))).toBe(false);
    expect(s.porConfirmar(lote('anulado'))).toBe(false);
  });
});
