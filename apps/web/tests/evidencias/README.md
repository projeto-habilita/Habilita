# Evidências da J2 no Checkpoint 4

As capturas da FE-05 e da FE-10 usam contas e trabalhadores fictícios no Chrome, com a API local, Firebase Auth Emulator, Firestore Emulator e Supabase Storage local. Os campos de CPF e o e-mail da sessão foram ocultados nas capturas. Os arquivos originais da primeira rodada permanecem na pasta ignorada `node_modules/.cp4/`.

## Integração local

| Cenário                                         | Resultado observado                                             | Evidência                                                  |
| ----------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------- |
| Cadastrar trabalhador como administrador        | Catálogo do tenant carregado, `201` e nova consulta da listagem | [Cadastro](cp4-j2-01-cadastro.png)                         |
| Tentar cadastrar o mesmo CPF                    | `409` e mensagem de duplicidade                                 | [CPF duplicado](cp4-j2-02-duplicado.png)                   |
| Vincular o trabalhador ao contrato compatível   | `201` e vínculo visível no detalhe                              | [Vínculo](cp4-j2-03-vinculo.png)                           |
| Enviar PDF e JPG fictícios                      | `201` por documento e status `PENDENTE` no detalhe              | [Documentos pendentes](cp4-j2-04-documentos-pendentes.png) |
| Selecionar arquivo de 4.400.001 bytes           | Mensagem de tamanho antes do envio                              | [Arquivo grande](cp4-j2-05-arquivo-grande.png)             |
| Selecionar arquivo inválido com extensão `.pdf` | Mensagem de formato antes do envio                              | [Formato inválido](cp4-j2-06-formato-invalido.png)         |
| Entrar como analista                            | Consulta de detalhes com o cadastro e os formulários ausentes   | [Analista](cp4-j2-07-analista.png)                         |
| Entrar como porteiro                            | J2 indisponível                                                 | [Porteiro](cp4-j2-08-porteiro.png)                         |

O fluxo também passou com a conta da terceirizada, do cadastro ao PDF `PENDENTE`. A listagem foi consultada após ambos os cadastros e duas submissões consecutivas geraram um único `POST` por cadastro. O formulário rejeitou CPF inválido antes de enviar. Uma chamada separada confirmou `400` na API. Chamadas autenticadas diretas confirmaram `413` e `415` para os mesmos casos de arquivo rejeitados na interface.

Para o ensaio, use a opção **Cadastrar trabalhador**, abra **Ver detalhes** na linha criada, vincule um contrato da mesma terceirizada e anexe um PDF ou JPG fictício. Confira o documento na lista **Documentos enviados**. Para repetir com uma conta terceirizada, use um CPF fictício diferente e confira que o formulário usa a empresa da sessão sem incluir o campo no corpo da requisição.

## Testes automatizados

`npm test` executa 27 testes. Os 10 testes novos de cadastro verificam dígitos do CPF, limites do nome, escopo da terceirizada, paginação do catálogo, JSON autenticado e mensagens de erro. Os testes de chamadas HTTP usam respostas simuladas. Os 17 testes anteriores continuam cobrindo a J2, a FE-10 e a visibilidade das jornadas por perfil.
