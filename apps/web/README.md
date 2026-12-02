# apps/web — Frontend do Habilita

Interface web do Habilita desenvolvida com React, TypeScript (modo `strict`) e Vite.

Em produção, os arquivos compilados (`dist/`) são estáticos e hospedados no Firebase Hosting (não existe contêiner Docker de produção para o frontend).

## Como rodar com Docker (recomendado)

O servidor de desenvolvimento do Vite sobe automaticamente via Compose:

```bash
docker compose up -d web
```

Acesse em: [http://localhost:5173](http://localhost:5173).

- O código em `src/` é montado em modo leitura e reflete as alterações na tela na hora (Hot Module Replacement).
- As chamadas para `/api/*` passam pelo proxy do Vite e são direcionadas internamente para `http://api:8000/*`.
- As dependências (`node_modules`) ficam isoladas dentro da imagem e não são sobrescritas pelo volume local.

> **Dica para o VS Code / editor:** Para ter autocompletar e tipagem no editor sem precisar de Node na sua máquina hospedeira, a pasta `apps/web/node_modules/` pode ser sincronizada a partir do contêiner:
>
> ```bash
> docker run --rm -v "$PWD/apps/web":/host habilita-web:dev cp -rp /app/node_modules /host/
> ```

Para rodar verificações de qualidade dentro do contêiner:

```bash
docker compose exec web sh -c "npm run lint && npm run typecheck && npm run format:check && npm run build"
```

## Como rodar sem Docker (opcional)

Pré-requisitos: Node.js 24 LTS e `npm`.

1. Instale as dependências:

   ```bash
   npm ci
   ```

2. Se a API estiver rodando localmente (seja no Docker ou na sua máquina na porta 8000), defina o destino do proxy:

   ```bash
   export API_PROXY_TARGET=http://localhost:8000
   npm run dev
   ```

3. Scripts de verificação e build:
   ```bash
   npm run lint          # ESLint (flat config com typescript-eslint, proibido any)
   npm run typecheck     # Checagem rigorosa de tipos TypeScript (tsc --noEmit)
   npm run format:check  # Verificação de estilo com Prettier
   npm run format        # Formatação automática de código com Prettier
   npm run build         # Build estático de produção
   ```

## Tipos da API

O frontend usa os tipos gerados do OpenAPI em `src/lib/openapi.generated.ts`. Rode os comandos abaixo na pasta `apps/web/`. [Revisão do OpenAPI](https://github.com/projeto-habilita/habilita-docs/blob/7f93f39c51b30b5ce70a24e5f4f765c4e9e00770/openapi.yaml)

```bash
npm exec --yes --package=openapi-typescript@7.13.0 -- openapi-typescript https://raw.githubusercontent.com/projeto-habilita/habilita-docs/7f93f39c51b30b5ce70a24e5f4f765c4e9e00770/openapi.yaml --output src/lib/openapi.generated.ts
npm exec -- prettier --write src/lib/openapi.generated.ts
```

Para atualizar o contrato, troque a revisão no comando e no link. O gerador é executado sob demanda e fica fora das dependências do frontend. Os tipos descrevem o contrato, enquanto os validadores conferem as respostas em execução.

### Diferenças observadas na J2

| Ponto                                                                  | OpenAPI                              | API local                                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Papel em `POST /trabalhadores` e `POST /trabalhadores/{id}/documentos` | `admin_contratante` e `terceirizada` | As duas rotas também incluem `analista_sst` na verificação de papel. Os formulários seguem o OpenAPI.              |
| Nome do tipo documental nas pendências de alocação                     | `tipoDocumentoNome`                  | A resposta usa `tipoNome`. O semáforo continua lendo o campo recebido.                                             |
| Formato do CPF de entrada                                              | Onze dígitos ou formato pontuado     | O servidor remove caracteres que não são dígitos antes da validação. O formulário usa os dois formatos do OpenAPI. |

Em cadastro como administrador, o seletor usa os registros do tenant retornados por `GET /terceirizadas`. A rota de cadastro hoje exige o ID da terceirizada para esse perfil e o repassa ao repositório sem conferir sua existência no catálogo. Para o perfil terceirizada, a rota usa a claim da sessão e a interface omite esse campo.

As evidências e os resultados da validação local do CP4 estão no [roteiro da J2](tests/evidencias/README.md).
