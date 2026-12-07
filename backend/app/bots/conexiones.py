"""
Las dos conexiones del proceso (una ventana de ARCA y una de Xubio por
servidor) y como se combinan para conciliar sin subir archivos.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import date, timedelta

from app.bots import misret
from app.bots.navegador_arca import ArcaDesconectado, ErrorArca, NavegadorArca
from app.bots.libro_mayor_xubio import ErrorPantallaXubio
from app.bots.navegador_xubio import ErrorXubio, NavegadorXubio, XubioDesconectado
from app.core.config import settings
from app.services.importador_arca import leer_arca
from app.services.cuentas_xubio import elegir_cuentas
from app.services.importador_mayor import (
    LecturaMayor,
    empresa_del_webreport,
    leer_mayor_desde_webreport,
    solo_cuentas,
    solo_cuentas_de,
)
from app.services.importador_mayor import unir as unir_mayores
from app.services.impuestos import impuesto_de_texto
from app.services.conciliador import SIMILITUD_RAZON_SOCIAL, _similitud
from app.services.tareas import ErrorDeConexion, _leer
from app.services.tools import OperacionCancelada, formatear_cuit, normalizar_cuit, nunca_cancelada

logger = logging.getLogger(__name__)

arca = NavegadorArca()
xubio = NavegadorXubio()


def cuenta_estudio() -> tuple[str, str] | None:
    """La cuenta de ARCA del estudio (EMPLEADO_CUIT / EMPLEADO_CLAVE de Render), la de Planes de pago."""
    cuit = "".join(ch for ch in settings.EMPLEADO_CUIT if ch.isdigit())
    clave = settings.EMPLEADO_CLAVE
    return (cuit, clave) if len(cuit) == 11 and clave else None


def conectar_arca_estudio() -> dict:
    """Conecta ARCA con la cuenta del estudio. ErrorArca si no está configurada."""
    cuenta = cuenta_estudio()
    if cuenta is None:
        raise ErrorArca("El servidor no tiene la cuenta de ARCA del estudio (EMPLEADO_CUIT y EMPLEADO_CLAVE en Render).")
    return arca.conectar(*cuenta)


# Los impuestos que se ofrecen cuando Mis Retenciones la consulta la PC (no hay
# formulario de ARCA a la vista): los mismos códigos que reconoce el cruce.
_DESCRIPCIONES_PC = {
    "217": "217 - Impuesto a las Ganancias", "767": "767 - IVA", "210": "210 - Ganancias (RG 830)",
    "216": "216 - IVA (SIRE)", "787": "787 - Ganancias 4ta categoría", "218": "218 - Ganancias beneficiarios del exterior",
    "219": "219 - Bienes Personales acciones y participaciones", "172": "172 - Transferencia de Inmuebles",
    "939": "939 - Impuesto PAIS",
}


def desde_pc() -> bool:
    """Mis Retenciones la consulta la PC del estudio (no la ventana de ARCA del servidor)."""
    from app.bots import contadorweb

    return contadorweb.mis_retenciones_desde_pc_disponible()


def _estado_arca_desde_pc(cuit: str = "", empresa: str = "") -> dict:
    cuenta = "".join(ch for ch in settings.EMPLEADO_CUIT if ch.isdigit()) or "20235102162"
    impuestos = [{"codigo": c, "descripcion": d, "tipos": [], "impuesto": impuesto_de_texto(c, d)}
                 for c, d in _DESCRIPCIONES_PC.items()]
    return {
        "estado": "conectado", "desde_pc": True, "cuenta_estudio": cuenta, "cuit": cuenta,
        "mensaje": "Mis Retenciones la consulta la PC del estudio con la cuenta del estudio (la de Planes de pago).",
        "descarga": None, "consultando": False, "renovando": False, "eventos": [], "ultima_actividad": None,
        "formulario": {"cuits": [cuit] if cuit else [], "denominaciones": {cuit: empresa} if cuit else {},
                       "impuestos": impuestos},
    }


def estado(cuit: str = "", empresa: str = "") -> dict:
    """
    Lo de cada bot, mas el impuesto de cada opcion de ARCA: con eso la
    pantalla dice que cuenta va a buscar el bot en Xubio. Con Mis Retenciones
    desde la PC, ARCA figura listo con la empresa elegida en ContadorWeb.
    """
    if desde_pc():
        return {"arca": _estado_arca_desde_pc(cuit, empresa), "xubio": xubio.estado()}
    estado_arca = arca.estado()
    cuenta = cuenta_estudio()
    # Solo la CUIT: la clave nunca sale del servidor.
    estado_arca["cuenta_estudio"] = cuenta[0] if cuenta else None
    if estado_arca.get("formulario"):
        estado_arca["formulario"] = {
            **estado_arca["formulario"],
            "impuestos": [
                {**i, "impuesto": impuesto_de_texto(i["codigo"], i["descripcion"])}
                for i in estado_arca["formulario"]["impuestos"]
            ],
        }
    return {"arca": estado_arca, "xubio": xubio.estado()}


def periodo_del_mayor(retenciones: list[dict], desde: date | None, hasta: date | None) -> tuple[date, date]:
    """
    Fechas para pedir el Libro Mayor: las que mando la pantalla o, si no, las
    de las retenciones de ARCA estiradas en la tolerancia del cruce (el asiento
    puede estar unos dias despues del certificado).
    """
    fechas = [r["fecha"] for r in retenciones if r.get("fecha")]
    margen = timedelta(days=settings.TOLERANCIA_DIAS)
    if desde is None:
        desde = (min(fechas) - margen) if fechas else date.today().replace(day=1)
    if hasta is None:
        hasta = (max(fechas) + margen) if fechas else date.today()
    return desde, hasta


def cargar_desde_conexiones(desde: date | None = None, hasta: date | None = None) -> tuple[list[dict], LecturaMayor]:
    """El archivo que exporto la persona en la ventana de ARCA + el mayor bajado por el bot de Xubio."""
    descarga = arca.ultima_descarga()
    if descarga is None or not descarga.ruta.exists():
        raise ErrorDeConexion(
            "Todavía no hay retenciones de ARCA: en Conexiones, abrí la ventana de ARCA y tocá «Exportar» en Mis Retenciones."
        )
    retenciones = _leer("Archivo de ARCA", leer_arca, str(descarga.ruta))

    desde, hasta = periodo_del_mayor(retenciones, desde, hasta)
    logger.info("Pidiendo el Libro Mayor a Xubio del %s al %s", desde, hasta)
    try:
        xml = xubio.libro_mayor(desde, hasta)
    except (XubioDesconectado, ErrorXubio) as e:
        raise ErrorDeConexion(str(e)) from e
    return retenciones, _leer("Libro Mayor de Xubio", leer_mayor_desde_webreport, xml)


# Pasos del flujo automatico, en el orden en que corren (la pantalla los dibuja).
PASO_XUBIO = "xubio"
PASO_ARCA = "arca"

Avance = Callable[[str, str], None]
Cancelada = Callable[[], bool]


def _frenar_si(cancelada: Cancelada) -> None:
    if cancelada():
        raise OperacionCancelada()


def traer_automatico(
    cuit_retenido: str,
    desde: date,
    hasta: date,
    impuestos: list[str] | None = None,
    tipo: str = "RetencionPercepcion",
    cuit_agente: str | None = None,
    avance: Avance = lambda paso, detalle: None,
    cancelada: Cancelada = nunca_cancelada,
    empresa: str = "",
) -> tuple[list[dict], LecturaMayor]:
    """
    Todo sin archivos, en el orden en que lo haria una persona:

    1. ARCA: Mis Retenciones con la CUIT, el periodo, el impuesto y el tipo.
    2. Xubio: el bot entra a Libro Mayor, pone las mismas fechas que eligio la
       persona y en «Cuenta» elige la del impuesto y el tipo de ARCA. Lo que
       muestra Xubio es lo que se cruza.
    """
    # Antes de pedirle nada a ARCA: el bot no cambia de empresa en Xubio.
    _exigir_empresa_xubio(empresa, cuit_retenido)
    if desde_pc():
        return _traer_desde_pc(cuit_retenido, desde, hasta, impuestos or [], tipo, cuit_agente, avance, cancelada, empresa)
    opciones = (arca.formulario() or {}).get("impuestos", [])
    impuestos = impuestos or misret.impuestos_a_consultar(opciones)
    if not impuestos:
        raise ErrorDeConexion("Elegí el impuesto a consultar en ARCA.")

    consulta = misret.ConsultaArca(
        cuit_retenido=cuit_retenido,
        impuestos=impuestos,
        desde=desde,
        hasta=hasta,
        tipo=tipo,
        cuit_agente=cuit_agente,
    )
    _frenar_si(cancelada)
    avance(PASO_ARCA, f"Consultando Mis Retenciones en ARCA del {desde:%d/%m/%Y} al {hasta:%d/%m/%Y}…")
    try:
        descarga = arca.consultar_y_esperar(consulta, lambda detalle: avance(PASO_ARCA, detalle), cancelada)
    except (ArcaDesconectado, misret.ErrorConsulta) as e:
        raise ErrorDeConexion(str(e)) from e
    retenciones = _leer("Retenciones de ARCA", leer_arca, str(descarga.ruta)) if descarga.filas else []

    descripciones = {o["codigo"]: o["descripcion"] for o in opciones}
    nombres = {impuesto_de_texto(c, descripciones.get(c)) for c in impuestos}
    _frenar_si(cancelada)
    return retenciones, libro_mayor_de_la_consulta(desde, hasta, nombres, tipo, avance, cancelada,
                                                   cuit_retenido=cuit_retenido)


def _traer_desde_pc(cuit_retenido: str, desde: date, hasta: date, impuestos: list[str], tipo: str,
                    cuit_agente: str | None, avance: Avance, cancelada: Cancelada, empresa: str) -> tuple[list[dict], LecturaMayor]:
    """Mis Retenciones por la PC del estudio (ContadorWeb → arca.contadorweb.ar → agente) y el mayor de Xubio."""
    import tempfile
    from pathlib import Path

    from app.bots import contadorweb

    _frenar_si(cancelada)
    avance(PASO_ARCA, f"Pidiendo Mis Retenciones a la PC del estudio del {desde:%d/%m/%Y} al {hasta:%d/%m/%Y}…")
    try:
        acuse = contadorweb.mis_retenciones_desde_pc(
            cuit_retenido, empresa, desde, hasta, impuestos, tipo, cuit_agente,
            avance=lambda detalle: avance(PASO_ARCA, detalle), cancelada=cancelada)
    except contadorweb.ErrorMisRetencionesPC as e:
        raise ErrorDeConexion(str(e)) from e
    retenciones: list[dict] = []
    if int(acuse.get("filas") or 0):
        with tempfile.TemporaryDirectory() as tmp:
            ruta = Path(tmp) / "mis_retenciones_pc.csv"
            ruta.write_text(str(acuse.get("csv") or ""), encoding="utf-8")
            retenciones = _leer("Retenciones de ARCA", leer_arca, str(ruta))
    opciones = acuse.get("impuestos") or []
    descripciones = {o.get("codigo"): o.get("descripcion") for o in opciones if isinstance(o, dict)}
    consultados = [str(c) for c in (acuse.get("consultados") or impuestos)]
    nombres = {impuesto_de_texto(c, descripciones.get(c) or _DESCRIPCIONES_PC.get(c)) for c in consultados} or {None}
    _frenar_si(cancelada)
    if not xubio.conectado:
        conectar_lo_que_falte()
        esperar_conexiones(avance, cancelada)
        _exigir_empresa_xubio(empresa, cuit_retenido)
    return retenciones, libro_mayor_de_la_consulta(desde, hasta, nombres, tipo, avance, cancelada,
                                                   cuit_retenido=cuit_retenido)


def libro_mayor_de_la_consulta(
    desde: date,
    hasta: date,
    impuestos: set[str | None],
    tipo: str,
    avance: Avance = lambda paso, detalle: None,
    cancelada: Cancelada = nunca_cancelada,
    cuit_retenido: str = "",
) -> LecturaMayor:
    """
    El Libro Mayor de Xubio de las cuentas que corresponden a la consulta de
    ARCA, recorriendo la pantalla. Si la pantalla no responde (cambio el
    diseño de Xubio, falta la direccion), se baja el reporte de todo el plan y
    se eligen las mismas cuentas por nombre: el cruce no se corta.
    Con `cuit_retenido`, si Xubio está abierto en otra empresa se corta con
    ErrorDeConexion (si no, todo ARCA quedaría como "falta en el mayor").
    """
    try:
        if None in impuestos:
            # Un impuesto que no se sabe a que cuenta va: el mayor entero.
            return _mayor_por_reporte(desde, hasta, avance, cuit_retenido)
        partes = []
        for impuesto in sorted(impuestos):
            _frenar_si(cancelada)
            leidos = xubio.libro_mayor_por_pantalla(
                desde, hasta, impuesto, tipo, lambda detalle: avance(PASO_XUBIO, detalle)
            )
            for cuenta, xml in leidos:
                _exigir_empresa(xml, cuit_retenido)
                partes.append(
                    _leer(
                        f"Libro Mayor de Xubio ({cuenta})",
                        lambda x, c=cuenta: leer_mayor_desde_webreport(x, vacio_ok=True, cuenta=c),
                        xml,
                    )
                )
        mayor = unir_mayores(partes)
        _exigir_periodo(mayor, desde, hasta)
        return mayor
    except ErrorPantallaXubio as e:
        logger.warning("Libro Mayor por pantalla: %s. Se usa el reporte.", e)
        _frenar_si(cancelada)
        avance(PASO_XUBIO, f"{e} Sigo con el reporte del Libro Mayor.")
        return cuenta_de_la_consulta(_mayor_por_reporte(desde, hasta, avance, cuit_retenido), impuestos, tipo)
    except (XubioDesconectado, ErrorXubio) as e:
        raise ErrorDeConexion(str(e)) from e


def _exigir_periodo(mayor: LecturaMayor, desde: date, hasta: date) -> None:
    """Un asiento fuera de las fechas pedidas: la pantalla no tomo el filtro."""
    fechas = [m["fecha"] for m in mayor.retenciones + mayor.aplicaciones if m.get("fecha")]
    if fechas and (min(fechas) < desde or max(fechas) > hasta):
        raise ErrorPantallaXubio(
            f"Xubio devolvió asientos del {min(fechas):%d/%m/%Y} al {max(fechas):%d/%m/%Y}, "
            f"fuera del período pedido."
        )


def _exigir_empresa_xubio(empresa: str, cuit_retenido: str) -> None:
    """
    Si la ventana de Xubio está en otra empresa que la que se va a conciliar,
    se corta en el acto, sin consultar ARCA: el bot no cambia de empresa solo
    ni concilia con la que haya quedado abierta. Por nombre (la ventana no
    muestra la CUIT); al leer el reporte se vuelve a controlar por CUIT.
    """
    if not empresa.strip() or not xubio.conectado:
        return
    try:
        activa = xubio.empresa_actual()
    except (XubioDesconectado, ErrorXubio):
        return  # se ve al pedir el Libro Mayor
    if activa and _similitud(activa, empresa) < SIMILITUD_RAZON_SOCIAL:
        cuit = f" (CUIT {formatear_cuit(cuit_retenido)})" if cuit_retenido else ""
        raise ErrorDeConexion(
            f"Xubio está abierto en {activa}, no en {empresa}{cuit}. El bot no cambia de empresa: "
            f"elegí {empresa} en la ventana de Xubio y volvé a conciliar."
        )


def _exigir_empresa(xml: str, cuit_retenido: str) -> None:
    """El reporte de Xubio es de otra empresa que la CUIT consultada en ARCA: se corta con un aviso claro."""
    esperada = normalizar_cuit(cuit_retenido)
    empresa = empresa_del_webreport(xml) if esperada else None
    if empresa is None or empresa[0] == esperada:
        return
    cuit, nombre = empresa
    raise ErrorDeConexion(
        f"Xubio está abierto en {nombre or 'otra empresa'} (CUIT {formatear_cuit(cuit)}), no en la CUIT "
        f"{formatear_cuit(esperada)} que se consultó en ARCA. Cambiá de empresa en la ventana de Xubio "
        "(o elegí ese contribuyente) y volvé a conciliar."
    )


def _mayor_por_reporte(desde: date, hasta: date, avance: Avance, cuit_retenido: str = "") -> LecturaMayor:
    avance(PASO_XUBIO, f"Bajando el Libro Mayor de Xubio del {desde:%d/%m/%Y} al {hasta:%d/%m/%Y}…")
    try:
        xml = xubio.libro_mayor(desde, hasta)
    except (XubioDesconectado, ErrorXubio) as e:
        raise ErrorDeConexion(str(e)) from e
    _exigir_empresa(xml, cuit_retenido)
    # Un mes sin retenciones en el mayor no corta el flujo: lo que informe ARCA
    # queda como "falta en el mayor".
    return _leer("Libro Mayor de Xubio", lambda x: leer_mayor_desde_webreport(x, vacio_ok=True), xml)


def cuenta_de_la_consulta(mayor: LecturaMayor, impuestos: set[str | None], tipo: str) -> LecturaMayor:
    """
    Del mayor de todo el plan, las cuentas que se habrian elegido en «Cuenta»:
    las del impuesto y el tipo de ARCA entre las que tiene la empresa. Si no
    hay ninguna con ese nombre, todas las de retenciones del impuesto; con un
    impuesto desconocido, el mayor entero.
    """
    if None in impuestos:
        return mayor
    nombres = [m["cuenta"] for m in mayor.retenciones + mayor.aplicaciones if m.get("cuenta")]
    elegidas = [c for impuesto in sorted(impuestos) for c in elegir_cuentas(nombres, impuesto, tipo)]
    if elegidas:
        filtrado, afuera = solo_cuentas(mayor, elegidas)
        logger.info("Mayor: cuentas %s (%d asientos de otras cuentas quedan fuera)", elegidas, afuera)
        return filtrado
    filtrado, afuera = solo_cuentas_de(mayor, impuestos)
    if afuera:
        logger.info("Mayor: %d asientos de otras cuentas de retenciones quedan fuera (%s)", afuera, sorted(impuestos))
    return filtrado


# Cuánto se espera a que los bots terminen de entrar cuando «Traer y conciliar»
# los conectó solos (ARCA tarda en llegar al formulario de Mis Retenciones).
ESPERA_CONEXION_S = 4 * 60


def conectar_lo_que_falte() -> list[str]:
    """
    Antes de «Traer y conciliar»: conecta solo lo que se puede conectar sin la
    persona (ARCA con la cuenta del estudio, Xubio con la sesión de ContadorWeb).
    Devuelve lo que puso a conectar. ErrorDeConexion si falta algo que no se
    puede conectar solo.
    """
    from app.bots import contadorweb

    arrancados = []
    if not desde_pc() and (arca.estado()["estado"] != "conectado" or not arca.formulario()):
        if arca.estado()["estado"] == "desconectado":
            if cuenta_estudio() is None:
                raise ErrorDeConexion("ARCA no está conectado: conectalo en Conexiones.")
            conectar_arca_estudio()
        arrancados.append(PASO_ARCA)
    if not xubio.conectado:
        if xubio.estado()["estado"] == "desconectado":
            if not contadorweb.sesion_xubio_disponible() and not xubio.estado()["cuenta_env"]:
                raise ErrorDeConexion("Xubio no está conectado: conectalo en Conexiones.")
            xubio.conectar()
        arrancados.append(PASO_XUBIO)
    return arrancados


def esperar_conexiones(avance: Avance, cancelada: Cancelada, espera_s: float = ESPERA_CONEXION_S,
                       dormir: Callable[[float], None] | None = None) -> None:
    """Espera a que ARCA llegue al formulario y Xubio quede conectado (lo que puso a conectar conectar_lo_que_falte)."""
    import time

    dormir = dormir or time.sleep
    limite = time.monotonic() + espera_s
    while True:
        _frenar_si(cancelada)
        estado_arca = _estado_arca_desde_pc() if desde_pc() else arca.estado()
        listo_arca = desde_pc() or (estado_arca["estado"] == "conectado" and bool(arca.formulario()))
        listo_xubio = xubio.conectado
        if listo_arca and listo_xubio:
            return
        if estado_arca["estado"] == "desconectado":
            raise ErrorDeConexion(estado_arca.get("mensaje") or "No se pudo entrar a ARCA.")
        if xubio.estado()["estado"] == "desconectado":
            raise ErrorDeConexion(xubio.estado().get("mensaje") or "No se pudo entrar a Xubio.")
        if time.monotonic() > limite:
            falta = "ARCA" if not listo_arca else "Xubio"
            raise ErrorDeConexion(f"{falta} no terminó de conectarse a tiempo: revisalo en Conexiones y volvé a probar.")
        if not listo_arca:
            avance(PASO_ARCA, estado_arca.get("mensaje") or "Entrando a ARCA con la cuenta del estudio…")
        else:
            avance(PASO_XUBIO, xubio.estado().get("mensaje") or "Entrando a Xubio con la sesión de ContadorWeb…")
        dormir(2)
