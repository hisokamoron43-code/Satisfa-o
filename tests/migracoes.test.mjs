// Verificações estáticas das migrações (não precisam de base de dados).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ler = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8');
// Remove comentários de linha para não confundir texto explicativo com SQL executável
const semComentarios = (sql) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

test('1020: não faz UPDATE em avaliações existentes (as homologadas são imutáveis)', () => {
  const sql = semComentarios(ler('1020_atribuicao_por_confirmacao.sql'));
  // O UPDATE dentro de confirm_evaluation_attribution (função) é permitido; um UPDATE solto no topo não.
  const foraDeFuncoes = sql.replace(/\$\$[\s\S]*?\$\$/g, '');
  assert.ok(!/UPDATE\s+public\.evaluations/i.test(foraDeFuncoes), 'UPDATE solto em public.evaluations na 1020');
  assert.match(sql, /attribution_confirmed boolean NOT NULL DEFAULT true/i);
  assert.match(sql, /ALTER COLUMN attribution_confirmed SET DEFAULT false/i);
});

test('1022: a re-homologação exige motivo e guarda o histórico', () => {
  const sql = semComentarios(ler('1022_rehomologacao_com_motivo.sql'));
  assert.match(sql, /length\(v_reason\) < 10/);
  assert.match(sql, /INSERT INTO public\.evaluation_homologations/);
  assert.match(sql, /CHECK \(length\(btrim\(superseded_reason\)\) >= 10\)/);
  assert.match(sql, /v_role NOT IN \('ADMIN', 'HR'\)/);
  assert.match(sql, /txid_current\(\)/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON public\.evaluation_homologations/);
});

test('1021: protege a configuração do login', () => {
  const sql = semComentarios(ler('1021_reposicao_configuracao_login.sql'));
  assert.match(sql, /BEFORE TRUNCATE ON public\.login_settings/);
  assert.match(sql, /BEFORE DELETE ON public\.login_settings/);
});

test('1023: regista a empresa a partir da avaliação (só o nome é obrigatório, sem duplicados, atómico)', () => {
  const sql = semComentarios(ler('1023_registar_cliente_pela_avaliacao.sql'));
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.register_client_for_evaluation\(p_evaluation_id uuid, p_data jsonb\)/);
  assert.match(sql, /NOT IN \('ADMIN', 'HR', 'DIRECTOR'\)/);
  assert.match(sql, /length\(v_name\) < 2 OR length\(v_name\) > 200/);
  // só o nome é obrigatório: os opcionais vazios viram NULL e só se validam se preenchidos
  assert.match(sql, /v_mail IS NOT NULL AND v_mail !~\*/);
  assert.match(sql, /v_phone IS NOT NULL AND v_phone !~/);
  assert.match(sql, /v_nif IS NOT NULL AND v_nif !~/);
  // sem duplicados: bloqueio por nome normalizado, empresa inativa recusada
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('sicsc:cliente:'/);
  assert.match(sql, /sicsc_norm_text\(company_name\) = v_norm/);
  assert.match(sql, /Já existe uma empresa inativa/);
  // imutabilidade: avaliação homologada ou já associada não se altera
  assert.match(sql, /v_eval\.finalized_at IS NOT NULL/);
  assert.match(sql, /v_eval\.client_id IS NOT NULL/);
  // não faz UPDATE solto em avaliações existentes; anon sem execução
  const foraDeFuncoes = sql.replace(/\$\$[\s\S]*?\$\$/g, '');
  assert.ok(!/UPDATE\s+public\.evaluations/i.test(foraDeFuncoes));
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.register_client_for_evaluation\(uuid, jsonb\) FROM PUBLIC, anon/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.register_client_for_evaluation\(uuid, jsonb\) TO authenticated/);
});

test('1024: sugestões públicas limitadas, fusão segura e índice por nome normalizado', () => {
  const sql = semComentarios(ler('1024_sugestoes_fusao_indice_clientes.sql'));
  // sugestões: só nomes, só ativas, mínimo 3 caracteres, máximo 6, anon pode executar
  assert.match(sql, /RETURNS TABLE \(company_name text\)/);
  assert.match(sql, /length\(v_q\) < 3/);
  assert.match(sql, /c\.status = 'ACTIVE'/);
  assert.match(sql, /LIMIT 6/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.suggest_public_company_names\(text\) TO anon, authenticated/);
  // fusão: permissões, bloqueio ordenado, homologadas nunca alteradas, anon sem execução
  assert.match(sql, /NOT IN \('ADMIN', 'HR', 'DIRECTOR'\)/);
  assert.match(sql, /ORDER BY id FOR UPDATE/);
  assert.match(sql, /WHERE client_id = r\.id AND finalized_at IS NULL/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.merge_clients\(uuid, uuid\) FROM PUBLIC, anon/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.merge_clients\(uuid, uuid\) TO authenticated/);
  // índice: só se não houver duplicados
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS clients_company_name_norm_key/);
  assert.match(sql, /IF v_dups > 0 THEN/);
});
