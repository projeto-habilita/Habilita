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

Na entrega da FE-05, `npm test` executou 27 testes. Os 10 testes de cadastro verificam dígitos do CPF, limites do nome, escopo da terceirizada, paginação do catálogo, JSON autenticado e mensagens de erro. Os testes de chamadas HTTP usam respostas simuladas. Os 17 testes anteriores continuam cobrindo a J2, a FE-10 e a visibilidade das jornadas por perfil.

## FE-07 e FE-09

O frontend mostra a operação em andamento imediatamente. Após **2 segundos** de espera contínua, informa que o serviço está demorando para responder. A consulta pública de referência a `/healthz` respondeu em aproximadamente **0,55 s**. Uma resposta rápida fica abaixo do limiar e permite distinguir a espera prolongada sem exibir o aviso em toda consulta. Essa medição é uma amostra pontual e não estima a latência de um cold start real.

O prazo de **30 segundos por requisição** cobre o token Firebase, o HTTP e a leitura do corpo. O aviso antecipado dá espaço para recuperar de uma espera prolongada sem encerrar a tentativa no primeiro sinal de demora. Consultas paginadas que exigem várias chamadas aplicam o prazo a cada chamada. A checagem global de `/healthz` é independente do login e das jornadas. Em uma escrita cujo resultado ficou incerto, a interface pede que se confira se a operação foi registrada antes de repetir.

| Cenário em Chrome com respostas controladas      | Resultado                                                                                                    | Evidência                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| Segurar a resposta de `/healthz` por mais de 2 s | Login, J2 e J3 continuaram disponíveis. O aviso apareceu e sumiu ao liberar a resposta.                      | [Espera prolongada](fe-07-espera-prolongada.png) |
| Devolver HTTP 503 na listagem da J2              | Alerta de indisponibilidade. A nova tentativa pelo teclado recuperou a listagem com foco no título da seção. | [API indisponível](fe-09-api-indisponivel.png)   |
| Segurar a resposta da listagem da J2 por 30 s    | A interface exibiu timeout, recuperou a listagem na nova tentativa e descartou a resposta anterior.          | [Timeout](fe-09-timeout.png)                     |

O ensaio interceptou as chamadas HTTP no navegador com dados fictícios e passou pela interface de login e pelo SDK do Firebase. Também cobriu falha de rede, JSON inválido, lista vazia, cadastro, vínculo, semáforo e upload na J2, geração de link, aprovação, rejeição e fila vazia na J3, logout com consulta pendente, entrada como porteiro, foco de teclado e movimento reduzido. Na troca entre duas contas com o mesmo papel, os dados da primeira não reapareceram durante o carregamento da segunda nem após a liberação da resposta antiga. As capturas mostram somente os componentes necessários para a evidência.

A suíte passou a ter 36 testes. Os casos acrescentados cobrem respostas rápidas e lentas, timeout durante token, HTTP e leitura de um corpo em stream, propagação de cancelamento, descarte de respostas atrasadas, classificação de falhas, conflitos HTTP 409 específicos da J2 e recuperação após timeout.
