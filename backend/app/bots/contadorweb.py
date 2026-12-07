"""
Lo que el módulo le pide a ContadorWeb, servidor a servidor.

Hoy: la sesión de Xubio de Conciliación bancaria (la que ContadorWeb renueva
sola con la cuenta del estudio y su doble control). Con ella el bot de Xubio
entra sin mail, contraseña ni captcha, igual que Planes de pago.

Cada pedido lleva un pase firmado con RETENCIONES_MODULO_SECRETO, de un solo uso
y de 2 minutos, con «proposito»: así ContadorWeb sabe para qué es y el pase no
sirve para entrar al módulo (canjear_pase rechaza los que tienen «proposito»).

    POST {CONTADORWEB_API_URL}/api/retenciones/sesion_xubio  {"pase"} -> {"cookies": [...]}
"""

from __future__ import annotations

import logging
import secrets
import time
from typing import Any, Callable

import httpx

from app.core.config import settings
from app.core.usuarios import firmar, secreto

logger = logging.getLogger(__name__)

PROPOSITO_XUBIO = "sesion_xubio"
PROPOSITO_MISRET = "mis_retenciones"
VIDA_PASE_S = 120


class SinSesionContadorWeb(RuntimeError):
    """ContadorWeb no prestó la sesión (sin sesión todavía, no contesta, o falta configurar)."""


def sesion_xubio_disponible() -> bool:
    """El bot de Xubio entra con la sesión de ContadorWeb (no con mail y contraseña)."""
    return bool(settings.XUBIO_DE_CONTADORWEB and secreto() and settings.CONTADORWEB_API_URL.strip())


def pase(proposito: str, **datos: Any) -> str:
    clave = secreto()
    if clave is None:
        raise SinSesionContadorWeb("Falta RETENCIONES_MODULO_SECRETO: el módulo no está conectado a ContadorWeb.")
    return firmar({**datos, "proposito": proposito, "exp": int(time.time()) + VIDA_PASE_S,
                   "id": secrets.token_urlsafe(16)}, clave)


def cookies_xubio(cliente: Any = None) -> list[dict[str, Any]]:
    """Las cookies de xubio.com de la sesión de ContadorWeb. SinSesionContadorWeb si no las da."""
    url = settings.CONTADORWEB_API_URL.rstrip("/") + "/api/retenciones/sesion_xubio"
    try:
        if cliente is None:
            with httpx.Client(timeout=60) as c:
                r = c.post(url, json={"pase": pase(PROPOSITO_XUBIO)})
        else:
            r = cliente.post(url, json={"pase": pase(PROPOSITO_XUBIO)})
    except httpx.HTTPError as error:
        logger.warning("ContadorWeb no contestó la sesión de Xubio: %s", error)
        raise SinSesionContadorWeb("No se pudo hablar con ContadorWeb para entrar a Xubio. Probá de nuevo en un rato.") from error
    try:
        datos = r.json()
    except ValueError:
        datos = {}
    if r.status_code >= 400:
        detalle = datos.get("detail") if isinstance(datos, dict) else None
        raise SinSesionContadorWeb(str(detalle or f"ContadorWeb respondió {r.status_code} al pedir la sesión de Xubio."))
    cookies = datos.get("cookies") if isinstance(datos, dict) else None
    validas = [c for c in cookies if isinstance(c, dict) and c.get("name")] if isinstance(cookies, list) else []
    if not validas:
        raise SinSesionContadorWeb("ContadorWeb no tiene sesión de Xubio: entrá a Xubio desde Conciliación bancaria.")
    return validas


# ------------------------------------------------------------------ Mis Retenciones desde la PC del estudio


class ErrorMisRetencionesPC(RuntimeError):
    """La PC no pudo consultar Mis Retenciones (o no contestó a tiempo). El mensaje es para la pantalla."""


def mis_retenciones_desde_pc_disponible() -> bool:
    return bool(settings.ARCA_DESDE_PC and secreto() and settings.CONTADORWEB_API_URL.strip())


def _post(cliente: Any, ruta: str, cuerpo: dict) -> dict:
    url = settings.CONTADORWEB_API_URL.rstrip("/") + ruta
    try:
        r = cliente.post(url, json=cuerpo)
    except httpx.HTTPError as error:
        raise ErrorMisRetencionesPC("No se pudo hablar con ContadorWeb para pedir Mis Retenciones a la PC.") from error
    try:
        datos = r.json()
    except ValueError:
        datos = {}
    if r.status_code >= 400:
        detalle = datos.get("detail") if isinstance(datos, dict) else None
        raise ErrorMisRetencionesPC(str(detalle or f"ContadorWeb respondió {r.status_code} al pedir Mis Retenciones."))
    return datos if isinstance(datos, dict) else {}


def mis_retenciones_desde_pc(cuit: str, empresa: str, desde: Any, hasta: Any, impuestos: list[str], tipo: str,
                             cuit_agente: str | None, avance: Callable[[str], None] = lambda m: None,
                             cancelada: Callable[[], bool] = lambda: False, cliente: Any = None,
                             dormir: Callable[[float], None] = time.sleep, espera_s: float | None = None) -> dict:
    """
    Pide a la PC del estudio (vía ContadorWeb y arca.contadorweb.ar) la consulta de Mis Retenciones y
    espera la respuesta: {"csv", "filas", "impuestos", "consultados", "denominacion"}.
    """
    from app.services.tools import OperacionCancelada

    espera_s = settings.ESPERA_PC_S if espera_s is None else espera_s
    propio = cliente is None
    cliente = cliente or httpx.Client(timeout=60)
    try:
        def firmado() -> str:
            return pase(PROPOSITO_MISRET, cuit=cuit, empresa=empresa)

        pedido = _post(cliente, "/api/retenciones/arca/pedir", {
            "pase": firmado(), "desde": str(desde), "hasta": str(hasta), "impuestos": list(impuestos or []),
            "tipo": tipo, "cuit_agente": cuit_agente or None})
        id_ = str(pedido.get("id") or "")
        if not id_:
            raise ErrorMisRetencionesPC("ContadorWeb no devolvió el pedido de Mis Retenciones.")
        limite = time.monotonic() + espera_s
        while True:
            if cancelada():
                raise OperacionCancelada()
            estado = _post(cliente, "/api/retenciones/arca/estado", {"pase": firmado(), "id": id_})
            if estado.get("estado") == "ok":
                return estado.get("acuse") or {}
            if estado.get("estado") == "error":
                raise ErrorMisRetencionesPC(estado.get("error") or "La PC del estudio no pudo consultar Mis Retenciones.")
            if time.monotonic() > limite:
                raise ErrorMisRetencionesPC(
                    "La PC del estudio no contestó a tiempo: revisá que esté prendida con el agente de Planes de pago "
                    "(queda pedido y se hace cuando se prenda).")
            if estado.get("estado") == "tomado":
                avance("La PC del estudio está consultando Mis Retenciones en ARCA con la cuenta del estudio…")
            elif not estado.get("pc_en_linea"):
                avance("La PC del estudio está apagada o sin el agente de Planes de pago: queda pedido y se hace al prenderla…")
            else:
                adelante = int(estado.get("adelante") or 0)
                avance("Esperando a la PC del estudio" + (f" ({adelante} pedido(s) antes)…" if adelante else "…"))
            dormir(5)
    finally:
        if propio:
            cliente.close()
