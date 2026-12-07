"""Clasificador de excepciones: una prueba por regla de la cascada, y las acciones desde la API."""

import pytest

from app.core.db import transaccion
from app.services import clasificador as C
from app.services import lotes
from app.services import partidas as P
from tests.test_api import _subir, cliente
from tests.test_lotes import ANA, _lote, datos_temporales  # noqa: F401 (base de datos temporal por prueba)


def _p(clave: str, codigo: str, **extra) -> dict:
    base = {"clave": clave, "codigo": codigo, "estado": {"N01": P.NO_EN_ERP, "N02": P.NO_EN_FISCO, "D01": P.DIFERENCIA,
                                                          "": P.CONCILIADO}.get(codigo, P.PENDIENTE),
            "cuit": "30-71234567-8", "razon_social": "PROVEEDOR SRL", "impuesto": "IVA", "certificado": "",
            "documento_erp": "", "fecha_fisco": None, "fecha_erp": None, "importe_fisco": None, "importe_erp": None,
            "flags": [], "justificacion": "", "comentario": "", "excluida": 0, "importe_ajustado": None, "adjuntos": 0,
            "orden": 1}
    return {**base, **extra}


def _mayor(clave, importe, fecha="2026-10-10", **extra):
    return _p(clave, "N02", importe_erp=importe, fecha_erp=fecha, **extra)


def _arca(clave, importe, fecha="2026-10-10", **extra):
    return _p(clave, "N01", importe_fisco=importe, fecha_fisco=fecha, **extra)


def _diag(partidas, vecinas=()):
    return C.clasificar(partidas, vecinas)


def test_conciliadas_no_tienen_diagnostico():
    assert _diag([_p("a", "", importe_fisco="10.00", importe_erp="10.00")]) == {}


def test_duplicado_interno_marca_solo_el_segundo():
    d = _diag([_mayor("a", "100.00", orden=1), _mayor("b", "100.03", "2026-10-12", orden=2)])
    assert (d["b"]["accion_sugerida"], d["b"]["confianza"], d["b"]["referencia"]) == ("ANULAR_INTERNO", "ALTA", "a")
    assert d["a"]["accion_sugerida"] != "ANULAR_INTERNO"


def test_duplicado_contra_un_asiento_conciliado():
    par = _p("par", "", importe_fisco="100.00", importe_erp="100.00", fecha_erp="2026-10-10")
    d = _diag([par, _mayor("b", "100.00", "2026-10-11", orden=2)])
    assert d["b"]["accion_sugerida"] == "ANULAR_INTERNO"


@pytest.mark.parametrize("importe,fecha", [("100.10", "2026-10-11"), ("100.00", "2026-10-14")])
def test_no_es_duplicado_fuera_de_las_tolerancias(importe, fecha):
    d = _diag([_mayor("a", "100.00", orden=1), _mayor("b", importe, fecha, orden=2)])
    assert d["b"]["accion_sugerida"] != "ANULAR_INTERNO"


def test_falta_en_arca_que_arca_informa_el_periodo_siguiente():
    vecina = {**_arca("x", "99.50"), "_periodo": "2026-11"}
    d = _diag([_mayor("a", "100.00")], [vecina])
    assert (d["a"]["accion_sugerida"], d["a"]["confianza"]) == ("DIFERIR_PERIODO", "ALTA")
    assert "2026-11" in d["a"]["detalle_diagnostico"]


def test_falta_en_arca_bajo_otro_impuesto():
    d = _diag([_mayor("a", "100.00", impuesto="IVA"), _arca("b", "100.40", "2026-10-20", impuesto="Ganancias")])
    assert (d["a"]["accion_sugerida"], d["a"]["confianza"], d["a"]["referencia"]) == ("RECLASIFICAR_IMPUESTO", "MEDIA", "b")
    assert d["b"]["accion_sugerida"] == "RECLASIFICAR_IMPUESTO"


def test_falta_en_arca_con_certificado_adjunto_y_sin_nada():
    assert _diag([_mayor("a", "100.00", adjuntos=1)])["a"]["confianza"] == "ALTA"
    sola = _diag([_mayor("a", "100.00")])["a"]
    assert (sola["motivo_detectado"], sola["accion_sugerida"], sola["confianza"]) == (
        "Falta en ARCA y sin respaldo", "RECLAMAR_AGENTE", "BAJA")


def test_falta_en_el_mayor_que_esta_en_el_mayor_del_periodo_anterior():
    vecina = {**_mayor("x", "100.00"), "_periodo": "2026-09"}
    d = _diag([_arca("a", "100.00")], [vecina])
    assert (d["a"]["accion_sugerida"], d["a"]["confianza"]) == ("DIFERIR_PERIODO", "ALTA")
    sola = _diag([_arca("a", "100.00")])["a"]
    assert (sola["motivo_detectado"], sola["accion_sugerida"], sola["confianza"]) == (
        "Falta en el Mayor", "GENERAR_ASIENTO", "MEDIA")


def test_vecina_de_otro_agente_no_cuenta():
    vecina = {**_mayor("x", "100.00", cuit="20-12345678-9"), "_periodo": "2026-09"}
    assert _diag([_arca("a", "100.00")], [vecina])["a"]["accion_sugerida"] == "GENERAR_ASIENTO"


def test_diferencia_de_importe_hasta_la_tolerancia(monkeypatch):
    chica = _p("a", "D01", importe_fisco="100.00", importe_erp="96.00")
    grande = _p("b", "D01", importe_fisco="100.00", importe_erp="90.00")
    d = _diag([chica, grande])
    assert (d["a"]["accion_sugerida"], d["a"]["confianza"]) == ("AUTO_CONCILIAR", "ALTA")
    assert (d["b"]["accion_sugerida"], d["b"]["confianza"]) == ("REVISAR_MANUAL", "MEDIA")
    # Configurable.
    monkeypatch.setattr(C.settings, "TOLERANCIA_AUTO_CONCILIAR", 3.0)
    assert _diag([chica])["a"]["accion_sugerida"] == "REVISAR_MANUAL"


def test_dos_faltantes_del_mismo_agente_con_otro_importe():
    d = _diag([_arca("a", "100.00", "2026-10-10"), _mayor("b", "108.00", "2026-10-12")])
    assert (d["a"]["motivo_detectado"], d["a"]["accion_sugerida"]) == ("Diferencia de importe", "REVISAR_MANUAL")
    # Sin el comprobante, importes muy distintos son otra retención.
    assert _diag([_arca("a", "8300.75"), _mayor("b", "1500.00")])["a"]["accion_sugerida"] == "GENERAR_ASIENTO"
    # Con el mismo comprobante, aunque difieran mucho.
    d = _diag([_arca("a", "8300.75", certificado="0001-00077777"), _mayor("b", "1500.00", documento_erp="REC 77777")])
    assert d["a"]["motivo_detectado"] == "Diferencia de importe"


def test_mismo_importe_y_fecha_con_otra_cuit():
    d = _diag([_arca("a", "555.55", "2026-10-03"), _mayor("b", "555.55", "2026-10-03", cuit="30-50000000-1")])
    assert d["a"]["motivo_detectado"] == "Posible CUIT distinto / Grupo económico"
    assert (d["a"]["accion_sugerida"], d["a"]["confianza"]) == ("REVISAR_MANUAL", "MEDIA")


def test_par_con_cuit_distinta_y_par_dudoso():
    assert _diag([_p("a", "P02", importe_fisco="1.00", importe_erp="1.00")])["a"]["accion_sugerida"] == "REVISAR_MANUAL"
    dudoso = _diag([_p("a", "P03", importe_fisco="1.00", importe_erp="1.00", flags=["CUIT_INV"])])["a"]
    assert (dudoso["accion_sugerida"], dudoso["confianza"]) == ("AUTO_CONCILIAR", "MEDIA")


def test_cambios_de_cada_accion():
    p = _arca("a", "100.00")
    asiento = C.cambios(p, C.clasificar([p])["a"])
    assert (asiento["justificacion"], asiento["importe_ajustado"]) == ("ajuste", "100.00")
    dup = _mayor("b", "100.00", orden=2)
    anular = C.cambios(dup, C.clasificar([_mayor("x", "100.00"), dup])["b"])
    assert anular["excluida"] == 1 and anular["comentario"] and anular["justificacion"] == "error_carga"
    # Aunque pida revisión, la app da una solución con los datos: el importe de ARCA.
    revisar = _p("c", "D01", importe_fisco="100.00", importe_erp="50.00")
    solucion = C.cambios(revisar, C.clasificar([revisar])["c"])
    assert (solucion["justificacion"], solucion["importe_ajustado"]) == ("ajuste", "100.00")
    # Un par sin diferencia también queda con el importe a la vista.
    par = _p("d", "P03", importe_fisco="80.00", importe_erp="80.00")
    aceptado = C.cambios(par, C.clasificar([par])["d"])
    assert (aceptado["justificacion"], aceptado["importe_ajustado"]) == ("aceptada", "80.00")


def test_dos_faltantes_del_mismo_agente_dejan_el_mayor_como_dice_arca():
    falta_mayor = _arca("a", "100.00")
    sobra_mayor = _mayor("b", "95.00")
    diagnosticos = C.clasificar([falta_mayor, sobra_mayor])
    a, b = C.cambios(falta_mayor, diagnosticos["a"]), C.cambios(sobra_mayor, diagnosticos["b"])
    assert (a["importe_ajustado"], b["importe_ajustado"]) == ("100.00", "0.00")
    assert a["justificacion"] == b["justificacion"] == "error_carga"


def test_periodos_vecinos():
    assert C.periodos_vecinos("2026-01") == ("2025-12", "2026-02")
    assert C.periodos_vecinos("2026-12") == ("2026-11", "2027-01")
    assert C.periodos_vecinos("") is None


# API

def test_el_lote_trae_el_diagnostico_y_se_aplica_por_fila(ruta_arca, ruta_mayor):
    lote = _lote(ruta_arca, ruta_mayor)
    base = f"/api/lotes/{lote['lote']['id']}"
    for p in lote["partidas"]:
        if p["estado"] == P.CONCILIADO:
            assert p["accion_sugerida"] is None
        else:
            assert p["accion_sugerida"] in C.ACCIONES and p["confianza"] in C.CONFIANZAS and p["detalle_diagnostico"]
    falta = next(p for p in lote["partidas"] if p["codigo"] == "N01")
    assert falta["accion_sugerida"] == "GENERAR_ASIENTO"
    r = cliente.post(f"{base}/partidas/{falta['clave']}/aplicar-sugerencia", json={"version": 1}, headers=ANA)
    assert r.status_code == 200, r.text
    hecha = next(p for p in r.json()["partidas"] if p["clave"] == falta["clave"])
    assert (hecha["justificacion"], hecha["importe_ajustado"]) == ("ajuste", falta["importe_fisco"])
    # La razón sola, sin «resuelto automáticamente»: quién la resolvió lo dice editado_rol.
    assert hecha["comentario"].startswith("Falta en el Mayor: ") and hecha["editado_rol"] == "app"
    eventos = cliente.get(f"{base}/auditoria", headers=ANA).json()
    assert "GENERAR_ASIENTO" in str(eventos)  # queda en la auditoría qué sugerencia se aplicó


def test_aplicar_sugerencia_de_revision_manual_toma_lo_de_arca(ruta_arca, ruta_mayor, monkeypatch):
    lote = _lote(ruta_arca, ruta_mayor)
    partida = next(p for p in lote["partidas"] if p["estado"] != P.CONCILIADO and p["codigo"] != "N02")
    clave = partida["clave"]
    manual = {"motivo_detectado": "x", "accion_sugerida": "REVISAR_MANUAL", "confianza": "MEDIA",
              "detalle_diagnostico": "x", "referencia": None}
    monkeypatch.setattr(lotes.C, "clasificar", lambda partidas, vecinas=(): {clave: manual})
    r = cliente.post(f"/api/lotes/{lote['lote']['id']}/partidas/{clave}/aplicar-sugerencia", json={"version": 1}, headers=ANA)
    assert r.status_code == 200
    resuelta = next(p for p in r.json()["partidas"] if p["clave"] == clave)
    assert resuelta["justificacion"] and resuelta["importe_ajustado"] == partida["importe_fisco"]
    assert resuelta["editado_rol"] == "app"


def test_las_vecinas_son_las_faltantes_del_lote_de_al_lado(ruta_arca, ruta_mayor):
    actual = _lote(ruta_arca, ruta_mayor)
    task_id = _subir(ruta_arca, ruta_mayor).json()["task_id"]
    vecino = cliente.post("/api/lotes", json={"task_id": task_id, "empresa": "Piccinini", "cuit_empresa": "30-71111111-1",
                                              "periodo": "2026-09"}, headers=ANA).json()
    with transaccion(escritura=False) as c:
        vecinas = lotes._vecinas(c, lotes._lote(c, actual["lote"]["id"]))
    esperadas = {p["clave"] for p in vecino["partidas"] if p["codigo"] in ("N01", "N02")}
    assert esperadas and {v["clave"] for v in vecinas} == esperadas
    assert {v["_periodo"] for v in vecinas} == {"2026-09"}


def test_aplicar_las_de_alta_confianza(ruta_arca, ruta_mayor, monkeypatch):
    lote = _lote(ruta_arca, ruta_mayor)
    falta = next(p for p in lote["partidas"] if p["codigo"] == "N02")
    alta = {"motivo_detectado": "Diferencia temporal", "accion_sugerida": "DIFERIR_PERIODO", "confianza": "ALTA",
            "detalle_diagnostico": "ARCA la informa en 2026-11.", "referencia": None}
    original = lotes.C.clasificar
    monkeypatch.setattr(lotes.C, "clasificar", lambda partidas, vecinas=(): {**original(partidas, vecinas), falta["clave"]: alta})
    r = cliente.post(f"/api/lotes/{lote['lote']['id']}/sugerencias/aplicar", json={"version": 1}, headers=ANA)
    assert r.status_code == 200, r.text
    hecha = next(p for p in r.json()["partidas"] if p["clave"] == falta["clave"])
    assert hecha["justificacion"] == "temporal" and "2026-11" in hecha["comentario"]
    assert r.json()["resolucion"]["resueltas"] >= 1
    # Lo de confianza media o baja queda para la persona.
    for p in r.json()["partidas"]:
        if p["clave"] != falta["clave"] and p["confianza"] in ("MEDIA", "BAJA"):
            assert p["justificacion"] == ""


def test_asientos_sin_cuit_se_comparan_por_razon_social():
    """Xubio casi nunca trae la CUIT del asiento: vale la razón social parecida."""
    sin_cuit = {"cuit": "", "razon_social": "Proveedor S.R.L."}
    d = _diag([_mayor("a", "100.00", orden=1, **sin_cuit), _mayor("b", "100.00", "2026-10-11", orden=2, **sin_cuit)])
    assert d["b"]["accion_sugerida"] == "ANULAR_INTERNO"
    vecina = {**_arca("x", "100.00"), "_periodo": "2026-11"}
    assert _diag([_mayor("a", "100.00", **sin_cuit)], [vecina])["a"]["accion_sugerida"] == "DIFERIR_PERIODO"
    otro = {"cuit": "", "razon_social": "Distribuidora Norte SA"}
    assert _diag([_mayor("a", "100.00", **otro)], [vecina])["a"]["accion_sugerida"] != "DIFERIR_PERIODO"


def test_par_solo_por_importe_y_fecha_es_posible_grupo_economico():
    d = _diag([_p("a", "P01", importe_fisco="3210.50", importe_erp="3210.50")])["a"]
    assert (d["motivo_detectado"], d["accion_sugerida"], d["confianza"]) == (
        "Posible CUIT distinto / Grupo económico", "AUTO_CONCILIAR", "MEDIA")


def test_el_diagnostico_no_cambia_al_resolverla():
    chica = _p("a", "D01", importe_fisco="100.00", importe_erp="99.40")
    resuelta = {**chica, "justificacion": "aceptada", "comentario": "ok", "importe_ajustado": "100.00"}
    assert _diag([chica])["a"] == _diag([resuelta])["a"]


def test_justificar_un_lado_no_cambia_el_diagnostico_del_otro():
    mayor = _mayor("a", "100.00", impuesto="IVA", justificacion="error_carga", comentario="ok")
    d = _diag([mayor, _arca("b", "100.40", "2026-10-20", impuesto="Ganancias")])
    assert d["b"]["accion_sugerida"] == "RECLASIFICAR_IMPUESTO"


def test_al_generar_la_app_resuelve_todas_las_excepciones(ruta_arca, ruta_mayor, monkeypatch):
    monkeypatch.setattr(C.settings, "RESOLVER_AL_GENERAR", True)
    lote = _lote(ruta_arca, ruta_mayor)
    excepciones = [p for p in lote["partidas"] if p["estado"] != P.CONCILIADO]
    resueltas = [p for p in excepciones if p["editado_rol"] == "app"]
    # Todas: razón, importe ajustado y comentario, con lo que dicen los datos.
    assert resueltas == excepciones
    assert all(p["justificacion"] and p["importe_ajustado"] is not None for p in resueltas)
    assert all(p["comentario"] and "automáticamente" not in p["comentario"] for p in resueltas)
    assert all(p["faltas"] == [] for p in resueltas)
    # Lo completado se puede editar: pasa a ser un arreglo manual.
    p = resueltas[0]
    r = cliente.patch(f"/api/lotes/{lote['lote']['id']}/partidas/{p['clave']}",
                      json={"version": 1, "comentario": "Lo revisé con el cliente"}, headers=ANA)
    editada = next(x for x in r.json()["partidas"] if x["clave"] == p["clave"])
    assert editada["comentario"] == "Lo revisé con el cliente" and editada["editado_rol"] != "app"
