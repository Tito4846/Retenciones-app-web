import { Retencion } from '../../core/models/conciliacion.models';

/**
 * «Avisar al cliente»: el mail con lo registrado en el mayor que ARCA no informa.
 * Mismo sistema que control-fct: saludo según la hora, pedido, tabla con bordes,
 * cierre según el día, y se abre el compose de Gmail (no `mailto:`, que en
 * Windows abre Outlook). Gmail no acepta HTML en la URL: el mail con la tabla
 * se copia al portapapeles y se pega con Ctrl+V (con la app en esta PC y un
 * destinatario cargado, el backend lo aprieta solo).
 */

/** El saludo de arriba según la hora: días hasta las 12:59, tardes hasta las 19:59, noches desde las 20 (y de madrugada). */
export function saludoInicial(ahora: Date = new Date()): string {
  const hora = ahora.getHours();
  const momento = hora >= 5 && hora < 13 ? 'buenos días' : hora >= 13 && hora < 20 ? 'buenas tardes' : 'buenas noches';
  return `Estimados ${momento}, ¿cómo están?`;
}

/** El saludo final según el día: lunes, comienzo de semana; viernes a domingo, fin de semana. */
export function saludoFinal(hoy: Date = new Date()): string {
  const dia = hoy.getDay(); // 0 domingo … 6 sábado
  if (dia === 1) return 'Saludos cordiales y buen comienzo de semana!!';
  if (dia === 5 || dia === 6 || dia === 0) return 'Saludos cordiales y buen fin de semana!!';
  return 'Saludos cordiales y buena semana!!';
}

const COMPOSE_GMAIL = 'https://mail.google.com/mail/?view=cm&fs=1';
/** Hasta cuántos caracteres de cuerpo van en la URL del compose (respaldo sin portapapeles). */
export const MAX_CUERPO_URL = 1800;
export const MAIL_VALIDO = /^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/;

/** URL del compose de Gmail; `URLSearchParams` codifica saltos de línea y acentos. */
export function urlComposeGmail(p: { cuenta?: string | null; para?: string; asunto: string; cuerpo?: string }): string {
  const q = new URLSearchParams();
  // authuser: Gmail redacta con esa cuenta (la del estudio, con su firma) aunque haya otras abiertas.
  const cuenta = (p.cuenta ?? '').trim();
  if (MAIL_VALIDO.test(cuenta)) q.set('authuser', cuenta);
  if (p.para) q.set('to', p.para);
  q.set('su', p.asunto);
  if (p.cuerpo) q.set('body', p.cuerpo);
  // URLSearchParams pasa los espacios a «+»; con %20 no hay dudas al decodificar.
  return `${COMPOSE_GMAIL}&${q.toString().replace(/\+/g, '%20')}`;
}

/** «a@b.com; c@d.com» → «a@b.com,c@d.com» (solo los que son mails). */
export function destinatarios(texto: string): string {
  return texto
    .split(/[,;\s]+/)
    .map((m) => m.trim())
    .filter((m) => MAIL_VALIDO.test(m))
    .join(',');
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** "octubre de 2026" (o "septiembre y octubre de 2026") según las fechas de los movimientos. */
export function periodoDe(movs: readonly Retencion[]): string {
  const meses = [...new Set(movs.map((m) => m.fecha?.slice(0, 7)).filter((m): m is string => !!m))].sort();
  if (!meses.length) return 'el período';
  const nombres = meses.map((m) => `${MESES[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`);
  return nombres.length === 1 ? nombres[0] : `${nombres.slice(0, -1).join(', ')} y ${nombres.at(-1)}`;
}

const IMPORTE = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fecha(iso: string | null): string {
  if (!iso) return '';
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${a}`;
}

/** «30707310657» → «30-70731065-7». Lo que no tiene 11 dígitos queda igual. */
export function cuitConGuiones(v: string | null | undefined): string {
  const t = (v ?? '').trim();
  const d = t.replace(/\D/g, '');
  return d.length === 11 ? `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}` : t;
}

function esc(t: string): string {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Plantilla del estudio: todas las celdas con borde, para que al pegar en Gmail las columnas no queden sueltas.
const ESTILO_TABLA = 'border-collapse:collapse;border:1px solid #64748b;font-family:Calibri,Arial,sans-serif;font-size:13px';
const ESTILO_CELDA = 'border:1px solid #94a3b8;padding:5px 8px';
const ESTILO_TH = `${ESTILO_CELDA};background-color:#e2e8f0;font-weight:bold;text-align:center;white-space:nowrap`;
const FONDO_PAR = 'background-color:#f8fafc';
const ALINEAR: Record<string, string> = { Fecha: 'center', CUIT: 'center', Comprobante: 'center', Importe: 'right' };

export interface MailArmado {
  asunto: string;
  html: string;
  texto: string;
}

export interface ContextoMail {
  /** Razón social de la empresa conciliada (para el asunto). */
  empresa?: string;
  hoy?: Date;
}

/** El mail con la tabla de los movimientos que ARCA no informa. */
export function armarMailAviso(movs: readonly Retencion[], ctx: ContextoMail = {}): MailArmado {
  const periodo = periodoDe(movs);
  const uno = movs.length === 1;
  const saludo = saludoInicial(ctx.hoy);
  const pedido = [
    `Al conciliar las retenciones y percepciones de ${periodo} encontramos ${
      uno ? 'un movimiento registrado' : `${movs.length} movimientos registrados`
    } en la contabilidad que no ${uno ? 'figura' : 'figuran'} en ARCA (Mis Retenciones):`,
  ];
  const despues = [
    'Mientras el agente no lo informe en ARCA no se puede computar en la declaración jurada. Por favor, confirmarnos si estos importes efectivamente fueron retenidos o percibidos (o si se trata de otro concepto) y, si corresponde, pedirle al agente el certificado o que rectifique su declaración.',
  ];
  const cierre = ['Quedamos a la espera, muchas gracias.', saludoFinal(ctx.hoy)];

  const columnas = ['Fecha', 'Agente', 'CUIT', 'Tipo', 'Impuesto', 'Comprobante', 'Importe'];
  const datos = movs.map((m) => [
    fecha(m.fecha),
    m.razon_social || 'Sin organización',
    cuitConGuiones(m.cuit),
    m.tipo === 'Percepcion' ? 'Percepción' : 'Retención',
    m.impuesto || '',
    m.documento || m.comprobante || '',
    IMPORTE.format(m.importe),
  ]);
  const total = IMPORTE.format(movs.reduce((s, m) => s + m.importe, 0));

  const td = (col: string, v: string, extra = '') =>
    `<td style="${ESTILO_CELDA};text-align:${ALINEAR[col] ?? 'left'}${ALINEAR[col] ? ';white-space:nowrap' : ''}${extra}">${esc(v)}</td>`;
  const parrafo = (t: string) => `<p style="margin:0 0 12px">${esc(t)}</p>`;
  // border="1" además del estilo: si Gmail descarta algún estilo al pegar, los bordes quedan.
  const cuadro =
    `<table border="1" cellspacing="0" cellpadding="5" style="${ESTILO_TABLA}"><thead><tr>` +
    columnas.map((c) => `<th style="${ESTILO_TH}">${esc(c)}</th>`).join('') +
    '</tr></thead><tbody>' +
    datos.map((fila, n) => `<tr${n % 2 ? ` style="${FONDO_PAR}"` : ''}>` + fila.map((v, i) => td(columnas[i], v)).join('') + '</tr>').join('') +
    `<tr><td colspan="${columnas.length - 1}" style="${ESTILO_CELDA};text-align:right;font-weight:bold">Total</td>` +
    td('Importe', total, ';font-weight:bold') +
    '</tr></tbody></table>';
  const html =
    '<div style="font-family:Arial,sans-serif;font-size:13px">' +
    parrafo(saludo) +
    pedido.map(parrafo).join('') +
    cuadro +
    '<br>' +
    despues.map(parrafo).join('') +
    cierre.map(parrafo).join('') +
    '</div>';
  const texto = [
    saludo,
    '',
    ...pedido.flatMap((t) => [t, '']),
    columnas.join(' | '),
    ...datos.map((f) => f.join(' | ')),
    `Total: ${total}`,
    '',
    ...[...despues, ...cierre].flatMap((t) => [t, '']),
  ]
    .join('\n')
    .trimEnd();

  const asunto = ['Retenciones y percepciones que no figuran en ARCA', periodo, ctx.empresa].filter(Boolean).join(' · ');
  return { asunto, html, texto };
}

/** Copia sincrónica (con la tabla), el respaldo de `copiarConFormato`. */
export function copiarMail(m: Pick<MailArmado, 'html' | 'texto'>): boolean {
  const alCopiar = (ev: ClipboardEvent) => {
    ev.clipboardData?.setData('text/html', m.html);
    ev.clipboardData?.setData('text/plain', m.texto);
    ev.preventDefault();
  };
  // execCommand('copy') necesita algo seleccionado para disparar el evento.
  const apoyo = document.createElement('textarea');
  apoyo.value = m.texto;
  apoyo.setAttribute('readonly', '');
  apoyo.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.appendChild(apoyo);
  apoyo.select();
  document.addEventListener('copy', alCopiar);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.removeEventListener('copy', alCopiar);
    apoyo.remove();
  }
  return ok;
}

/**
 * Copia el mail con formato (`text/html` con la tabla y `text/plain`). Se espera a
 * que termine ANTES de abrir Gmail: si el navegador se abre primero, la app pierde
 * el foco y la copia falla.
 */
export async function copiarConFormato(m: Pick<MailArmado, 'html' | 'texto'>): Promise<boolean> {
  try {
    if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([m.html], { type: 'text/html' }),
          'text/plain': new Blob([m.texto], { type: 'text/plain' }),
        }),
      ]);
      return true;
    }
  } catch {
    // Sin permiso o sin foco: se prueba la copia sincrónica.
  }
  return copiarMail(m);
}

/**
 * «Abrir en Gmail»: copia el mail con la tabla y recién después abre el compose
 * (cuenta, destinatario y asunto). Devuelve el aviso para mostrar.
 *
 * `pegar`: con el backend en esta PC aprieta Ctrl+V cuando Gmail queda adelante.
 * Solo con destinatario: sin él, Gmail deja el cursor en «Para» y se pegaría ahí.
 */
export async function abrirEnGmail(
  m: MailArmado,
  dest: { para: string; cuenta?: string | null },
  pegar?: () => Promise<unknown>,
): Promise<{ texto: string; tipo: 'ok' | 'error' }> {
  const base = { cuenta: dest.cuenta, para: dest.para, asunto: m.asunto };
  if (await copiarConFormato(m)) {
    let solo = false;
    if (pegar && dest.para) {
      try {
        await pegar();
        solo = true;
      } catch {
        // Sin backend local: queda el Ctrl+V a mano.
      }
    }
    window.open(urlComposeGmail(base), '_blank', 'noopener,noreferrer');
    return {
      tipo: 'ok',
      texto: solo
        ? 'Correo con tabla copiado: se pega solo en Gmail en unos segundos (no cambies de ventana).'
        : 'Correo con tabla copiado al portapapeles. Presioná Ctrl + V en Gmail.',
    };
  }
  // Sin portapapeles: el texto plano en la URL (sin bordes, pero completo), si entra.
  const conTexto = m.texto.length <= MAX_CUERPO_URL;
  window.open(urlComposeGmail(conTexto ? { ...base, cuerpo: m.texto } : base), '_blank', 'noopener,noreferrer');
  return {
    tipo: 'error',
    texto: conTexto ? 'No se pudo copiar la tabla: Gmail se abre con el texto del correo.' : 'No se pudo copiar el correo: Gmail se abre sin el texto.',
  };
}
