# Progresso — sessão autónoma de 08/12/2026

Sessão de desenvolvimento sem acções em produção, sem escrita no staging, sem migrações nem merges. O staging foi lido só com SELECT, pelo MCP só de leitura. Os números abaixo vêm dessa leitura de 08/12/2026, 22:27Z.

## PRs

| PR | Prioridade | Estado | Conteúdo |
|---|---|---|---|
| #88 | P0 | Pronto para merge, CI verde | Cron às 08:17 de Londres (GMT/BST); medição do atraso do GitHub com aviso acima de 2 h; testes que executam a porta horária em bash |
| #93 | P0/P3 | CI verde | Vigia diário do agendamento, só de leitura (`actions: read`); `::error` se a recolha da semana não ocorrer |
| #91 | P1 | CI verde | Pré-visualização da associação de venues (só leitura), com o porquê por actividade; escrita segura preparada e **não executada**; `venue_source_item_id` nos itens u3a novos |
| #89 | P2 | CI verde | Triagem da fila no servidor: prontas / atenção / não elegíveis (definição do PO) |
| #90 | P2 | CI verde, empilhado no #89 | Admin: separadores com contagens e painel de revisão numa só página (← / →) |
| #92 | P2 | CI verde, empilhado no #89 e com o #91 | Propostas de venue (só leitura) na triagem |
| #94 | P3 | CI verde (engine e Admin) | Dashboard: novas por execução; "sem novidades" distinto de "falhada"; só as fontes do produto |
| #95 | P3 | CI verde | Ingestão: mudanças na fonte em itens já em staging (só reporte) |
| #97 | P2 | Empilhado: #90 + #92 | Painel: venue proposto e aprovação **humana** do venue no mesmo ecrã (dois cliques) |
| #98 | P3 | Empilhado: #97 (último da pilha) | Proposta automática de elegibilidade nos itens u3a novos e na triagem (só proposta; nunca "pronta") |

Ordem de merge sugerida:
1. #88 e #93.
2. #91.
3. #89.
4. #90, #92, #97 e #98 (pilha).
5. #94 e #95, que são independentes dos anteriores.

**Integração verificada localmente.** Os 10 ramos de código e este de documentação, fundidos por esta ordem sobre a `main` `1ed4d9a` num ramo temporário que não foi enviado:
- **sem conflitos**: o conflito do #98 com o #92 e o #97 ficou resolvido no próprio #98;
- `tsc` do engine e do Admin limpo;
- **144 ficheiros, 2738 testes passam** (3 skipped, como antes).

## Evidência e números reais

### Agendamento (P0)
O disparo de segunda, 07/12, não se perdeu: chegou **13h37** atrasado.
- Execução 47925035914, às 21:37Z, com a escrita em `success`.
- O disparo BST (execução 47912137031) ficou bloqueado pela porta, como previsto.

O vigia (#93), testado com estas execuções reais:

| Data simulada | Veredicto |
|---|---|
| 08/12 | ok |
| Segunda 14/12, sem execução | pendente |
| Terça 15/12, sem execução | **falta** (saída 1) |

### Venues (P1)
148 pendentes; 27 venues: 25 `pending_review`, ETNA `approved`, Greenwood `promoted`.

| Resultado | Actividades |
|---|---|
| Associação segura | **39**: 13 a venues já aprovados (ETNA 10, Greenwood 3) e 26 com o venue por aprovar |
| Rever | 0 |
| Sem venue existente | 109: 52 só localidade (ex.: "Teddington"), 38 sem local na fonte, 19 sem venue correspondente |

- Os 15 venues pendentes que desbloqueiam associações incluem Park Hotel Teddington (6), All Hallows' Church (3) e Whitton Community Centre (3).
- Local partilhado: St Mary's Church e The Twickenham Club (TW1 3NJ, mesmas coordenadas).

**Causa do problema:** o Entity Resolution só usa venues aprovados (2 de 27) e nunca correu sobre esta fila. Além disso, metade das menções são localidades.

### Triagem (P2)
- **Defeito corrigido:** os 132 grupos u3a pendentes não têm datas, só a recorrência em texto, e ficavam todos com "sem horário".
- Hoje, quase toda a fila fica em "Precisam de atenção":
  - 60+ provável mas não confirmado, na maioria das u3a;
  - venue por associar.
- A triagem mostra o motivo concreto de cada actividade; o painel permite rever e decidir sem mudar de página.

## O que fica bloqueado

| Bloqueio | Porquê | O que é preciso |
|---|---|---|
| Gravar as 13 associações seguras a venues aprovados | Escrita no staging | Autorização do PO; comando no #91: `--apply --confirm=staging` |
| Associar aos 15 venues pendentes | Decisão de âmbito | Aprovar os venues primeiro, ou autorizar `--incluir-venues-pendentes` |
| Alias "ETNA Community Centre" → ETNA | Dado a confirmar | Confirmação do PO |
| Pós-check da 0035 (DELETE/TRUNCATE false, 4 políticas) | SQL na produção (PO) | Correr a consulta do runbook e registar |
| FiSH | HTTP 403 nos runners do GitHub | Não se contorna; correr localmente com autorização |
| Age UK | Termos de reutilização | Autorização da organização |

## Decisões do PO
1. Merges, pela ordem sugerida.
2. Custos por confirmar: hoje são uma verificação, não um bloqueio. Quase nenhum registo u3a tem custo da actividade (a quota de associação já é conhecida).
3. Séries sem datas futuras (ex.: FiSH sem recolha desde 05/12): ficam em "atenção", não em "não elegível".
4. Actualizar automaticamente o conteúdo de itens que mudaram na fonte: hoje só é reportado.

## Próxima prioridade recomendada
1. Integrar #88, #93 e #91.
2. Autorizar a escrita das 13 associações seguras.
3. Rever os 15 venues pendentes pela ordem de impacto do relatório. A seguir, confirmar 60+ nos grupos u3a com o painel do #90; é esse o bloqueio que resta para a fila ficar "pronta".

## Continuação a 09/12/2026 (depois do reinício)

Nada foi integrado, gravado no staging ou feito na produção. O staging foi lido só com SELECT.

| PR | O que mudou | Estado |
|---|---|---|
| **#99** (novo) | O teste de rollback tinha a data 2026-12-07 fixa e `archive()` usa o relógio real: a suite falhava desde 09/12 em `main` e em todos os PRs. Só o teste muda. | CI verde. **Integrar primeiro** |
| #91 | Plano de escrita exacto; `--esperado=<N>` obrigatório; pós-verificação; `--desfazer`. A re-ingestão não desfaz associações (`ON CONFLICT DO NOTHING`; o ER só relê `unresolved`/`ambiguous`). | CI verde |
| #95 | Pendentes que a fonte já não traz: removidas, ou agora excluídas pelo colector (com o motivo). Opt-in só para u3a; recolha incompleta ou suspeita = "não verificado". | CI verde |
| **#100** (novo, sobre o #98) | Revisão 60+ em lote: decisão humana, um registo de auditoria por actividade, tudo ou nada, nunca muda `proposal_status`. | CI verde |
| #96 | `FILA-REVISAO-RICHMOND-2026-12-09.md`: elegibilidade u3a contra o staging e ordem de trabalho. | CI verde |

**Verificações**
- #88, #93 e #91 são independentes entre si. Com o #99, a integração local dos quatro passa (2683 testes).
- Integração local de todos os ramos (11), num ramo temporário que não foi enviado: sem conflitos; typecheck do Engine e do Admin limpos; 2769 testes passam.

**Factos novos**
- O staging não mudou desde 07/12.
- As 13 associações seguras reais: ETNA (Chess, Drama Group The 3rd Act, IT Help, Mahjong, Philosophy, Politics and Current Affairs 1, Scrabble 1, **Seated Exercise**, Tomorrow's World, Writer's Circle) e Greenwood (Men's e Women's Social Group, Parkinson's Exercise Class).
- **Seated Exercise** tem 60+ confirmado por um humano. Com o #92 aparece logo em "Prontas" (simulado com `triageActivity`). Para ser publicável, falta gravar a associação.
- O dataset auditado cobre 133 das 134 u3a pendentes, sem URLs mudados. A excepção é `group:1251`, Writer's Circle (item novo).
- O instantâneo de 08/12 em `venues-real` tem ids pseudonimizados; os números reais confirmam-se no staging.
