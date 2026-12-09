# Fila de revisão Richmond — elegibilidade 60+ e ordem de trabalho (09/12/2026)

**Origem dos números:** staging, só SELECT, a 09/12/2026. Os dados não mudaram desde a última criação (07/12, 17:42 UTC).
**Dataset auditado:** `richmond-u3a-60plus.v1.json` (verificado a 26/11).
**Nada foi gravado, aprovado ou rejeitado.**

## Estado real

| | |
|---|---|
| Pendentes (`pending_review`) | **148**: u3a 134, FiSH 11, Greenwood 3 |
| Revisões humanas 60+ registadas | 3: FLexercise (promovida), Parkinson's Exercise Class (`unclear`), **Seated Exercise (`confirmed_60plus`, verificada a 06/12, válida até 04/06/2027)** |
| Venues associados | 1 (FLexercise); as outras 148 estão `unresolved` |
| Prontas para aprovação hoje | **0**: nenhuma tem ao mesmo tempo 60+ confirmado e venue |

## u3a: o dataset auditado contra o staging

- 133 das 134 pendentes u3a estão no dataset, com a mesma chave (fonte, id, URL). Nenhum URL mudou desde a auditoria.
- A excepção é `group:1251` (Writer's Circle), o item novo da ingestão de 07/12. Não tem avaliação e precisa de revisão individual.

| Classe no dataset | Disponibilidade | Actividades |
|---|---|---|
| `likely_suitable` | aberta | 86 |
| `likely_suitable` | lista de espera | 32 |
| `likely_suitable` | fechada | 5 |
| `likely_suitable` | desconhecida | 1 |
| `unclear` | aberta | 7 |
| `unsuitable` | aberta | 1 |
| `confirmed_60plus` | lista de espera | 1 (Seated Exercise; também tem revisão humana) |

## Ordem de trabalho recomendada (cada passo é decisão do PO)

1. **Seated Exercise é a primeira "pronta".** Já tem 60+ confirmado por um humano. Está entre as 13 associações seguras ao ETNA (já aprovado).
   - Com o #92 integrado, aparece logo em "Prontas para aprovação", com a verificação "venue proposto: ETNA (associação segura, ainda por gravar)". Simulei-o com `triageActivity`.
   - Para ser publicável, a associação tem de ser gravada (`--apply --confirm=staging --esperado=13`, #91). Ficam então só as verificações: lista de espera e custos.
   - As outras 12 (Chess, Drama Group The 3rd Act, IT Help, Mahjong, Philosophy, Politics and Current Affairs 1, Scrabble 1, Tomorrow's World, Writer's Circle; Greenwood: Men's e Women's Social Group, Parkinson's) ficam com o venue resolvido, à espera do 60+.
2. **Decisão de política para os 124 `likely_suitable`.** A auditoria concluiu que a u3a não tem limite de idade. Por isso "60+ confirmado" só por ser u3a **não** é automático (Issue #60).
   - **Se o PO aceitar** a evidência da organização para um subconjunto (por exemplo, actividades de baixo impacto), a revisão em lote (#100) regista-a em até 50 por vez, com um registo de auditoria por actividade.
   - **Se não aceitar**, estes grupos ficam como "provável", fora de "pronta".
3. **Revisão individual (9):**
   - 6 páginas com pouca informação: Scrabble 1, Current Affairs 2, Book Group-Fiction & Non-Fiction, German Intermediate/Advanced, French Advanced 3, Skiffle.
   - Wandsworth U3A - Putney Strollers (é de outra u3a).
   - Writer's Circle (item novo).
   - Parkinson's Exercise Class (`unclear` por um humano).
4. **Candidatas a rejeição** (só o humano rejeita):
   - "?Could you start a new Group?" (`unsuitable`: é um apelo, não uma actividade).
   - December Christmas Pub Lunch: evento único de Dezembro; sai sozinho para "não elegíveis" quando a data passar.
5. **Fechadas (5):** French -Intermed Conversation1, Italian-Conversation Intermediate, Play Reading, Spanish Conversation Intermed 2 e Book Group-Literature 2. Não aceitam membros: ficam em "atenção" até a fonte mudar.
6. **FiSH (11) e Greenwood sociais (2):** não auditados. Precisam de revisão 60+ individual. A FiSH continua bloqueada (403) para novas recolhas.

## Qualidade dos dados a confirmar na fonte

- `group:398`: o título é "Law and Justice", mas o URL é `.../u3a_groups/simply-social-twickenham/`. A u3a parece ter reaproveitado a página de outro grupo. Uma revisão humana feita hoje fica válida para este URL, mesmo que o grupo mude. Confirmar na fonte antes de rever.

## O que a sessão de 09/12 acrescentou para esta fila

- **#91:** plano de escrita exacto e `--esperado=<N>` obrigatório; pós-verificação e `--desfazer`.
- **#100:** revisão 60+ em lote (decisão humana, um registo por actividade, tudo ou nada).
- **#99:** o teste de rollback caducou a 09/12. Corrigido; deve ser integrado primeiro.
