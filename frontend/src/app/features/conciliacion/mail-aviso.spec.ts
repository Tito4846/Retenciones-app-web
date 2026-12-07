import { Retencion } from '../../core/models/conciliacion.models';
import { abrirEnGmail, armarMailAviso, destinatarios, saludoFinal, saludoInicial, urlComposeGmail } from './mail-aviso';

const mov = (p: Partial<Retencion>): Retencion =>
  ({ cuit: '30707310657', razon_social: 'NOVIT S. A.', fecha: '2026-10-16', importe: 1234.5, impuesto: 'IVA', tipo: 'Percepcion', ...p }) as Retencion;

describe('Mail «Avisar al cliente»', () => {
  it('saludo según la hora y cierre según el día', () => {
    expect(saludoInicial(new Date(2026, 10, 16, 9))).toBe('Estimados buenos días, ¿cómo están?');
    expect(saludoInicial(new Date(2026, 10, 16, 15))).toBe('Estimados buenas tardes, ¿cómo están?');
    expect(saludoInicial(new Date(2026, 10, 16, 21))).toBe('Estimados buenas noches, ¿cómo están?');
    expect(saludoFinal(new Date(2026, 10, 16))).toBe('Saludos cordiales y buen comienzo de semana!!');
    expect(saludoFinal(new Date(2026, 10, 18))).toBe('Saludos cordiales y buena semana!!');
    expect(saludoFinal(new Date(2026, 10, 20))).toBe('Saludos cordiales y buen fin de semana!!');
  });

  it('arma la tabla con bordes, CUIT con guiones, importes y total; el asunto con período y empresa', () => {
    const m = armarMailAviso([mov({ documento: 'FC A 0001-00000007' }), mov({ importe: 100, tipo: 'Retencion', impuesto: 'Ganancias' })], {
      empresa: 'ACME SA',
      hoy: new Date(2026, 10, 18, 10),
    });
    expect(m.asunto).toBe('Retenciones y percepciones que no figuran en ARCA · octubre de 2026 · ACME SA');
    expect(m.html).toContain('border-collapse:collapse;border:1px solid #64748b');
    expect(m.html).toContain('>30-70731065-7<');
    expect(m.html).toContain('>1.234,50<');
    expect(m.html).toContain('font-weight:bold">1.334,50<');
    expect(m.texto).toContain('16/10/2026 | NOVIT S. A. | 30-70731065-7 | Percepción | IVA | FC A 0001-00000007 | 1.234,50');
    expect(m.texto).toContain('2 movimientos registrados');
    expect(m.texto.startsWith('Estimados buenos días')).toBe(true);
    expect(m.texto.endsWith('Saludos cordiales y buena semana!!')).toBe(true);
  });

  it('escapa lo que viene de los datos', () => {
    expect(armarMailAviso([mov({ razon_social: '<b>X</b>' })]).html).toContain('&lt;b&gt;X&lt;/b&gt;');
  });

  it('compose de Gmail con la cuenta (si es un mail), destinatario y asunto', () => {
    const url = urlComposeGmail({ cuenta: 'tito@estudio.com.ar', para: 'a@b.com', asunto: 'Hola mundo' });
    const q = new URL(url).searchParams;
    expect(q.get('authuser')).toBe('tito@estudio.com.ar');
    expect(q.get('to')).toBe('a@b.com');
    expect(url).toContain('su=Hola%20mundo');
    expect(urlComposeGmail({ cuenta: 'usuario', asunto: 'x' })).not.toContain('authuser');
    expect(destinatarios('a@b.com; c@d.com  x')).toBe('a@b.com,c@d.com');
  });

  it('copia con formato y después abre Gmail; con destinatario pide el Ctrl+V automático', async () => {
    const m = armarMailAviso([mov({})]);
    const pasos: string[] = [];
    const g = globalThis as { ClipboardItem?: unknown };
    const tenia = g.ClipboardItem;
    g.ClipboardItem = class {};
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async () => void pasos.push('copia') } });
    const abrir = vi.spyOn(window, 'open').mockImplementation(() => (pasos.push('abre'), null));
    try {
      const r = await abrirEnGmail(m, { para: 'a@b.com' }, async () => void pasos.push('pegar'));
      expect(pasos).toEqual(['copia', 'pegar', 'abre']);
      expect(r.texto).toContain('se pega solo');
      pasos.length = 0;
      const sin = await abrirEnGmail(m, { para: '' }, async () => void pasos.push('pegar'));
      expect(pasos).toEqual(['copia', 'abre']);
      expect(sin.texto).toContain('Ctrl + V');
      // Si el backend no está en esta PC, queda el Ctrl+V a mano.
      const fallo = await abrirEnGmail(m, { para: 'a@b.com' }, () => Promise.reject(new Error('403')));
      expect(fallo.texto).toContain('Ctrl + V');
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
      abrir.mockRestore();
      g.ClipboardItem = tenia;
    }
  });
});
