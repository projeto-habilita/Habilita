"""Teste propositalmente falho para demonstrar bloqueio do pipeline CI (GT-02).

NÃO FAZER MERGE: evidência da issue projeto-habilita/habilita-docs#57.
"""

from __future__ import annotations


def test_gt02_demo_pipeline_bloqueia_falha() -> None:
    """Falha intencional para comprovar que api-testes e ci-ok bloqueiam o merge."""
    resultado_esperado = "pipeline-deve-bloquear"
    assert resultado_esperado == "merge-nao-permitido"
