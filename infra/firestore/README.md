# Exportação manual do Cloud Firestore (`DO-14`)

Script somente leitura para gerar uma cópia local (JSON) do Cloud Firestore antes da demonstração, sem usar o export gerenciado do Google Cloud (que exige o plano Blaze, vedado pela **ADR 0010 — Plano Custo Zero**).

## O que o script faz

- Percorre todas as coleções e subcoleções usando `list_documents()`, capturando também subcoleções sob documentos "pai" sem campos (como `tenants/{tenantId}`).
- Serializa tipos do Firestore (`timestamp`, `bytes`, `geopoint`, `referencia`) sem perder o tipo original.
- Aplica teto de segurança (`--limite`, padrão `5000`) para proteger a cota diária do plano Spark.
- Recusa gravar o arquivo dentro de qualquer repositório Git.
- Grava o JSON com permissão `0600` (somente o dono lê/escreve), sem sobrescrever backups anteriores, e relê o arquivo do disco para confirmar integridade.
- Imprime no terminal apenas origem, caminho, contagens por coleção e `SHA-256` (sem dados pessoais).

## 1. Como testar localmente (emulador do Compose)

Com o ambiente local no ar e populado pelo `seed`:

```bash
docker compose up -d --build --wait
docker compose --profile seed run --rm seed

FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 \
uv run --project apps/api python infra/firestore/exportar_firestore.py \
  --projeto demo-habilita \
  --destino ~/habilita-backups
```

## 2. Como executar contra o banco real (produção)

1. Crie uma conta de serviço **somente leitura** no projeto Firebase (`habilita-eb7ca`) com o papel **Cloud Datastore Viewer** (`roles/datastore.viewer`).
2. Salve a chave JSON **fora** de qualquer repositório Git e restrinja a permissão:
   ```bash
   chmod 600 ~/chaves/firestore-readonly.json
   ```
3. Garanta que `FIRESTORE_EMULATOR_HOST` **não** esteja definida no terminal e execute:
   ```bash
   unset FIRESTORE_EMULATOR_HOST
   GOOGLE_APPLICATION_CREDENTIALS=~/chaves/firestore-readonly.json \
   uv run --project apps/api python infra/firestore/exportar_firestore.py \
     --projeto habilita-eb7ca \
     --destino ~/habilita-backups
   ```
4. Registre na evidência apenas: **data**, **quantidade por coleção**, **SHA-256** e **onde o arquivo está guardado** (sem colar caminho que exponha dados pessoais, conteúdo do JSON ou chave).
5. Se a conta/chave somente leitura não for mais usada após o backup, exclua a chave no console do Google Cloud e apague o arquivo local.

## Regras de segurança

- **Nunca** versione o arquivo exportado nem a chave da conta de serviço no Git, nem cole em issues, PRs ou chat.
- **Nunca** execute o `seed` do projeto contra o Firestore de produção.
- **Nunca** teste restauração na produção; qualquer teste de restauração deve ocorrer exclusivamente contra o emulador local.
