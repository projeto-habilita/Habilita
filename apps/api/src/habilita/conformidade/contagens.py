"""Cache e invalidação de contagens materializadas por contrato (`contagens/{contratoId}`).

Módulo isolado sem dependências de cadastros/trabalhadores para evitar ciclos de importação.
"""

from __future__ import annotations

from typing import Any

from google.cloud.firestore import Client as FirestoreClient

from habilita.config import get_settings

_BANCO_CONTAGENS: dict[str, dict[str, dict[str, Any]]] = {}


def invalidar_contagem_contrato(
    tenant_id: str,
    contrato_id: str,
    db: FirestoreClient | None = None,
) -> None:
    """Remove o snapshot em `contagens/{contratoId}` após mutação relevante."""
    if get_settings().app_env == "local":
        _BANCO_CONTAGENS.get(tenant_id, {}).pop(contrato_id, None)
    if db is not None:
        doc_ref = (
            db.collection("tenants")
            .document(tenant_id)
            .collection("contagens")
            .document(contrato_id)
        )
        if callable(getattr(type(doc_ref), "delete", None)):
            doc_ref.delete()


def invalidar_contagens_tenant(
    tenant_id: str,
    db: FirestoreClient | None = None,
) -> None:
    """Invalida snapshots de contagem do tenant quando documentos são revisados."""
    if get_settings().app_env == "local":
        _BANCO_CONTAGENS.pop(tenant_id, None)
    if db is not None:
        contagens_col = db.collection("tenants").document(tenant_id).collection("contagens")
        for snap in contagens_col.stream():
            ref = snap.reference
            if callable(getattr(type(ref), "delete", None)):
                ref.delete()
