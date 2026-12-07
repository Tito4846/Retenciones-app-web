"""
Conexiones con las cuentas del estudio, como Planes de pago:
ARCA con EMPLEADO_CUIT / EMPLEADO_CLAVE de Render y Xubio con la sesión de
ContadorWeb (la de Conciliación bancaria), sin pedir nada en la pantalla.
"""

from unittest.mock import MagicMock

import httpx
import pytest
from fastapi.testclient import TestClient

from app.bots import contadorweb, conexiones, navegador_xubio
from app.core import usuarios
from app.core.config import settings
from app.main import app
from app.services.tareas import ErrorDeConexion

cliente = TestClient(app)
SECRETO = "s" * 40


@pytest.fixture
def estudio(monkeypatch):
    monkeypatch.setattr(settings, "EMPLEADO_CUIT", "20-23510216-2")
    monkeypatch.setattr(settings, "EMPLEADO_CLAVE", "clave-del-estudio")


def test_estado_dice_la_cuit_del_estudio_y_nunca_la_clave(estudio):
    texto = cliente.get("/api/conexiones").text
    assert '"cuenta_estudio":"20235102162"' in texto
    assert "clave-del-estudio" not in texto


def test_sin_cuenta_del_estudio_no_hay_cuenta(monkeypatch):
    monkeypatch.setattr(settings, "EMPLEADO_CLAVE", "")
    assert cliente.get("/api/conexiones").json()["arca"]["cuenta_estudio"] is None


def test_conectar_arca_sin_datos_usa_la_cuenta_del_estudio(estudio, monkeypatch):
    llamado = MagicMock(return_value={})
    monkeypatch.setattr(conexiones.arca, "conectar", llamado)
    assert cliente.post("/api/conexiones/arca", json={}).status_code == 200
    llamado.assert_called_once_with("20235102162", "clave-del-estudio")
    # Con CUIT y clave escritas en la pantalla, se usan esas.
    llamado.reset_mock()
    cliente.post("/api/conexiones/arca", json={"cuit": "20111111112", "clave": "otra"})
    llamado.assert_called_once_with("20111111112", "otra")


def test_conectar_arca_sin_datos_ni_cuenta_del_estudio(monkeypatch):
    monkeypatch.setattr(settings, "EMPLEADO_CLAVE", "")
    r = cliente.post("/api/conexiones/arca", json={})
    assert r.status_code == 400 and "EMPLEADO_CLAVE" in r.json()["detail"]


# ------------------------------------------------------------------ sesión de Xubio de ContadorWeb


class _Cliente:
    def __init__(self, respuesta):
        self.respuesta, self.pedidos = respuesta, []

    def post(self, url, json):
        self.pedidos.append((url, json))
        return self.respuesta


def test_pide_la_sesion_a_contadorweb_con_un_pase_que_no_sirve_para_entrar(monkeypatch):
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", SECRETO)
    monkeypatch.setattr(settings, "CONTADORWEB_API_URL", "https://api.ejemplo/")
    cookies = [{"name": "JSESSIONID", "value": "x", "domain": "xubio.com", "path": "/"}]
    c = _Cliente(httpx.Response(200, json={"cookies": cookies + [{"sin": "nombre"}]}))
    assert contadorweb.cookies_xubio(c) == cookies
    url, cuerpo = c.pedidos[0]
    assert url == "https://api.ejemplo/api/retenciones/sesion_xubio"
    datos = usuarios._leer_firmado(cuerpo["pase"], SECRETO.encode())
    assert datos["proposito"] == "sesion_xubio" and datos["id"]
    # Ese pase no abre una sesión del módulo.
    assert cliente.post("/api/sesion/entrar", json={"pase": cuerpo["pase"]}).status_code == 401


@pytest.mark.parametrize("respuesta, texto", [
    (httpx.Response(409, json={"detail": "ContadorWeb está entrando a Xubio: probá de nuevo en unos minutos."}), "entrando a Xubio"),
    (httpx.Response(200, json={"cookies": []}), "no tiene sesión de Xubio"),
    (httpx.Response(502, text="caído"), "502"),
])
def test_sin_sesion_de_contadorweb(monkeypatch, respuesta, texto):
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", SECRETO)
    with pytest.raises(contadorweb.SinSesionContadorWeb, match=texto):
        contadorweb.cookies_xubio(_Cliente(respuesta))


def test_sesion_de_contadorweb_disponible(monkeypatch):
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", "")
    assert not contadorweb.sesion_xubio_disponible()
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", SECRETO)
    assert contadorweb.sesion_xubio_disponible()
    monkeypatch.setattr(settings, "XUBIO_DE_CONTADORWEB", False)
    assert not contadorweb.sesion_xubio_disponible()


class _Pestana:
    def __init__(self, url_despues):
        self.url, self._despues, self.visitas = "https://xubio.com/NXV/vismaConnect/login", url_despues, []

    def goto(self, url):
        self.visitas.append(url)
        self.url = self._despues


def test_entrar_con_contadorweb_pone_las_cookies_y_va_adentro(monkeypatch):
    cookies = [{"name": "a", "value": "1", "domain": "xubio.com", "path": "/"}]
    monkeypatch.setattr(contadorweb, "cookies_xubio", lambda: cookies)
    contexto, pestana, avisos = MagicMock(), _Pestana("https://xubio.com/NXV/compras/salidas-de-fondos"), []
    assert navegador_xubio._entrar_con_contadorweb(contexto, pestana, lambda e, m: avisos.append(m))
    contexto.add_cookies.assert_called_once_with(cookies)
    assert pestana.visitas == [navegador_xubio.URL_INICIO_CON_SESION] and not avisos


def test_entrar_con_contadorweb_sin_sesion_avisa_y_no_navega(monkeypatch):
    def falla():
        raise contadorweb.SinSesionContadorWeb("ContadorWeb no tiene sesión de Xubio.")
    monkeypatch.setattr(contadorweb, "cookies_xubio", falla)
    pestana, avisos = _Pestana(""), []
    assert not navegador_xubio._entrar_con_contadorweb(MagicMock(), pestana, lambda e, m: avisos.append(m))
    assert not pestana.visitas and "no tiene sesión" in avisos[0]


def test_entrar_con_contadorweb_si_xubio_manda_al_ingreso(monkeypatch):
    monkeypatch.setattr(contadorweb, "cookies_xubio", lambda: [{"name": "a", "value": "1"}])
    pestana, avisos = _Pestana("https://xubio.com/NXV/vismaConnect/login"), []
    assert not navegador_xubio._entrar_con_contadorweb(MagicMock(), pestana, lambda e, m: avisos.append(m))
    assert "no sirvió" in avisos[0]


def test_estado_de_xubio_dice_si_entra_con_contadorweb(monkeypatch):
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", SECRETO)
    assert conexiones.xubio.estado()["sesion_contadorweb"] is True


# ------------------------------------------------------------------ «Traer y conciliar» conecta solo


def test_conectar_lo_que_falte_conecta_los_dos_solos(estudio, monkeypatch):
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", SECRETO)
    monkeypatch.setattr(settings, "ARCA_DESDE_PC", False)
    arca_conectar, xubio_conectar = MagicMock(), MagicMock()
    monkeypatch.setattr(conexiones.arca, "conectar", arca_conectar)
    monkeypatch.setattr(conexiones.xubio, "conectar", xubio_conectar)
    assert conexiones.conectar_lo_que_falte() == [conexiones.PASO_ARCA, conexiones.PASO_XUBIO]
    arca_conectar.assert_called_once_with("20235102162", "clave-del-estudio")
    xubio_conectar.assert_called_once_with()


def test_conectar_lo_que_falte_sin_cuentas_pide_conectar_a_mano(monkeypatch):
    monkeypatch.setattr(settings, "EMPLEADO_CLAVE", "")
    with pytest.raises(ErrorDeConexion, match="ARCA no está conectado"):
        conexiones.conectar_lo_que_falte()


def test_esperar_conexiones_avisa_si_arca_no_pudo_entrar(monkeypatch):
    monkeypatch.setattr(conexiones.arca, "estado", lambda: {"estado": "desconectado", "mensaje": "ARCA rechazó la clave fiscal."})
    monkeypatch.setattr(conexiones.arca, "formulario", lambda: None)
    with pytest.raises(ErrorDeConexion, match="rechazó la clave"):
        conexiones.esperar_conexiones(lambda p, d: None, lambda: False, dormir=lambda s: None)


def test_esperar_conexiones_sigue_cuando_los_dos_estan_listos(monkeypatch):
    estados = iter([{"estado": "conectando", "mensaje": "Entrando a ARCA…"}] + [{"estado": "conectado", "mensaje": None}] * 5)
    monkeypatch.setattr(conexiones.arca, "estado", lambda: next(estados))
    monkeypatch.setattr(conexiones.arca, "formulario", lambda: {"cuits": ["30709250538"]})
    monkeypatch.setattr(type(conexiones.xubio), "conectado", property(lambda self: True))
    monkeypatch.setattr(conexiones.xubio, "estado", lambda: {"estado": "conectado", "mensaje": None, "cuenta_env": False})
    avances = []
    conexiones.esperar_conexiones(lambda p, d: avances.append((p, d)), lambda: False, dormir=lambda s: None)
    assert avances == [(conexiones.PASO_ARCA, "Entrando a ARCA…")]


# ------------------------------------------------------------------ Mis Retenciones desde la PC del estudio

CSV_PC = ("CUIT Agente Ret./Perc.;Denominación;Impuesto;Régimen;Fecha Ret./Perc.;Número Certificado;"
          "Número Comprobante;Importe Ret./Perc.\n30500010912;Banco Ejemplo S.A.;767;Ret;05/11/2026;12345;;1234,50\n")


class _Secuencia:
    """Cliente de mentira: contesta en orden lo que haría ContadorWeb."""

    def __init__(self, *respuestas):
        self.respuestas, self.pedidos = list(respuestas), []

    def post(self, url, json):
        self.pedidos.append((url, json))
        return self.respuestas.pop(0)

    def close(self):
        pass


def test_mis_retenciones_desde_pc_pide_y_espera(monkeypatch):
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", SECRETO)
    c = _Secuencia(httpx.Response(200, json={"id": "p1", "pc_en_linea": False}),
                   httpx.Response(200, json={"estado": "pendiente", "pc_en_linea": False}),
                   httpx.Response(200, json={"estado": "tomado", "pc_en_linea": True}),
                   httpx.Response(200, json={"estado": "ok", "acuse": {"csv": CSV_PC, "filas": 1, "consultados": ["767"]}}))
    avances = []
    acuse = contadorweb.mis_retenciones_desde_pc("30709250538", "EL FENOMENO S.A.", "2026-11-01", "2026-11-30", [],
                                                 "RetencionPercepcion", None, avance=avances.append, cliente=c,
                                                 dormir=lambda s: None)
    assert acuse["filas"] == 1
    url, cuerpo = c.pedidos[0]
    assert url.endswith("/api/retenciones/arca/pedir") and cuerpo["desde"] == "2026-11-01"
    datos = usuarios._leer_firmado(cuerpo["pase"], SECRETO.encode())
    assert (datos["proposito"], datos["cuit"], datos["empresa"]) == ("mis_retenciones", "30709250538", "EL FENOMENO S.A.")
    assert "apagada" in avances[0] and "consultando" in avances[1]


def test_mis_retenciones_desde_pc_error_de_la_pc(monkeypatch):
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", SECRETO)
    c = _Secuencia(httpx.Response(200, json={"id": "p1"}),
                   httpx.Response(200, json={"estado": "error", "error": "La cuenta del estudio no tiene a la CUIT."}))
    with pytest.raises(contadorweb.ErrorMisRetencionesPC, match="no tiene a la CUIT"):
        contadorweb.mis_retenciones_desde_pc("30709250538", "", "2026-11-01", "2026-11-30", [], "Retencion", None,
                                             cliente=c, dormir=lambda s: None)


def test_con_pc_arca_figura_listo_con_la_empresa_elegida(monkeypatch):
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", SECRETO)
    arca = conexiones.estado("30709250538", "EL FENOMENO S.A.")["arca"]
    assert arca["estado"] == "conectado" and arca["desde_pc"] is True
    assert arca["formulario"]["cuits"] == ["30709250538"]
    assert {i["codigo"] for i in arca["formulario"]["impuestos"]} >= {"217", "767"}


def test_traer_automatico_desde_pc_lee_lo_de_la_pc_y_va_a_xubio(monkeypatch):
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", SECRETO)
    monkeypatch.setattr(contadorweb, "mis_retenciones_desde_pc",
                        lambda *a, **k: {"csv": CSV_PC, "filas": 1, "consultados": ["767"], "impuestos": []})
    monkeypatch.setattr(type(conexiones.xubio), "conectado", property(lambda self: True))
    pedidos = []
    monkeypatch.setattr(conexiones, "libro_mayor_de_la_consulta",
                        lambda desde, hasta, nombres, tipo, avance, cancelada, **k: pedidos.append(nombres) or "MAYOR")
    from datetime import date
    retenciones, mayor = conexiones.traer_automatico("30709250538", date(2026, 11, 1), date(2026, 11, 30), [],
                                                     empresa="EL FENOMENO S.A.")
    assert mayor == "MAYOR" and pedidos == [{"IVA"}]
    assert len(retenciones) == 1 and float(retenciones[0]["importe"]) == 1234.5


def test_consultar_arca_solo_con_pc_pide_traer_y_conciliar(monkeypatch):
    monkeypatch.setattr(settings, "RETENCIONES_MODULO_SECRETO", "")
    monkeypatch.setattr(conexiones, "desde_pc", lambda: True)
    r = cliente.post("/api/conexiones/arca/consultar", json={"cuit_retenido": "30709250538", "desde": "2026-11-01",
                                                             "hasta": "2026-11-30"})
    assert r.status_code == 409 and "PC del estudio" in r.json()["detail"]
