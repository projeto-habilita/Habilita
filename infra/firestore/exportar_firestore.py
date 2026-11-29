"""Exporta o Firestore inteiro para um arquivo JSON local (DO-14).

Somente leitura. O export gerenciado do Google exige o plano Blaze, vedado pela ADR 0010.
O arquivo gerado tem dados sensíveis: nunca versionar nem compartilhar.

Uso (a partir da raiz do repositório):
    GOOGLE_APPLICATION_CREDENTIALS=<chave.json> \
    uv run --project apps/api python infra/firestore/exportar_firestore.py \
        --projeto <id> --destino ~/habilita-backups
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import sys
from collections import Counter
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


class LimiteExcedido(RuntimeError):
    """O export passaria do teto de documentos (proteção da cota diária de leituras)."""


def serializar(valor: Any) -> Any:
    """Converte tipos do Firestore em JSON sem perder o tipo original."""
    if valor is None or isinstance(valor, bool | int | float | str):
        return valor
    if isinstance(valor, datetime):
        return {"__tipo__": "timestamp", "valor": valor.isoformat()}
    if isinstance(valor, bytes):
        return {"__tipo__": "bytes", "valor": base64.b64encode(valor).decode("ascii")}
    if isinstance(valor, dict):
        return {chave: serializar(item) for chave, item in valor.items()}
    if isinstance(valor, list | tuple):
        return [serializar(item) for item in valor]
    if hasattr(valor, "latitude") and hasattr(valor, "longitude"):
        return {"__tipo__": "geopoint", "valor": [valor.latitude, valor.longitude]}
    if isinstance(getattr(valor, "path", None), str):
        return {"__tipo__": "referencia", "valor": valor.path}
    raise TypeError(f"Tipo não suportado no export: {type(valor).__name__}")


def percorrer(
    colecoes: Iterable[Any], saida: dict[str, Any], contagem: Counter[str], limite: int
) -> None:
    """Percorre coleções e subcoleções, inclusive sob documentos "pai" que não existem."""
    for colecao in colecoes:
        # list_documents() também devolve pais sem campos (ex.: tenants/{id});
        # stream() não devolve e o export sairia incompleto sem avisar.
        for ref in colecao.list_documents():
            snapshot = ref.get()
            if snapshot.exists:
                if len(saida) >= limite:
                    raise LimiteExcedido(f"Mais de {limite} documentos; nada foi gravado.")
                saida[ref.path] = serializar(snapshot.to_dict())
                contagem[colecao.id] += 1
            percorrer(ref.collections(), saida, contagem, limite)


def dentro_de_repositorio_git(caminho: Path) -> bool:
    return any((pasta / ".git").exists() for pasta in (caminho, *caminho.parents))


def gravar(destino: Path, projeto: str, documentos: dict[str, Any], agora: datetime) -> Path:
    """Grava o arquivo com permissão só para o dono, sem sobrescrever export anterior."""
    destino.mkdir(parents=True, exist_ok=True, mode=0o700)
    arquivo = destino / f"firestore-{projeto}-{agora:%Y%m%dT%H%M%SZ}.json"
    conteudo = {
        "projeto": projeto,
        "exportadoEm": agora.isoformat(),
        "totalDocumentos": len(documentos),
        "documentos": documentos,
    }
    descritor = os.open(arquivo, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descritor, "w", encoding="utf-8") as saida:
        json.dump(conteudo, saida, ensure_ascii=False, indent=2, sort_keys=True)
    return arquivo


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export manual do Firestore (DO-14).")
    parser.add_argument("--projeto", required=True, help="ID do projeto Firebase")
    parser.add_argument("--destino", required=True, type=Path, help="Pasta fora do Git")
    parser.add_argument("--limite", type=int, default=5000, help="Teto de documentos")
    args = parser.parse_args(argv)

    if args.limite <= 0:
        print("ERRO: --limite deve ser maior que zero.", file=sys.stderr)
        return 2

    destino = args.destino.expanduser().resolve()
    if dentro_de_repositorio_git(destino):
        print("ERRO: o destino está dentro de um repositório Git.", file=sys.stderr)
        return 2

    from google.cloud import firestore  # import tardio: os testes não precisam do SDK

    emulador = os.getenv("FIRESTORE_EMULATOR_HOST")
    documentos: dict[str, Any] = {}
    contagem: Counter[str] = Counter()
    try:
        cliente = firestore.Client(project=args.projeto)
        percorrer(cliente.collections(), documentos, contagem, args.limite)
    except LimiteExcedido as erro:
        print(f"ERRO: {erro}", file=sys.stderr)
        return 3

    if not documentos:
        print("ERRO: nenhum documento encontrado; nada foi gravado.", file=sys.stderr)
        return 4

    arquivo = gravar(destino, args.projeto, documentos, datetime.now(UTC))

    # Confere o que foi para o disco, não o que está em memória.
    bruto = arquivo.read_bytes()
    relido = json.loads(bruto)
    if relido["documentos"] != documentos:
        print("ERRO: o arquivo relido difere do que foi lido do banco.", file=sys.stderr)
        return 5

    # Só números e hash no terminal: nada aqui identifica pessoas.
    origem = f"emulador ({emulador})" if emulador else "Firestore real"
    print(f"Origem:     {origem}")
    print(f"Arquivo:    {arquivo}")
    print(f"Documentos: {len(documentos)}")
    for nome, total in sorted(contagem.items()):
        print(f"  {nome}: {total}")
    print(f"SHA-256:    {hashlib.sha256(bruto).hexdigest()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
