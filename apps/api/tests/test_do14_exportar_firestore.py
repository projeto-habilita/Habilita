"""Testes do script de exportação manual do Firestore (DO-14 / Habilita#97)."""

from __future__ import annotations

import importlib.util
import json
import os
import stat
import sys
from collections import Counter
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest


def _carregar_modulo_export() -> ModuleType:
    """Carrega infra/firestore/exportar_firestore.py tanto no host quanto no contêiner."""
    candidatos = [
        base / "infra" / "firestore" / "exportar_firestore.py"
        for base in Path(__file__).resolve().parents
    ]
    caminho = next((item for item in candidatos if item.exists()), None)
    assert caminho is not None, f"Script não encontrado em nenhum caminho esperado: {candidatos}"

    nome_modulo = "habilita_exportar_firestore"
    spec = importlib.util.spec_from_file_location(nome_modulo, caminho)
    assert spec is not None and spec.loader is not None
    modulo = importlib.util.module_from_spec(spec)
    sys.modules[nome_modulo] = modulo
    spec.loader.exec_module(modulo)
    return modulo


export_mod = _carregar_modulo_export()


@dataclass
class _FakeGeoPoint:
    latitude: float
    longitude: float


@dataclass
class _FakeRef:
    path: str


class _FakeSnapshot:
    def __init__(self, exists: bool, data: dict[str, Any] | None = None) -> None:
        self.exists = exists
        self._data = data or {}

    def to_dict(self) -> dict[str, Any]:
        return self._data


class _FakeDocRef:
    def __init__(
        self,
        path: str,
        snapshot: _FakeSnapshot,
        subcolecoes: list[_FakeCollection] | None = None,
    ) -> None:
        self.path = path
        self._snapshot = snapshot
        self._subcolecoes = subcolecoes or []

    def get(self) -> _FakeSnapshot:
        return self._snapshot

    def collections(self) -> list[_FakeCollection]:
        return self._subcolecoes


class _FakeCollection:
    def __init__(self, cid: str, docs: list[_FakeDocRef]) -> None:
        self.id = cid
        self._docs = docs

    def list_documents(self) -> list[_FakeDocRef]:
        return self._docs


def test_do14_serializar_tipos_firestore() -> None:
    """Serializa tipos suportados do Firestore preservando metadados de tipo."""
    instante = datetime(2026, 11, 29, 18, 0, 0, tzinfo=UTC)
    entrada = {
        "nulo": None,
        "ativo": True,
        "qtd": 3,
        "nota": 9.5,
        "texto": "ok",
        "data": instante,
        "binario": b"abc",
        "lista": [1, instante],
        "ponto": _FakeGeoPoint(-15.79, -47.88),
        "ref": _FakeRef("tenants/tnt_alfa/contratos/ctr_1"),
    }

    resultado = export_mod.serializar(entrada)

    assert resultado == {
        "nulo": None,
        "ativo": True,
        "qtd": 3,
        "nota": 9.5,
        "texto": "ok",
        "data": {"__tipo__": "timestamp", "valor": "2026-11-29T18:00:00+00:00"},
        "binario": {"__tipo__": "bytes", "valor": "YWJj"},
        "lista": [1, {"__tipo__": "timestamp", "valor": "2026-11-29T18:00:00+00:00"}],
        "ponto": {"__tipo__": "geopoint", "valor": [-15.79, -47.88]},
        "ref": {"__tipo__": "referencia", "valor": "tenants/tnt_alfa/contratos/ctr_1"},
    }

    with pytest.raises(TypeError, match="Tipo não suportado"):
        export_mod.serializar(object())


def test_do14_percorrer_inclui_subcolecao_de_pai_sem_campos() -> None:
    """Documentos pai sem campos (exists=False) ainda têm suas subcoleções exportadas."""
    doc_filho = _FakeDocRef(
        path="tenants/tnt_alfa/trabalhadores/trb_1",
        snapshot=_FakeSnapshot(exists=True, data={"status": "ATIVO"}),
    )
    subcolecao = _FakeCollection("trabalhadores", [doc_filho])
    doc_pai_vazio = _FakeDocRef(
        path="tenants/tnt_alfa",
        snapshot=_FakeSnapshot(exists=False),
        subcolecoes=[subcolecao],
    )
    colecao_raiz = _FakeCollection("tenants", [doc_pai_vazio])

    saida: dict[str, Any] = {}
    contagem: Counter[str] = Counter()
    export_mod.percorrer([colecao_raiz], saida, contagem, limite=10)

    assert saida == {"tenants/tnt_alfa/trabalhadores/trb_1": {"status": "ATIVO"}}
    assert contagem == Counter({"trabalhadores": 1})


def test_do14_percorrer_respeita_limite() -> None:
    """Aborta com LimiteExcedido quando o total ultrapassa o teto configurado."""
    docs = [
        _FakeDocRef(f"col/doc_{i}", _FakeSnapshot(exists=True, data={"i": i})) for i in range(3)
    ]
    colecao = _FakeCollection("col", docs)

    with pytest.raises(export_mod.LimiteExcedido):
        export_mod.percorrer([colecao], {}, Counter(), limite=2)


def test_do14_recusa_destino_dentro_de_repositorio_git(tmp_path: Path) -> None:
    """Impede gravação de backup dentro de qualquer repositório Git."""
    repo_falso = tmp_path / "repo"
    (repo_falso / ".git").mkdir(parents=True)
    subpasta = repo_falso / "backups"

    assert export_mod.dentro_de_repositorio_git(subpasta) is True
    assert export_mod.dentro_de_repositorio_git(tmp_path / "fora") is False

    codigo = export_mod.main(["--projeto", "demo-habilita", "--destino", str(subpasta)])
    assert codigo == 2


def test_do14_gravar_cria_arquivo_com_permissao_600_sem_sobrescrever(tmp_path: Path) -> None:
    """Arquivo exportado tem permissão 0600 e nunca sobrescreve backup existente."""
    agora = datetime(2026, 11, 29, 18, 15, 0, tzinfo=UTC)
    destino = tmp_path / "backups"
    docs = {"tenants/tnt_alfa/contratos/ctr_1": {"nome": "Contrato 1"}}

    arquivo = export_mod.gravar(destino, "demo-habilita", docs, agora)

    assert arquivo.exists()
    assert stat.S_IMODE(arquivo.stat().st_mode) == 0o600
    conteudo = json.loads(arquivo.read_text(encoding="utf-8"))
    assert conteudo["projeto"] == "demo-habilita"
    assert conteudo["totalDocumentos"] == 1
    assert conteudo["documentos"] == docs

    with pytest.raises(FileExistsError):
        export_mod.gravar(destino, "demo-habilita", docs, agora)


@pytest.mark.integration
def test_do14_export_completo_no_emulador_com_pai_sem_campos(tmp_path: Path) -> None:
    """Executa o export real contra o emulador local, incluindo pai sem campos e subcoleção."""
    emulator_host = os.getenv("FIRESTORE_EMULATOR_HOST")
    if not emulator_host:
        pytest.skip("FIRESTORE_EMULATOR_HOST não definido (emulador ausente neste ambiente).")

    projeto = os.getenv("FIREBASE_PROJECT_ID", "demo-habilita")
    assert projeto.startswith("demo-"), "Teste de export nunca pode apontar para projeto real."

    from google.cloud import firestore

    cliente = firestore.Client(project=projeto)
    # Cria documento filho diretamente sob um pai sem campos (pai_sem_campos não recebe .set()).
    doc_filho_ref = (
        cliente.collection("do14_teste_export")
        .document("pai_sem_campos")
        .collection("subitens")
        .document("item_1")
    )
    instante = datetime(2026, 11, 29, 18, 30, 0, tzinfo=UTC)
    doc_filho_ref.set(
        {
            "rotulo": "teste-subcolecao",
            "versao": 1,
            "ativo": True,
            "criadoEm": instante,
            "assinatura": b"pdf-ok",
        }
    )

    destino = tmp_path / "saida_export"
    try:
        codigo = export_mod.main(
            [
                "--projeto",
                projeto,
                "--destino",
                str(destino),
                "--limite",
                "5000",
            ]
        )
        assert codigo == 0

        arquivos = list(destino.glob(f"firestore-{projeto}-*.json"))
        assert len(arquivos) == 1
        arquivo = arquivos[0]
        assert stat.S_IMODE(arquivo.stat().st_mode) == 0o600

        dados = json.loads(arquivo.read_text(encoding="utf-8"))
        documentos = dados["documentos"]
        chave_esperada = "do14_teste_export/pai_sem_campos/subitens/item_1"
        assert chave_esperada in documentos
        assert documentos[chave_esperada]["rotulo"] == "teste-subcolecao"
        assert documentos[chave_esperada]["versao"] == 1
        assert documentos[chave_esperada]["ativo"] is True
        assert documentos[chave_esperada]["criadoEm"]["__tipo__"] == "timestamp"
        assert documentos[chave_esperada]["assinatura"] == {
            "__tipo__": "bytes",
            "valor": "cGRmLW9r",
        }
    finally:
        doc_filho_ref.delete()
