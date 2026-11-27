-- Teste automático (SQL puro) das migrações 1023 e 1024: registo de empresa pela avaliação, sugestões públicas,
-- fusão de duplicados e índice por nome normalizado. Falha (ON_ERROR_STOP) se alguma verificação não se cumprir.
--
-- Como correr (PostgreSQL 15+ com as migrações 1000–1024 já aplicadas numa base de testes, mais os stubs de
-- supabase/tests/seguranca/stubs.sql se a base não for Supabase):
--     psql -v ON_ERROR_STOP=1 -d <base_de_testes> -f supabase/tests/clientes.sql
-- Todas as alterações são feitas numa transação que termina em ROLLBACK.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.deve_falhar(p_sql text, p_padrao text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ~* p_padrao THEN RETURN; END IF;
    RAISE EXCEPTION 'falhou com a mensagem errada: % (esperado: %)', SQLERRM, p_padrao;
  END;
  RAISE EXCEPTION 'devia ter falhado (%): %', p_padrao, p_sql;
END $f$;

INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'admin@x'), ('00000000-0000-0000-0000-0000000000a3', 'op@x');
INSERT INTO public.profiles (id, name, email, role, active, allowed_pages) VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'Admin', 'admin@x', 'ADMIN', true, '{}'),
  ('00000000-0000-0000-0000-0000000000a3', 'Op', 'op@x', 'OPERATIONAL', true, '{clients}');
INSERT INTO public.services (name, code, status) VALUES ('Limpeza', 'LMP', 'ACTIVE');
INSERT INTO public.clients (company_name, internal_code, status) VALUES
  ('Sonangol E.P.', 'CLI-1', 'ACTIVE'), ('Banco Velho', 'CLI-2', 'INACTIVE'), ('Unitel S.A.', 'CLI-3', 'ACTIVE'),
  ('Banco BAI', 'CLI-4', 'ACTIVE');
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;

-- ---------- Sugestões públicas (anónimo) ----------
SELECT set_config('request.jwt.claims', '{"sub":"","role":"anon"}', true);
SET LOCAL ROLE anon;
DO $t$ BEGIN
  ASSERT (SELECT count(*) FROM public.suggest_public_company_names('son')) = 1, 'son → Sonangol';
  ASSERT (SELECT company_name FROM public.suggest_public_company_names('SONANGOL ep')) = 'Sonangol E.P.', 'ignora maiúsculas e pontuação';
  ASSERT (SELECT company_name FROM public.suggest_public_company_names('unitel sa')) = 'Unitel S.A.', 'unitel sa → Unitel S.A.';
  ASSERT (SELECT company_name FROM public.suggest_public_company_names('bai')) = 'Banco BAI', 'meio do nome';
  ASSERT (SELECT count(*) FROM public.suggest_public_company_names('so')) = 0, 'menos de 3 caracteres não sugere';
  ASSERT (SELECT count(*) FROM public.suggest_public_company_names('%%%')) = 0, 'curingas não listam a base';
  ASSERT (SELECT count(*) FROM public.suggest_public_company_names('velho')) = 0, 'inativas não aparecem';
  ASSERT (SELECT count(*) FROM public.suggest_public_company_names(NULL)) = 0, 'nulo';
  ASSERT (SELECT count(*) FROM public.clients) = 0, 'o anónimo não lê a tabela de clientes (RLS)';
END $t$;
-- o anónimo não pode fundir
SELECT pg_temp.deve_falhar($q$SELECT public.merge_clients(gen_random_uuid(), gen_random_uuid())$q$, 'permission denied');
RESET ROLE;

-- ---------- Avaliações para o registo ----------
SELECT set_config('request.jwt.claims', '{"sub":"","role":"anon"}', true);
SET LOCAL ROLE anon;
SELECT public.submit_evaluation(jsonb_build_object('clientName', n, 'serviceId', (SELECT id FROM public.services LIMIT 1),
  'satisfactionRating', 4, 'npsScore', 9, 'comment', 'ok', 'staffName', 'Tec Um'))
FROM unnest(ARRAY['Empresa Nova, Lda', 'empresa nova lda', 'Banco Velho', 'Outra Coisa']) n;
RESET ROLE;

-- Operacional não regista; admin regista só com o nome
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a3","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.deve_falhar($q$SELECT public.register_client_for_evaluation((SELECT id FROM public.evaluations WHERE client_name_input = 'Outra Coisa'), '{"companyName":"Outra Coisa"}')$q$, 'Acesso negado');
SELECT pg_temp.deve_falhar($q$SELECT public.merge_clients((SELECT id FROM public.clients WHERE internal_code='CLI-1'), (SELECT id FROM public.clients WHERE internal_code='CLI-3'))$q$, 'Acesso negado');
RESET ROLE;

SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $t$
DECLARE r jsonb; r2 jsonb;
BEGIN
  r := public.register_client_for_evaluation((SELECT id FROM public.evaluations WHERE client_name_input = 'Empresa Nova, Lda'), '{"companyName":"  Empresa   Nova, Lda "}');
  ASSERT (r->>'created')::boolean, 'criou';
  ASSERT r->>'clientName' = 'Empresa Nova, Lda', 'nome limpo';
  ASSERT (r->'client'->>'email') IS NULL AND (r->'client'->>'phone') IS NULL, 'opcionais vazios = NULL';
  r2 := public.register_client_for_evaluation((SELECT id FROM public.evaluations WHERE client_name_input = 'empresa nova lda'), '{"companyName":"EMPRESA NOVA LDA"}');
  ASSERT NOT (r2->>'created')::boolean AND r2->>'clientId' = r->>'clientId', 'mesmo nome reutiliza';
  ASSERT (SELECT count(*) FROM public.clients WHERE company_name ILIKE 'empresa nova%') = 1, 'sem duplicado';
END $t$;
SELECT pg_temp.deve_falhar($q$SELECT public.register_client_for_evaluation((SELECT id FROM public.evaluations WHERE client_name_input='Banco Velho'), '{"companyName":"Banco Velho"}')$q$, 'inativa');
SELECT pg_temp.deve_falhar($q$SELECT public.register_client_for_evaluation((SELECT id FROM public.evaluations WHERE client_name_input='Outra Coisa'), '{"companyName":"Outra Coisa","email":"mau"}')$q$, 'e-mail');
SELECT pg_temp.deve_falhar($q$SELECT public.register_client_for_evaluation((SELECT id FROM public.evaluations WHERE client_name_input='Outra Coisa'), '{"companyName":"A"}')$q$, 'entre 2 e 200');

-- ---------- Fusão ----------
RESET ROLE;
INSERT INTO public.clients (company_name, internal_code, nif, status, contracted_services) VALUES ('Chevron Angola', 'CLI-10', '5417000001', 'ACTIVE', '{A}');
INSERT INTO public.clients (company_name, internal_code, email, phone, sector, status, contracted_services) VALUES ('CHEVRON ANGOLA LDA', 'CLI-11', 'a@chevron.ao', '+244 923 000 000', 'Petróleo', 'ACTIVE', '{A,B}');
INSERT INTO public.activities (title, client_id) SELECT 'Visita', id FROM public.clients WHERE internal_code = 'CLI-11';
INSERT INTO public.client_goals (client_id, title) SELECT id, 'Meta CSAT' FROM public.clients WHERE internal_code = 'CLI-11';
INSERT INTO public.evaluations (reference, client_id, client_name, client_name_input, service_name, satisfaction_rating, nps_score)
  SELECT 'AVAL-T1', id, company_name, company_name, 'Limpeza', 4, 9 FROM public.clients WHERE internal_code = 'CLI-11';
INSERT INTO public.evaluations (reference, client_id, client_name, client_name_input, service_name, satisfaction_rating, nps_score, finalized_at, finalized_by, final_classification, technical_score)
  SELECT 'AVAL-T2', id, company_name, company_name, 'Limpeza', 4, 9, now(), 'admin@x', 'POSITIVE', 80 FROM public.clients WHERE internal_code = 'CLI-11';

SET LOCAL ROLE authenticated;
SELECT pg_temp.deve_falhar($q$SELECT public.merge_clients((SELECT id FROM public.clients WHERE internal_code='CLI-10'), (SELECT id FROM public.clients WHERE internal_code='CLI-10'))$q$, 'duas empresas diferentes');
DO $t$
DECLARE r jsonb; k_id uuid := (SELECT id FROM public.clients WHERE internal_code = 'CLI-10');
BEGIN
  r := public.merge_clients(k_id, (SELECT id FROM public.clients WHERE internal_code = 'CLI-11'));
  ASSERT (r->>'evaluationsMoved')::int = 1 AND (r->>'homologatedKept')::int = 1 AND (r->>'activitiesMoved')::int = 1 AND (r->>'goalsMoved')::int = 1, 'moveu o que podia';
  ASSERT (r->>'removedKept')::boolean, 'duplicada mantida só pelo histórico homologado';
  ASSERT (SELECT status FROM public.clients WHERE internal_code = 'CLI-11') = 'INACTIVE', 'duplicada inativa';
  ASSERT (SELECT company_name FROM public.clients WHERE internal_code = 'CLI-11') LIKE '%[fundida em CLI-10]', 'duplicada renomeada';
  ASSERT (SELECT nif FROM public.clients WHERE internal_code = 'CLI-11') IS NULL, 'duplicada sem NIF';
  ASSERT (SELECT nif FROM public.clients WHERE id = k_id) = '5417000001', 'mantém o NIF';
  ASSERT (SELECT email FROM public.clients WHERE id = k_id) = 'a@chevron.ao', 'completa o e-mail';
  ASSERT (SELECT sector FROM public.clients WHERE id = k_id) = 'Petróleo', 'completa o sector';
  ASSERT (SELECT contracted_services FROM public.clients WHERE id = k_id) @> '{A,B}', 'junta serviços';
  ASSERT (SELECT notes FROM public.clients WHERE id = k_id) LIKE '%Fundida com%', 'nota da fusão';
  ASSERT (SELECT client_id FROM public.evaluations WHERE reference = 'AVAL-T1') = k_id, 'pendente passou';
  ASSERT (SELECT client_name FROM public.evaluations WHERE reference = 'AVAL-T1') = 'Chevron Angola', 'pendente: nome novo';
  ASSERT (SELECT client_id FROM public.evaluations WHERE reference = 'AVAL-T2') <> k_id, 'homologada não se toca';
  ASSERT (SELECT client_name FROM public.evaluations WHERE reference = 'AVAL-T2') = 'CHEVRON ANGOLA LDA', 'homologada: nome histórico intacto';
  ASSERT (SELECT count(*) FROM public.activities WHERE client_id = k_id) = 1 AND (SELECT count(*) FROM public.client_goals WHERE client_id = k_id) = 1, 'atividade e meta';
  -- sem homologadas: a duplicada é mesmo eliminada
  INSERT INTO public.clients (company_name, internal_code) VALUES ('Zeta Servicos', 'CLI-20'), ('ZETA SERVIÇOS LDA', 'CLI-21');
  r := public.merge_clients((SELECT id FROM public.clients WHERE internal_code = 'CLI-20'), (SELECT id FROM public.clients WHERE internal_code = 'CLI-21'));
  ASSERT NOT (r->>'removedKept')::boolean AND NOT EXISTS (SELECT 1 FROM public.clients WHERE internal_code = 'CLI-21'), 'sem histórico: eliminada';
END $t$;
SELECT pg_temp.deve_falhar($q$SELECT public.merge_clients((SELECT id FROM public.clients WHERE internal_code='CLI-10'), gen_random_uuid())$q$, 'não foi encontrada');
RESET ROLE;

-- ---------- Índice por nome normalizado ----------
DO $t$ BEGIN
  ASSERT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'clients_company_name_norm_key'), 'índice criado';
END $t$;
SELECT pg_temp.deve_falhar($q$INSERT INTO public.clients (company_name, internal_code) VALUES ('SONANGOL e.p', 'CLI-99')$q$, 'duplicate key|clients_company_name_norm_key');

ROLLBACK;
\echo 'OK: todas as verificações de clientes (1023/1024) passaram'
