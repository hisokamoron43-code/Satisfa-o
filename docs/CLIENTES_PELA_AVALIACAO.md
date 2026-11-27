# Empresas clientes criadas a partir da avaliação

## Regra de negócio
A empresa tem uma base grande de clientes, mas também presta serviços a empresas que **não estão na base de dados**, e elas avaliam
o serviço. O formulário público só pede o **nome da empresa** (texto livre). Por isso uma empresa pode nascer de duas maneiras:

1. **Página de Clientes** — «Novo cliente» ou «Importar em lote».
2. **Avaliação** — quando o RH/Administrador associa a avaliação a uma empresa e a empresa ainda não existe.

Em qualquer das duas, **a única coisa obrigatória é o nome** (2 a 200 caracteres, com pelo menos uma letra ou número).
NIF, pessoa de contacto, e-mail, telefone, morada, cidade, sector, contrato, serviços e notas são **opcionais**: só são validados se
forem preenchidos e podem ser completados mais tarde.

## Fluxo ao associar uma avaliação
O nome que o cliente escreveu fica sempre guardado em `evaluations.client_name_input` (histórico e auditoria).

| Situação | O que o RH vê |
|---|---|
| Nome igual ou muito provável (`EXACT` / `AUTO`) | Empresa já escolhida; basta confirmar |
| Há candidatas razoáveis (`SUGGEST`) | Sugestões com a percentagem; ligação discreta «A empresa não está na lista? Registar…» |
| Nada parecido (`NONE`) | Caixa em destaque: **«A empresa … ainda não está na base de dados. Deseja registá-la agora?»** → **Sim, registar empresa** / Não, escolher outra da lista |

Ao clicar em «Sim», aparece o nome (editável, já preenchido) e, opcionalmente, «+ Adicionar mais dados». O botão **Registar empresa e
associar** cria a empresa e associa a avaliação **numa só operação**.

Depois de registar, se houver mais avaliações pendentes com o mesmo nome, aparece «Associar também as N».

O mesmo painel (`src/components/clients/RegistarEmpresaDaAvaliacao.tsx`) é usado nas três páginas onde se associa uma empresa:
**Avaliações** (modal de associação), **Recursos Humanos** (homologação) e **Análise de Avaliação** (pré-requisitos).

## Sem duplicados
Antes de criar, o nome é comparado com **todas** as empresas (ativas e inativas), ignorando maiúsculas, acentos e pontuação:

| Resultado | Comportamento |
|---|---|
| Já existe uma empresa **ativa** com o mesmo nome | Não cria outra: associa a avaliação à existente |
| Existe, mas está **inativa** | Propõe reativá-la e associá-la (na página de Clientes, pede para reativar) |
| Existe uma empresa **muito parecida** (≥ 88 %, ex.: «Unitel» vs «Unitel S.A.») | Pede confirmação «É outra empresa, registar mesmo assim» |
| Nada parecido | Cria |

Na base de dados, a função faz o mesmo controlo e usa um bloqueio por nome dentro da transação, por isso dois utilizadores a registar
a mesma empresa ao mesmo tempo não criam duas. O NIF, quando indicado, também não pode pertencer a outra empresa.

## Base de dados — migração `1023_registar_cliente_pela_avaliacao.sql`
Função `register_client_for_evaluation(p_evaluation_id uuid, p_data jsonb)`:

- Só `ADMIN`, `HR` e `DIRECTOR` (as mesmas permissões de `associate_evaluation_client`); `anon` não tem execução.
- Recusa avaliação homologada (imutável) ou já associada.
- Gera o código interno `CLI-XXXXXX` e escreve nas notas a origem: «Registado a partir da avaliação AVAL-0004 em 27/11/2026…».
- Escreve na auditoria a criação da empresa e a associação.
- Devolve `{ success, created, clientId, clientName, client }` (`created = false` quando reutilizou uma empresa existente).
- Depende de `sicsc_norm_text` (migração 1020). Não faz `UPDATE` em avaliações existentes.

**Ordem de aplicação:** … → 1020 → 1021 → 1022 → **1023** → **1024**.

Se a 1023 ainda não tiver sido executada, a aplicação deteta que a função não existe e usa o caminho em dois passos
(`insertClientInDb` + `associate_evaluation_client`). Funciona, mas sem a garantia de transação única.

## Sugestões no formulário público (migração 1024)
Ao escrever o nome da empresa, o cliente vê as empresas já registadas que contêm o que escreveu (a partir de 3 letras, máximo 6) e
escolhe com um toque ou com as setas e Enter. Ignora maiúsculas, acentos, pontuação e espaços: «unitel sa» encontra «Unitel S.A.».
Se a empresa não aparece, escreve o nome completo e o RH regista-a depois. Só são devolvidos nomes (ver «Sugestões públicas» em
`docs/SEGURANCA_CORRECOES.md`). A pesquisa é por parte do nome; não corrige erros de escrita («Sonagol» não encontra «Sonangol»).

## Registar várias empresas novas de uma vez
No ecrã de Avaliações, o botão **«Registar N empresa(s) nova(s)»** abre a lista dos nomes que nenhuma empresa cadastrada reconhece,
já agrupados («Chevron», «CHEVRON LDA» contam como uma). Cada nome pode ser corrigido e desmarcado antes de registar. Depois,
«Associar … empresa(s) automaticamente» liga as restantes avaliações com o mesmo nome.

## Duplicados: identificar e fundir
Botão **«Duplicados (N)»** na página de Clientes: agrupa empresas com o mesmo nome (sem maiúsculas, acentos, pontuação nem Lda/S.A.) ou
o mesmo NIF; sugere qual fica (ativa, com mais avaliações, mais completa, mais antiga). A ficha da empresa também avisa quando
há um possível duplicado. Ao renomear uma empresa, a verificação de duplicados volta a correr.

Fundir (`merge_clients`): passa as avaliações **pendentes**, atividades e metas para a empresa que fica, completa os dados em falta
(NIF, contacto, e-mail, telefone, morada, sector, contrato, serviços) e escreve uma nota. **Avaliações homologadas são imutáveis**,
nem o vínculo à empresa pode mudar; por isso, se a duplicada tiver avaliações homologadas, não é apagada: fica **inativa**, sem NIF e
renomeada «… [fundida em CLI-xxxx]», só para preservar esse histórico. Sem homologadas, é eliminada. A ação não se desfaz.

## Índice único
A 1024 cria `clients_company_name_norm_key` (nome normalizado único) quando a base não tem duplicados. Se tiver, emite um aviso e não o
cria; depois de fundir os duplicados, voltar a executar a 1024 (é idempotente) cria o índice.

## Correções ao cadastro (página de Clientes)
- E-mail deixou de ser obrigatório.
- Telefone/e-mail vazios gravam-se como `NULL`. Antes, `''` era recusado pela verificação de formato da base de dados, o que
  fazia falhar a criação de qualquer cliente sem telefone. Ao editar, também é possível apagar o e-mail/telefone.
- Código interno aleatório e verificado (antes `CLI-<data em base 36>` podia repetir).
- Filtro **«Com dados em falta»** e aviso «cadastro por completar» na lista, para completar as empresas registadas à pressa.

## Ficheiros
| Ficheiro | Papel |
|---|---|
| `src/services/clientRegistration.ts` | Lógica pura: validação (só o nome obrigatório), código, verificação de duplicados, dados em falta |
| `src/services/supabaseService.ts` | `registerClientForEvaluationViaRpc`; correções de gravação de opcionais vazios |
| `src/context/AppContext.tsx` | `registerClientForEvaluation` (RPC + alternativa em dois passos) |
| `src/components/clients/RegistarEmpresaDaAvaliacao.tsx` | `RegistarEmpresaOferta` e `AssociarEmpresaPanel` |
| `src/components/ui/SearchableSelect.tsx` | Nova opção `maxVisible` para listas grandes |
| `supabase/migrations/1023_registar_cliente_pela_avaliacao.sql` | Função de registo + associação atómica |
| `supabase/migrations/1024_sugestoes_fusao_indice_clientes.sql` | Sugestões públicas, fusão de duplicados, índice por nome normalizado |
| `src/components/forms/CompanyNameAutocomplete.tsx` | Campo com sugestões no formulário público |
| `src/components/clients/DuplicadosModal.tsx` | Identificar e fundir duplicados |
| `src/components/clients/RegistarEmpresasEmLote.tsx` | Registar várias empresas novas de uma vez |
| `supabase/tests/clientes.sql` | Teste SQL autónomo das migrações 1023 e 1024 |
| `tests/clientes.test.mjs`, `tests/migracoes.test.mjs` | Testes da lógica e da migração |

## Como foi verificado
- `npm run test:clientes` (9), `test:logic` (81) e `tests/migracoes.test.mjs` (5) passam.
- `supabase/tests/clientes.sql` corre contra um PostgreSQL com as migrações aplicadas e termina em ROLLBACK (ver cabeçalho do ficheiro).
- A migração 1023 foi aplicada em PostgreSQL 16 a seguir às 1000–1022 e a função testada com: perfil sem permissão, anónimo, só nome,
  mesmo nome com outra grafia, empresa inativa, e-mail/telefone/NIF inválidos, nome inválido, dados completos, avaliação já associada e NIF duplicado.
- Não foi possível executar `npm run lint`/`build` (sem acesso à rede para instalar dependências): a verificação de tipos foi feita
  com declarações mínimas para as bibliotecas externas. Convém correr `npm ci && npm run lint && npm run build` antes de publicar.
