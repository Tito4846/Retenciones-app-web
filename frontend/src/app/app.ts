import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { LotesStore } from './core/services/lotes.store';
import { SesionService } from './core/services/sesion.service';
import { PerfilUsuario } from './core/ui/perfil-usuario';

const CLAVE_MENU = 'retenciones.menu_plegado';
/** Pantallas que arrancan con el menú plegado, para dar lugar a la tabla. */
const VISTAS_ANCHAS = ['/revision'];

function esVistaAncha(url: string): boolean {
  const ruta = url.split(/[?#]/)[0];
  return VISTAS_ANCHAS.some((v) => ruta.startsWith(v));
}

/** La ruta con la que se abrió la página: entrar directo a una vista ancha ya arranca plegado (sin animación). */
function rutaInicial(): string {
  return typeof location !== 'undefined' ? location.pathname : '';
}

function leerPlegada(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(CLAVE_MENU) === '1';
  } catch {
    return false;
  }
}

@Component({
  imports: [PerfilUsuario, RouterOutlet, RouterLink, RouterLinkActive],
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App {
  /** Para el contador de la bandeja de revisión en el menú. */
  protected readonly lotes = inject(LotesStore);
  protected readonly sesion = inject(SesionService);

  /** Menú plegado (solo íconos). Se recuerda en este navegador. */
  protected readonly plegada = signal(leerPlegada() || esVistaAncha(rutaInicial()));

  constructor() {
    // Al entrar a una vista ancha el menú se pliega; al salir vuelve a como lo dejó la persona.
    let enVistaAncha = esVistaAncha(rutaInicial());
    inject(Router)
      .events.pipe(
        filter((e): e is NavigationEnd => e instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe((e) => {
        const ancha = esVistaAncha(e.urlAfterRedirects);
        if (ancha && !enVistaAncha) this.plegada.set(true);
        if (!ancha && enVistaAncha) this.plegada.set(leerPlegada());
        enVistaAncha = ancha;
      });
  }

  protected alternarMenu(): void {
    this.plegada.update((p) => !p);
    try {
      localStorage.setItem(CLAVE_MENU, this.plegada() ? '1' : '0');
    } catch {
      // Sin almacenamiento (modo privado): queda plegada solo hasta recargar.
    }
  }
}
