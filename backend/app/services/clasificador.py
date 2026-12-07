"""
Clasificador de excepciones: el «por qué» de cada partida que no concilió sola
y qué conviene hacer con ella.

El paso 1 (cruce exacto por CUIT, comprobante e importe) es el de
`conciliador.py`; lo que llega acá son las partidas del lote que ya armó
`partidas.armar`. Cada excepción pasa por una cascada de reglas, en orden de
prioridad, y la primera que aplica da el diagnóstico:

1. Está en el Mayor y no en ARCA (N02):
   a. otro asiento igual (misma CUIT, ±$0,05, ±2 días)  -> duplicado interno, ANULAR_INTERNO, ALTA
   b. ARCA la informa en el período de al lado           -> DIFERIR_PERIODO, ALTA
   c. ARCA la informa este período con otro impuesto     -> RECLASIFICAR_IMPUESTO, MEDIA
   d. hay un certificado adjunto a la fila               -> RECLAMAR_AGENTE, ALTA
   e. si no                                              -> RECLAMAR_AGENTE, BAJA
2. Está en ARCA y no en el Mayor (N01):
   a. el Mayor del período de al lado la tiene           -> DIFERIR_PERIODO, ALTA
   b. si no                                              -> GENERAR_ASIENTO, MEDIA
3. Mismo agente con otro importe (D01, o dos faltantes de la misma CUIT
   con el comprobante o la fecha cerca): hasta TOLERANCIA_AUTO_CONCILIAR
   AUTO_CONCILIAR (ALTA); más, REVISAR_MANUAL (MEDIA).
4. Sin par por CUIT, pero del otro lado hay una fila abierta con el mismo
   importe y la misma fecha con otra CUIT -> REVISAR_MANUAL, MEDIA. Los pares
   que el cruce armó solo por importe y fecha (P01) son este caso ya
   emparejado: se aceptan con un clic, pero con confianza MEDIA.

Sin CUIT en el asiento (Xubio casi nunca la trae) el agente es el mismo si la
razón social se parece, con el criterio del cruce.

El diagnóstico se calcula al pedir el lote (no se guarda): así acompaña las
correcciones y los lotes de los períodos vecinos sin migrar nada.
"""

from collections.abc import Iterable
from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel

from app.core.config import settings
from app.services import partidas as P
from app.services.conciliador import SIMILITUD_RAZON_SOCIAL, _similitud
from app.services.normalizacion import normalizar_comprobante
from app.services.tools import parse_fecha

Accion = Literal["AUTO_CONCILIAR", "DIFERIR_PERIODO", "ANULAR_INTERNO", "RECLASIFICAR_IMPUESTO",
                 "GENERAR_ASIENTO", "RECLAMAR_AGENTE", "REVISAR_MANUAL"]
Confianza = Literal["ALTA", "MEDIA", "BAJA"]
ACCIONES: tuple[str, ...] = Accion.__args__
CONFIANZAS: tuple[str, ...] = Confianza.__args__

DUPLICADO_IMPORTE = Decimal("0.05")
DUPLICADO_DIAS = 2
ADYACENTE_IMPORTE = Decimal("1.00")
# Regla 3 sin el comprobante (solo la fecha cerca): importes que pueden ser la misma retención.
DIFERENCIA_RELATIVA = Decimal("0.10")
# Los pares ya emparejados que no se aceptan solos.
_FLAGS_DUDOSOS = {"DUP", "CUIT_INV", "FUERA_PER"}


class Diagnostico(BaseModel):
    """Lo que la API agrega a cada partida que no concilió sola."""
    motivo_detectado: str
    accion_sugerida: Accion
    confianza: Confianza
    detalle_diagnostico: str
    # La otra fila que explica el diagnóstico (el asiento original de un duplicado…), si es de este lote.
    referencia: str | None = None


CAMPOS = tuple(Diagnostico.model_fields)


def tolerancia_auto_conciliar() -> Decimal:
    return Decimal(str(settings.TOLERANCIA_AUTO_CONCILIAR)).quantize(Decimal("0.01"))


def _cuit(p: dict) -> str:
    return "".join(c for c in str(p.get("cuit") or "") if c.isdigit())


def mismo_agente(p: dict, q: dict) -> bool:
    """
    Misma CUIT; si a un lado le falta (los asientos de Xubio casi nunca la
    traen), razón social parecida, con el mismo criterio que el cruce.
    """
    a, b = _cuit(p), _cuit(q)
    if a and b:
        return a == b
    return _similitud(p.get("razon_social") or "", q.get("razon_social") or "") >= SIMILITUD_RAZON_SOCIAL


def _imp(valor) -> Decimal | None:
    return None if valor in (None, "") else Decimal(str(valor))


def _arca(p: dict) -> Decimal | None:
    return _imp(p.get("importe_fisco"))


def _mayor(p: dict) -> Decimal | None:
    return _imp(p.get("importe_erp"))


def _fecha(valor) -> date | None:
    return valor if isinstance(valor, date) else parse_fecha(valor)


def _dias(a, b) -> int | None:
    fa, fb = _fecha(a), _fecha(b)
    return None if fa is None or fb is None else abs((fa - fb).days)


def _pesos(importe: Decimal) -> str:
    return "$ " + f"{importe:,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")


def _quien(p: dict) -> str:
    return p.get("razon_social") or p.get("cuit") or "el agente"


def _abierta(p: dict) -> bool:
    """Sin resolver: ni justificada, ni comentada, ni quitada."""
    return not (p.get("excluida") or p.get("justificacion") or (p.get("comentario") or "").strip())


def periodos_vecinos(periodo: str) -> tuple[str, str] | None:
    """'2026-06' -> ('2026-05', '2026-07')."""
    try:
        anio, mes = (int(x) for x in periodo.strip()[:7].split("-"))
    except ValueError:
        return None
    anterior = f"{anio - 1}-12" if mes == 1 else f"{anio}-{mes - 1:02d}"
    siguiente = f"{anio + 1}-01" if mes == 12 else f"{anio}-{mes + 1:02d}"
    return anterior, siguiente


def resolucion_segura(p: dict) -> dict | None:
    """
    Los cambios para aceptar sola una partida ya emparejada (AUTO_CONCILIAR de
    confianza alta), o None. Solo pares sin diferencia de importe o con una
    diferencia menor que la tolerancia; nunca CUIT distinta, duplicados ni
    fechas fuera del período, ni lo que ya tocó una persona.
    """
    if p["estado"] == P.CONCILIADO or not _abierta(p) or set(p.get("flags") or []) & _FLAGS_DUDOSOS:
        return None
    arca, mayor = _arca(p), _mayor(p)
    if arca is None or mayor is None:
        return None
    diferencia = abs(arca - mayor)
    if p["codigo"] in P.AUTO_ACEPTABLES and diferencia == 0:
        return {"justificacion": "aceptada", "comentario": P.AUTO_ACEPTABLES[p["codigo"]]}
    if p["codigo"] == "D01" and 0 < diferencia <= tolerancia_auto_conciliar() and p.get("importe_ajustado") is None:
        return {"justificacion": "aceptada", "importe_ajustado": p["importe_fisco"],
                "comentario": f"Diferencia menor (redondeo) de {_pesos(diferencia)}: se toma el importe de ARCA."}
    return None


def _diag(motivo: str, accion: str, confianza: str, detalle: str, referencia: str | None = None) -> dict:
    return Diagnostico(motivo_detectado=motivo, accion_sugerida=accion, confianza=confianza,
                       detalle_diagnostico=detalle, referencia=referencia).model_dump()


def _par(p: dict) -> dict:
    """Reglas 3 y 4 sobre una partida que ya tiene los dos lados."""
    arca, mayor = _arca(p), _mayor(p)
    diferencia = abs((arca or 0) - (mayor or 0))
    flags = set(p.get("flags") or [])
    if p["codigo"] == "P02":
        return _diag("Posible CUIT distinto / Grupo económico", "REVISAR_MANUAL", "MEDIA",
                     "Coinciden importe y fecha, pero la CUIT del asiento no es la que informa ARCA: "
                     "puede ser otra empresa del mismo grupo o un error de carga.")
    if p["codigo"] == "D01":
        # Sobre los datos de origen, no sobre lo que se corrigió: ya resuelta, el diagnóstico no cambia.
        if 0 < diferencia <= tolerancia_auto_conciliar() and not flags & _FLAGS_DUDOSOS:
            return _diag("Diferencia menor de importe", "AUTO_CONCILIAR", "ALTA",
                         f"Mismo agente; los importes difieren en {_pesos(diferencia)} (hasta "
                         f"{_pesos(tolerancia_auto_conciliar())} se toma el de ARCA).")
        return _diag("Diferencia de importe", "REVISAR_MANUAL", "MEDIA",
                     f"Mismo agente con {_pesos(diferencia)} de diferencia: mirá el certificado y el asiento.")
    if diferencia:
        return _diag("Emparejada a mano con diferencia", "REVISAR_MANUAL", "MEDIA",
                     f"La emparejó una persona y los importes difieren en {_pesos(diferencia)}.")
    if p["codigo"] == "P01":
        # El cruce los emparejó solo por importe y fecha: el nombre del asiento no se parece (regla 4).
        return _diag("Posible CUIT distinto / Grupo económico", "AUTO_CONCILIAR", "MEDIA",
                     "Coinciden importe y fecha, pero el asiento no trae la CUIT y el nombre no se parece al de ARCA: "
                     "confirmá que sea el mismo agente o una empresa del grupo antes de aceptarlo.")
    texto = {"P03": "Mismo agente e importe, con la fecha fuera de la tolerancia.",
             "P04": "Emparejada a mano, sin diferencia de importe."}.get(p["codigo"], "Par sin diferencia de importe.")
    if flags & _FLAGS_DUDOSOS:
        nombres = ", ".join(P.FLAGS[f].lower() for f in sorted(flags & _FLAGS_DUDOSOS))
        return _diag("Par con observaciones", "AUTO_CONCILIAR", "MEDIA", f"{texto} Antes de aceptarlo: {nombres}.")
    return _diag("Par sin diferencia de importe", "AUTO_CONCILIAR", "ALTA", texto)


class _Contexto:
    def __init__(self, partidas: list[dict], vecinas: Iterable[dict]):
        self.partidas = partidas
        self.vecinas = list(vecinas)
        self.tolerancia = settings.TOLERANCIA_DIAS

    def _otro_lado_abierto(self, p: dict, codigo: str) -> list[dict]:
        """Las faltantes del otro lado (sin par en el cruce) que no se quitaron: justificar una no cambia el diagnóstico de la otra."""
        return [q for q in self.partidas if q is not p and q["codigo"] == codigo and not q.get("excluida")]

    def duplicado(self, p: dict) -> dict | None:
        importe = _mayor(p)
        if importe is None:
            return None
        for q in self.partidas:
            if q is p or _mayor(q) is None or q.get("excluida") or not mismo_agente(p, q):
                continue
            dias = _dias(p.get("fecha_erp"), q.get("fecha_erp"))
            if abs(importe - _mayor(q)) > DUPLICADO_IMPORTE or dias is None or dias > DUPLICADO_DIAS:
                continue
            # Entre dos asientos sueltos, el duplicado es el segundo: el primero sigue su camino.
            if q["codigo"] == "N02" and q.get("orden", 0) > p.get("orden", 0):
                continue
            return q
        return None

    def en_vecino(self, p: dict, codigo: str, importe: Decimal) -> dict | None:
        campo = _arca if codigo == "N01" else _mayor
        return next((q for q in self.vecinas if q["codigo"] == codigo and campo(q) is not None
                     and abs(campo(q) - importe) <= ADYACENTE_IMPORTE and mismo_agente(p, q)), None)

    def otro_impuesto(self, p: dict, codigo: str, importe: Decimal) -> dict | None:
        campo = _arca if codigo == "N01" else _mayor
        return next((q for q in self._otro_lado_abierto(p, codigo)
                     if (q.get("impuesto") or "") != (p.get("impuesto") or "")
                     and abs(campo(q) - importe) <= ADYACENTE_IMPORTE and mismo_agente(p, q)), None)

    def mismo_agente_otro_importe(self, p: dict, codigo: str, importe: Decimal, fecha) -> dict | None:
        """
        Regla 3 entre dos faltantes: mismo agente y otro importe, con el mismo
        comprobante o, si no, la fecha cerca y el importe parecido (hasta 10%).
        """
        propio = normalizar_comprobante(p.get("certificado") or p.get("documento_erp"))
        campo, fecha_otro = (_arca, "fecha_fisco") if codigo == "N01" else (_mayor, "fecha_erp")
        for q in self._otro_lado_abierto(p, codigo):
            if campo(q) == importe or not mismo_agente(p, q):
                continue
            otro = normalizar_comprobante(q.get("certificado") or q.get("documento_erp"))
            dias = _dias(fecha, q.get(fecha_otro))
            if propio and otro and (propio in otro or otro in propio):
                return q
            parecidos = abs(campo(q) - importe) <= DIFERENCIA_RELATIVA * max(campo(q), importe)
            if parecidos and dias is not None and dias <= self.tolerancia:
                return q
        return None

    def otra_cuit(self, p: dict, codigo: str, importe: Decimal, fecha) -> dict | None:
        """Regla 4: del otro lado, abierta, mismo importe y misma fecha exactos de otro agente."""
        campo, fecha_otro = (_arca, "fecha_fisco") if codigo == "N01" else (_mayor, "fecha_erp")
        return next((q for q in self._otro_lado_abierto(p, codigo) if campo(q) == importe
                     and _dias(fecha, q.get(fecha_otro)) == 0 and not mismo_agente(p, q)), None)


def _falta_en_arca(p: dict, ctx: _Contexto) -> dict:
    importe = _mayor(p) or Decimal(0)
    if q := ctx.duplicado(p):
        return _diag("Duplicado interno", "ANULAR_INTERNO", "ALTA",
                     f"Hay otro asiento de {_quien(p)} por {_pesos(_mayor(q))} con {_dias(p.get('fecha_erp'), q.get('fecha_erp'))} "
                     "día(s) de diferencia: este está cargado dos veces. Anulalo en Xubio.", q["clave"])
    if q := ctx.en_vecino(p, "N01", importe):
        return _diag("Diferencia temporal", "DIFERIR_PERIODO", "ALTA",
                     f"ARCA la informa en {q['_periodo']} por {_pesos(_arca(q))} ({_quien(p)}): "
                     "se registró en otro período.")
    if "FUERA_PER" in (p.get("flags") or []):
        return _diag("Diferencia temporal", "DIFERIR_PERIODO", "MEDIA",
                     "El asiento tiene fecha de otro período: probablemente ARCA la informe ahí.")
    if q := ctx.otro_impuesto(p, "N01", importe):
        return _diag("Impuesto mal imputado", "RECLASIFICAR_IMPUESTO", "MEDIA",
                     f"ARCA informa {_pesos(_arca(q))} de {_quien(p)} como {q.get('impuesto') or 'otro impuesto'}; "
                     f"en el Mayor está como {p.get('impuesto') or 'otro impuesto'}. Reclasificá la cuenta.", q["clave"])
    if q := ctx.mismo_agente_otro_importe(p, "N01", importe, p.get("fecha_erp")):
        return _diag("Diferencia de importe", "REVISAR_MANUAL", "MEDIA",
                     f"ARCA informa {_pesos(_arca(q))} del mismo agente y el asiento dice {_pesos(importe)}: "
                     "emparejalas a mano si son la misma retención.", q["clave"])
    if p.get("adjuntos"):
        return _diag("Falta en ARCA con certificado", "RECLAMAR_AGENTE", "ALTA",
                     f"Hay un certificado adjunto: reclamale a {_quien(p)} que la declare en ARCA.")
    if q := ctx.otra_cuit(p, "N01", importe, p.get("fecha_erp")):
        return _diag("Posible CUIT distinto / Grupo económico", "REVISAR_MANUAL", "MEDIA",
                     f"ARCA informa el mismo importe y la misma fecha con la CUIT {q.get('cuit')} ({q.get('razon_social') or 's/n'}).",
                     q["clave"])
    return _diag("Falta en ARCA y sin respaldo", "RECLAMAR_AGENTE", "BAJA",
                 f"El Mayor la registra y ARCA no: pedile el certificado a {_quien(p)} o revisá el asiento.")


def _falta_en_mayor(p: dict, ctx: _Contexto) -> dict:
    importe = _arca(p) or Decimal(0)
    if q := ctx.en_vecino(p, "N02", importe):
        return _diag("Diferencia temporal", "DIFERIR_PERIODO", "ALTA",
                     f"El Mayor de {q['_periodo']} tiene {_pesos(_mayor(q))} de {_quien(p)}: se registró en otro período.")
    if "FUERA_PER" in (p.get("flags") or []):
        return _diag("Diferencia temporal", "DIFERIR_PERIODO", "MEDIA",
                     "La retención tiene fecha de otro período.")
    if q := ctx.otro_impuesto(p, "N02", importe):
        return _diag("Impuesto mal imputado", "RECLASIFICAR_IMPUESTO", "MEDIA",
                     f"El Mayor tiene {_pesos(_mayor(q))} de {_quien(p)} como {q.get('impuesto') or 'otro impuesto'}; "
                     f"ARCA la informa como {p.get('impuesto') or 'otro impuesto'}. Reclasificá la cuenta.", q["clave"])
    if q := ctx.mismo_agente_otro_importe(p, "N02", importe, p.get("fecha_fisco")):
        return _diag("Diferencia de importe", "REVISAR_MANUAL", "MEDIA",
                     f"El Mayor tiene {_pesos(_mayor(q))} del mismo agente y ARCA informa {_pesos(importe)}: "
                     "emparejalas a mano si son la misma retención.", q["clave"])
    if q := ctx.otra_cuit(p, "N02", importe, p.get("fecha_fisco")):
        return _diag("Posible CUIT distinto / Grupo económico", "REVISAR_MANUAL", "MEDIA",
                     f"El Mayor tiene el mismo importe y la misma fecha con la CUIT {q.get('cuit') or 'sin CUIT'} "
                     f"({q.get('razon_social') or 's/n'}).", q["clave"])
    return _diag("Falta en el Mayor", "GENERAR_ASIENTO", "MEDIA",
                 f"ARCA informa {_pesos(importe)} de {_quien(p)} que no está en el Libro Mayor: cargá el asiento en Xubio.")


def clasificar(partidas: list[dict], vecinas: Iterable[dict] = ()) -> dict[str, dict]:
    """
    {clave: diagnóstico} de las partidas que no concilian solas. `vecinas`: las
    faltantes (N01/N02) de los lotes de los períodos de al lado, con `_periodo`.
    """
    ctx = _Contexto(partidas, vecinas)
    diagnosticos = {}
    for p in partidas:
        if p["estado"] == P.CONCILIADO:
            continue
        if p["codigo"] == "N02":
            diagnosticos[p["clave"]] = _falta_en_arca(p, ctx)
        elif p["codigo"] == "N01":
            diagnosticos[p["clave"]] = _falta_en_mayor(p, ctx)
        else:
            diagnosticos[p["clave"]] = _par(p)
    return diagnosticos


def _monto(importe: Decimal | None) -> str:
    return str((importe or Decimal(0)).quantize(Decimal("0.01")))


def cambios(p: dict, d: dict) -> dict | None:
    """
    La solución completa de la partida según lo que se sabe de ella: razón,
    importe ajustado (lo que debería decir el Mayor) y comentario. Siempre da
    una; la persona la puede cambiar. Cuando los datos no alcanzan para estar
    seguros, se toma lo que informa ARCA, que es lo oficial.
    """
    accion, detalle = d["accion_sugerida"], d["detalle_diagnostico"]
    nota = f"{d['motivo_detectado']}: {detalle}"
    arca, mayor = _monto(_arca(p)), _monto(_mayor(p))
    # En el Mayor sobra (N02) o falta (N01) el asiento: lo que debería decir es 0 o lo de ARCA.
    segun_arca = "0.00" if p["codigo"] == "N02" else arca
    if accion == "AUTO_CONCILIAR":
        if segura := resolucion_segura({**p, "flags": []}):
            return {**segura, "importe_ajustado": segura.get("importe_ajustado") or arca}
        return {"justificacion": "aceptada" if arca == mayor else "ajuste", "importe_ajustado": arca, "comentario": nota}
    if accion == "DIFERIR_PERIODO":
        # Se registra en otro período: acá el Mayor queda como está.
        return {"justificacion": "temporal", "importe_ajustado": mayor, "comentario": nota}
    if accion == "ANULAR_INTERNO":
        return {"excluida": 1, "justificacion": "error_carga", "importe_ajustado": "0.00", "comentario": nota}
    if accion == "RECLASIFICAR_IMPUESTO":
        return {"justificacion": "error_carga", "importe_ajustado": segun_arca, "comentario": nota}
    if accion == "GENERAR_ASIENTO":
        return {"justificacion": "ajuste", "importe_ajustado": arca, "comentario": nota}
    if accion == "RECLAMAR_AGENTE":
        # El Mayor está bien: falta que el agente la declare.
        return {"justificacion": "aceptada", "importe_ajustado": mayor, "comentario": nota}
    if accion == "REVISAR_MANUAL":
        if p["codigo"] in ("N01", "N02"):
            return {"justificacion": "error_carga", "importe_ajustado": segun_arca,
                    "comentario": f"{nota} Se toma lo que informa ARCA."}
        return {"justificacion": "ajuste" if arca != mayor else "error_carga", "importe_ajustado": arca,
                "comentario": f"{nota} Se toma el importe de ARCA."}
    return None