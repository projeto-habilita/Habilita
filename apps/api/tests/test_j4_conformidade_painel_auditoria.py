"""Testes de integração para J4 (Conformidade, Painel) e Auditoria (Issues #148, #122, #64).

Cobre:
- H16.CA4: GET /contratos/{contratoId}/conformidade com semáforo consolidado (RN-07),
  filtro por cor, paginação por cursor e isolamento 404 cross-tenant / cross-terceirizada.
- H23 / HB-10: GET /painel/contratos lê apenas `contagens/{contratoId}` (0 leituras em
  `trabalhadores` e `documentos`) e responde com 500 trabalhadores em menos de 2 s.
- H20 / H21 / H01.CA6: GET /auditoria com janela máxima de 31 dias, filtros `acao` e `recurso`,
  paginação e isolamento por tenant e papel (`admin_contratante`).
"""

from __future__ import annotations

import datetime
import io
import time
from collections import defaultdict
from typing import Any

import pytest
from fastapi.testclient import TestClient

from .conftest import TER_ALFA_1, TNT_ALFA

UTC = datetime.UTC


def _gerar_cpf(semente: int) -> str:
    base = f"{410_000_000 + semente:09d}"
    r1 = sum(int(base[i]) * (10 - i) for i in range(9)) % 11
    d1 = 0 if r1 < 2 else 11 - r1
    parcial = base + str(d1)
    r2 = sum(int(parcial[i]) * (11 - i) for i in range(10)) % 11
    d2 = 0 if r2 < 2 else 11 - r2
    return parcial + str(d2)


class _FakeRef:
    def __init__(self, path: str, db: _FakeFirestoreContado) -> None:
        self.path = path
        self.id = path.rsplit("/", 1)[-1]
        self._db = db

    @property
    def parent(self) -> _FakeCollection:
        parent_path = self.path.rsplit("/", 1)[0]
        return _FakeCollection(parent_path, self._db)

    def collection(self, nome: str) -> _FakeCollection:
        return _FakeCollection(f"{self.path}/{nome}", self._db)

    def get(self) -> _FakeSnap:
        self._db.registrar_leitura(self.path)
        dados = self._db.docs.get(self.path)
        return _FakeSnap(self.id, dados, self)

    def set(self, data: dict[str, Any]) -> None:
        self._db.docs[self.path] = dict(data)

    def update(self, data: dict[str, Any]) -> None:
        atual = self._db.docs.setdefault(self.path, {})
        atual.update(data)

    def delete(self) -> None:
        self._db.docs.pop(self.path, None)


class _FakeSnap:
    def __init__(self, doc_id: str, dados: dict[str, Any] | None, ref: _FakeRef) -> None:
        self.id = doc_id
        self._dados = dados
        self.exists = dados is not None
        self.reference = ref

    def to_dict(self) -> dict[str, Any] | None:
        return dict(self._dados) if self._dados is not None else None


class _FakeQuery:
    def __init__(
        self,
        col_path: str,
        db: _FakeFirestoreContado,
        filtros: list[tuple[str, str, Any]] | None = None,
        ordem: str | None = None,
        cursor_dict: dict[str, Any] | None = None,
        limite_val: int | None = None,
    ) -> None:
        self._col_path = col_path
        self._db = db
        self._filtros = filtros or []
        self._ordem = ordem
        self._cursor = cursor_dict
        self._limite = limite_val

    def where(self, campo: str, op: str, valor: Any) -> _FakeQuery:
        return _FakeQuery(
            self._col_path,
            self._db,
            [*self._filtros, (campo, op, valor)],
            self._ordem,
            self._cursor,
            self._limite,
        )

    def order_by(self, campo: str) -> _FakeQuery:
        return _FakeQuery(
            self._col_path,
            self._db,
            self._filtros,
            campo,
            self._cursor,
            self._limite,
        )

    def start_after(self, doc_dict: dict[str, Any]) -> _FakeQuery:
        return _FakeQuery(
            self._col_path,
            self._db,
            self._filtros,
            self._ordem,
            doc_dict,
            self._limite,
        )

    def limit(self, qtd: int) -> _FakeQuery:
        return _FakeQuery(
            self._col_path,
            self._db,
            self._filtros,
            self._ordem,
            self._cursor,
            qtd,
        )

    def stream(self) -> list[_FakeSnap]:
        prefixo = f"{self._col_path}/"
        profundidade = self._col_path.count("/") + 1
        candidatos = [
            (p, d)
            for p, d in self._db.docs.items()
            if p.startswith(prefixo) and p.count("/") == profundidade
        ]
        for campo, op, valor in self._filtros:
            if op == "==":
                candidatos = [(p, d) for p, d in candidatos if d.get(campo) == valor]
        if self._ordem:
            candidatos.sort(key=lambda par: str(par[1].get(self._ordem, "")))
        if self._cursor and self._ordem:
            cursor_val = str(self._cursor.get(self._ordem, ""))
            candidatos = [(p, d) for p, d in candidatos if str(d.get(self._ordem, "")) > cursor_val]
        if self._limite is not None:
            candidatos = candidatos[: self._limite]

        snaps: list[_FakeSnap] = []
        for path, dados in candidatos:
            self._db.registrar_leitura(path)
            ref = _FakeRef(path, self._db)
            snaps.append(_FakeSnap(ref.id, dados, ref))
        return snaps


class _FakeCollection(_FakeQuery):
    def __init__(self, path: str, db: _FakeFirestoreContado) -> None:
        super().__init__(path, db)

    def document(self, doc_id: str) -> _FakeRef:
        return _FakeRef(f"{self._col_path}/{doc_id}", self._db)


class _FakeFirestoreContado:
    def __init__(self) -> None:
        self.docs: dict[str, dict[str, Any]] = {}
        self.leituras_por_colecao: dict[str, int] = defaultdict(int)

    def registrar_leitura(self, path: str) -> None:
        partes = path.split("/")
        # Registra a coleção imediata do documento (ex.: contagens, trabalhadores, alocacoes)
        if len(partes) >= 2:
            self.leituras_por_colecao[partes[-2]] += 1

    def zerar_contadores(self) -> None:
        self.leituras_por_colecao.clear()

    def collection(self, nome: str) -> _FakeCollection:
        return _FakeCollection(nome, self)

    def get_all(self, refs: list[_FakeRef]) -> list[_FakeSnap]:
        return [ref.get() for ref in refs]


def test_h16_ca4_conformidade_contrato_retorna_semaforo_totais_e_lista_paginada(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_terceirizada_1_alfa: dict[str, str],
    headers_terceirizada_2_alfa: dict[str, str],
    headers_analista_alfa: dict[str, str],
    headers_admin_beta: dict[str, str],
) -> None:
    """H16.CA4: Conformidade consolida pior cor (RN-07), pagina alocações e isola tenant/terc."""
    hoje = datetime.datetime.now(UTC).date()
    valido_90d = (hoje + datetime.timedelta(days=90)).isoformat()

    # Cria contrato exigindo tip_aso para Terceirizada 1
    resp_ctr = client.post(
        "/contratos",
        json={
            "identificador": "CTR-H16-CA4-01",
            "terceirizadaId": TER_ALFA_1,
            "dataInicio": "2026-01-01",
            "dataFim": "2027-12-31",
        },
        headers=headers_admin_alfa,
    )
    assert resp_ctr.status_code == 201
    ctr_id = resp_ctr.json()["id"]

    assert (
        client.put(
            f"/contratos/{ctr_id}/exigencias",
            json={"tipoDocumentoIds": ["tip_aso"]},
            headers=headers_admin_alfa,
        ).status_code
        == 200
    )

    # Cria trabalhador A (VERDE) e trabalhador B (VERMELHO)
    resp_trb_verde = client.post(
        "/trabalhadores",
        json={"nome": "Trabalhador Verde H16", "cpf": _gerar_cpf(1), "terceirizadaId": TER_ALFA_1},
        headers=headers_admin_alfa,
    )
    assert resp_trb_verde.status_code == 201
    trb_verde_id = resp_trb_verde.json()["id"]

    resp_up = client.post(
        f"/trabalhadores/{trb_verde_id}/documentos",
        files={"arquivo": ("aso.pdf", io.BytesIO(b"%PDF-1.4 h16 verde"), "application/pdf")},
        data={"tipoDocumentoId": "tip_aso", "validoAte": valido_90d},
        headers=headers_terceirizada_1_alfa,
    )
    assert resp_up.status_code == 201
    assert (
        client.post(
            f"/documentos/{resp_up.json()['id']}/aprovacao",
            headers=headers_analista_alfa,
        ).status_code
        == 200
    )

    resp_trb_verm = client.post(
        "/trabalhadores",
        json={
            "nome": "Trabalhador Vermelho H16",
            "cpf": _gerar_cpf(2),
            "terceirizadaId": TER_ALFA_1,
        },
        headers=headers_admin_alfa,
    )
    assert resp_trb_verm.status_code == 201
    trb_verm_id = resp_trb_verm.json()["id"]

    assert (
        client.post(
            f"/contratos/{ctr_id}/alocacoes",
            json={"trabalhadorId": trb_verde_id},
            headers=headers_admin_alfa,
        ).status_code
        == 201
    )
    assert (
        client.post(
            f"/contratos/{ctr_id}/alocacoes",
            json={"trabalhadorId": trb_verm_id},
            headers=headers_admin_alfa,
        ).status_code
        == 201
    )

    # Paginação com limite=1 (página 1 e página 2)
    resp_p1 = client.get(
        f"/contratos/{ctr_id}/conformidade?limite=1",
        headers=headers_analista_alfa,
    )
    assert resp_p1.status_code == 200
    p1 = resp_p1.json()
    assert p1["contratoId"] == ctr_id
    assert p1["semaforo"] == "VERMELHO"
    assert p1["totais"] == {"VERDE": 1, "AMARELO": 0, "VERMELHO": 1}
    assert p1["totalTrabalhadores"] == 2
    assert len(p1["trabalhadores"]) == 1
    assert p1["proximoCursor"] is not None

    resp_p2 = client.get(
        f"/contratos/{ctr_id}/conformidade?limite=1&cursor={p1['proximoCursor']}",
        headers=headers_analista_alfa,
    )
    assert resp_p2.status_code == 200
    p2 = resp_p2.json()
    assert len(p2["trabalhadores"]) == 1
    assert p2["trabalhadores"][0]["trabalhadorId"] != p1["trabalhadores"][0]["trabalhadorId"]
    assert p2["proximoCursor"] is None

    # Filtro por ?semaforo=VERMELHO
    resp_filt = client.get(
        f"/contratos/{ctr_id}/conformidade?semaforo=VERMELHO",
        headers=headers_terceirizada_1_alfa,
    )
    assert resp_filt.status_code == 200
    itens_verm = resp_filt.json()["trabalhadores"]
    assert len(itens_verm) == 1
    assert itens_verm[0]["trabalhadorId"] == trb_verm_id

    # Cross-terceirizada e cross-tenant -> 404 Problem Details
    resp_outra_terc = client.get(
        f"/contratos/{ctr_id}/conformidade",
        headers=headers_terceirizada_2_alfa,
    )
    assert resp_outra_terc.status_code == 404
    assert "application/problem+json" in resp_outra_terc.headers.get("content-type", "")

    resp_outro_tenant = client.get(
        f"/contratos/{ctr_id}/conformidade",
        headers=headers_admin_beta,
    )
    assert resp_outro_tenant.status_code == 404


def test_h23_hb10_painel_contratos_500_trabalhadores_le_apenas_contagens_em_menos_de_2s(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """H23 / HB-10: Painel com 500 trabalhadores lê apenas `contagens` e responde em << 2 s."""
    fake_db = _FakeFirestoreContado()
    monkeypatch.setattr("habilita.conformidade.repositorio.obter_firestore_client", lambda: fake_db)
    monkeypatch.setattr("habilita.cadastros.repositorio.obter_firestore_client", lambda: fake_db)

    agora = datetime.datetime.now(UTC).isoformat()
    contratos = [
        ("ctr_hb10_1", "CTR-HB10-001", 300, 120, 80, 100),
        ("ctr_hb10_2", "CTR-HB10-002", 200, 200, 0, 0),
    ]
    trb_idx = 0
    for ctr_id, ident, total, qtd_v, qtd_a, qtd_r in contratos:
        fake_db.docs[f"tenants/{TNT_ALFA}/contratos/{ctr_id}"] = {
            "id": ctr_id,
            "identificador": ident,
            "terceirizadaId": TER_ALFA_1,
            "dataInicio": "2026-01-01",
            "dataFim": "2027-12-31",
            "vigente": True,
            "versaoMatriz": 1,
            "exigencias": [],
        }
        fake_db.docs[f"tenants/{TNT_ALFA}/contagens/{ctr_id}"] = {
            "contratoId": ctr_id,
            "identificador": ident,
            "semaforo": "VERMELHO" if qtd_r > 0 else "VERDE",
            "totais": {"VERDE": qtd_v, "AMARELO": qtd_a, "VERMELHO": qtd_r},
            "totalTrabalhadores": total,
            "vencendoEm30Dias": qtd_a,
            "atualizadoEm": agora,
        }
        cores = ["VERDE"] * qtd_v + ["AMARELO"] * qtd_a + ["VERMELHO"] * qtd_r
        for cor in cores:
            trb_idx += 1
            trb_id = f"trb_hb10_{trb_idx:03d}"
            fake_db.docs[f"tenants/{TNT_ALFA}/trabalhadores/{trb_id}"] = {
                "id": trb_id,
                "terceirizadaId": TER_ALFA_1,
                "nome": f"Trabalhador Carga {trb_idx}",
                "cpfMascarado": f"***.{trb_idx:03d}.000-**",
                "ativo": True,
                "alocacoes": [ctr_id],
            }
            fake_db.docs[f"tenants/{TNT_ALFA}/contratos/{ctr_id}/alocacoes/{trb_id}"] = {
                "contratoId": ctr_id,
                "trabalhadorId": trb_id,
                "semaforo": cor,
                "pendencias": [],
                "calculadoEm": agora,
                "proximoVencimento": None,
            }

    assert trb_idx == 500
    fake_db.zerar_contadores()

    t0 = time.perf_counter()
    resp_painel = client.get("/painel/contratos", headers=headers_admin_alfa)
    duracao_painel = time.perf_counter() - t0

    assert resp_painel.status_code == 200
    assert duracao_painel < 2.0
    dados_painel = resp_painel.json()
    assert sum(c["totalTrabalhadores"] for c in dados_painel["itens"]) == 500
    assert fake_db.leituras_por_colecao["contagens"] == 2
    assert fake_db.leituras_por_colecao["trabalhadores"] == 0
    assert fake_db.leituras_por_colecao["documentos"] == 0
    assert fake_db.leituras_por_colecao["alocacoes"] == 0

    # Conformidade de contrato com 300 trabalhadores lê apenas 1 página (<= 21 alocações)
    fake_db.zerar_contadores()
    resp_conf = client.get(
        "/contratos/ctr_hb10_1/conformidade?limite=20",
        headers=headers_admin_alfa,
    )
    assert resp_conf.status_code == 200
    conf = resp_conf.json()
    assert conf["totalTrabalhadores"] == 300
    assert len(conf["trabalhadores"]) == 20
    assert conf["proximoCursor"] is not None
    assert fake_db.leituras_por_colecao["contagens"] == 1
    assert fake_db.leituras_por_colecao["alocacoes"] <= 21
    assert fake_db.leituras_por_colecao["trabalhadores"] == 20


def test_h20_h21_auditoria_periodo_maximo_31_dias_filtro_acao_e_isolamento(
    client: TestClient,
    headers_admin_alfa: dict[str, str],
    headers_analista_alfa: dict[str, str],
    headers_admin_beta: dict[str, str],
) -> None:
    """H20 / H21: Auditoria respeita 31 dias, filtro `acao` e isolamento de tenant/papel."""
    resp_ctr = client.post(
        "/contratos",
        json={
            "identificador": "CTR-AUD-H21-01",
            "terceirizadaId": TER_ALFA_1,
            "dataInicio": "2026-01-01",
            "dataFim": "2027-12-31",
        },
        headers=headers_admin_alfa,
    )
    assert resp_ctr.status_code == 201
    ctr_id = resp_ctr.json()["id"]

    assert (
        client.put(
            f"/contratos/{ctr_id}/exigencias",
            json={"tipoDocumentoIds": ["tip_aso"]},
            headers=headers_admin_alfa,
        ).status_code
        == 200
    )
    time.sleep(0.02)
    assert (
        client.put(
            f"/contratos/{ctr_id}/exigencias",
            json={"tipoDocumentoIds": ["tip_aso", "tip_nr10"]},
            headers=headers_admin_alfa,
        ).status_code
        == 200
    )

    hoje = datetime.datetime.now(UTC).date()
    de_ok = (hoje - datetime.timedelta(days=5)).isoformat()
    ate_ok = hoje.isoformat()

    resp_ok = client.get(
        f"/auditoria?de={de_ok}&ate={ate_ok}&acao=MATRIZ_EXIGENCIAS_ALTERADA&recurso={ctr_id}",
        headers=headers_admin_alfa,
    )
    assert resp_ok.status_code == 200
    itens = resp_ok.json()["itens"]
    assert len(itens) >= 2
    assert itens[0]["acao"] == "MATRIZ_EXIGENCIAS_ALTERADA"
    assert itens[0]["recurso"] == {"tipo": "contrato", "id": ctr_id}
    assert itens[0]["dataHora"] >= itens[1]["dataHora"]
    assert itens[0]["detalhes"]["versaoNova"] == 2
    assert itens[1]["detalhes"]["versaoNova"] == 1

    # Tenant Beta não enxerga eventos de Alfa
    resp_beta = client.get(
        f"/auditoria?de={de_ok}&ate={ate_ok}&recurso={ctr_id}",
        headers=headers_admin_beta,
    )
    assert resp_beta.status_code == 200
    assert resp_beta.json()["itens"] == []

    # Analista SST é proibido (403)
    resp_403 = client.get(f"/auditoria?de={de_ok}&ate={ate_ok}", headers=headers_analista_alfa)
    assert resp_403.status_code == 403

    # Intervalo maior que 31 dias -> 400
    de_32d = (hoje - datetime.timedelta(days=32)).isoformat()
    resp_32d = client.get(f"/auditoria?de={de_32d}&ate={ate_ok}", headers=headers_admin_alfa)
    assert resp_32d.status_code == 400
    assert "application/problem+json" in resp_32d.headers.get("content-type", "")

    # `ate` anterior a `de` -> 400
    resp_inv = client.get(f"/auditoria?de={ate_ok}&ate={de_ok}", headers=headers_admin_alfa)
    assert resp_inv.status_code == 400
