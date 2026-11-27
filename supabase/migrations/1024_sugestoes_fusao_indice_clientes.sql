-- ============================================================================
-- 1024 — Sugestões de empresas no formulário público, fusão de duplicados e índice por nome normalizado
-- Migração nova. Não altera as migrações 1000–1023. Depende de public.sicsc_norm_text (1020).
--
-- 1) suggest_public_company_names(texto): para o formulário público (sem login) sugerir empresas já cadastradas
--    enquanto o cliente escreve, para não ter de escrever o nome todo e para evitar variações do mesmo nome.
--    Devolve SÓ o nome (sem id, contactos, NIF…), só empresas ativas, no máximo 6, e só a partir de 3 caracteres,
--    para não permitir listar a base de clientes.
-- 2) merge_clients(manter, remover): junta duas empresas duplicadas. Passa as avaliações, atividades e metas da empresa
--    removida para a que fica, completa os dados em falta e elimina a duplicada. As avaliações já homologadas são
--    imutáveis (nem o vínculo à empresa pode mudar), por isso ficam onde estão: se a duplicada tiver avaliações
--    homologadas, não é eliminada; fica INATIVA e renomeada («… [fundida em CLI-xxxx]») só para preservar esse histórico.
-- 3) Índice único por nome normalizado (sem maiúsculas/acentos/pontuação): só é criado se a base de dados ainda não tiver
--    duplicados; caso tenha, fica por criar com um aviso e depois de fundir os duplicados basta voltar a executar esta migração.
-- ============================================================================

-- 1) Sugestões públicas -------------------------------------------------------
CREATE OR REPLACE FUNCTION public.suggest_public_company_names(p_query text)
RETURNS TABLE (company_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  -- compara sem espaços: «unitel sa» encontra «Unitel S.A.» e «bai» encontra «Banco BAI»
  v_q text := replace(public.sicsc_norm_text(left(COALESCE(p_query, ''), 100)), ' ', '');
BEGIN
  IF length(v_q) < 3 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT c.company_name
  FROM public.clients c
  WHERE c.status = 'ACTIVE'
    AND replace(public.sicsc_norm_text(c.company_name), ' ', '') LIKE '%' || v_q || '%'
  ORDER BY
    (replace(public.sicsc_norm_text(c.company_name), ' ', '') LIKE v_q || '%') DESC,
    length(c.company_name),
    c.company_name
  LIMIT 6;
END;
$$;

REVOKE ALL ON FUNCTION public.suggest_public_company_names(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.suggest_public_company_names(text) TO anon, authenticated;

-- 2) Fusão de duplicados -------------------------------------------------------
CREATE OR REPLACE FUNCTION public.merge_clients(p_keep_id uuid, p_remove_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  k public.clients%ROWTYPE;
  r public.clients%ROWTYPE;
  v_email text := public.current_user_email();
  v_evals integer := 0;
  v_hom   integer := 0;
  v_acts  integer := 0;
  v_goals integer := 0;
  v_note  text;
BEGIN
  IF COALESCE(public.current_user_role()::text, '') NOT IN ('ADMIN', 'HR', 'DIRECTOR') THEN
    RAISE EXCEPTION 'Acesso negado: apenas ADMIN, HR ou DIRECTOR podem fundir empresas.';
  END IF;
  IF p_keep_id IS NULL OR p_remove_id IS NULL OR p_keep_id = p_remove_id THEN
    RAISE EXCEPTION 'Escolha duas empresas diferentes para fundir.';
  END IF;

  -- bloqueia as duas por ordem de id (evita bloqueios cruzados entre duas fusões simultâneas)
  PERFORM 1 FROM public.clients WHERE id IN (p_keep_id, p_remove_id) ORDER BY id FOR UPDATE;
  SELECT * INTO k FROM public.clients WHERE id = p_keep_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'A empresa que fica não foi encontrada.'; END IF;
  SELECT * INTO r FROM public.clients WHERE id = p_remove_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'A empresa a fundir não foi encontrada (pode já ter sido fundida).'; END IF;

  -- avaliações ainda não homologadas passam para a empresa que fica; as homologadas são imutáveis e não se tocam
  UPDATE public.evaluations
  SET client_id = k.id, client_name = k.company_name, updated_at = now()
  WHERE client_id = r.id AND finalized_at IS NULL;
  GET DIAGNOSTICS v_evals = ROW_COUNT;
  SELECT count(*) INTO v_hom FROM public.evaluations WHERE client_id = r.id AND finalized_at IS NOT NULL;

  UPDATE public.activities SET client_id = k.id WHERE client_id = r.id;
  GET DIAGNOSTICS v_acts = ROW_COUNT;

  UPDATE public.client_goals SET client_id = k.id WHERE client_id = r.id;
  GET DIAGNOSTICS v_goals = ROW_COUNT;

  IF v_hom = 0 THEN
    DELETE FROM public.clients WHERE id = r.id;
  ELSE
    -- mantém o registo só pelo histórico homologado: inativo, sem NIF e com o nome distinto
    UPDATE public.clients
    SET status = 'INACTIVE', nif = NULL,
        company_name = left(r.company_name, 150) || ' [fundida em ' || k.internal_code || ']',
        notes = COALESCE(NULLIF(btrim(notes), '') || E'\n', '') || format('Fundida em «%s» (%s). Mantida apenas pelas %s avaliações homologadas.', k.company_name, k.internal_code, v_hom)
    WHERE id = r.id;
  END IF;

  v_note := format('Fundida com «%s» (%s) em %s.', r.company_name, r.internal_code, to_char(now(), 'DD/MM/YYYY'));

  -- completa só o que a empresa que fica não tinha; e-mail e telefone só se tiverem formato válido
  UPDATE public.clients SET
    nif            = COALESCE(nif, r.nif),
    contact_person = COALESCE(NULLIF(btrim(contact_person), ''), NULLIF(btrim(r.contact_person), '')),
    email          = COALESCE(NULLIF(btrim(email), ''),
                       CASE WHEN r.email ~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' THEN r.email END),
    phone          = COALESCE(NULLIF(btrim(phone), ''),
                       CASE WHEN r.phone ~ '^\+?[0-9 ()-]{7,20}$' THEN r.phone END),
    address        = COALESCE(NULLIF(btrim(address), ''), NULLIF(btrim(r.address), '')),
    sector         = COALESCE(NULLIF(btrim(sector), ''), NULLIF(btrim(r.sector), '')),
    contract_start = COALESCE(contract_start, r.contract_start),
    contract_end   = COALESCE(contract_end, r.contract_end),
    contracted_services = (SELECT COALESCE(array_agg(DISTINCT s), '{}') FROM unnest(contracted_services || r.contracted_services) AS s),
    notes          = CASE WHEN notes IS NULL OR btrim(notes) = '' THEN v_note ELSE notes || E'\n' || v_note END
  WHERE id = k.id
  RETURNING * INTO k;

  PERFORM public.log_audit_event('UPDATE', 'clients', k.id::text, 'SUCCESS',
    format('Empresa «%s» (%s) fundida em «%s» (%s): %s avaliações, %s atividades, %s metas movidas; %s homologadas mantidas', r.company_name, r.internal_code,
           k.company_name, k.internal_code, v_evals, v_acts, v_goals, v_hom), v_email);

  RETURN jsonb_build_object(
    'success', true,
    'keptId', k.id,
    'removedId', r.id,
    'evaluationsMoved', v_evals,
    'homologatedKept', v_hom,
    'removedKept', v_hom > 0,
    'activitiesMoved', v_acts,
    'goalsMoved', v_goals,
    'client', to_jsonb(k)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.merge_clients(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.merge_clients(uuid, uuid) TO authenticated;

-- 3) Índice único por nome normalizado (só se não houver duplicados) -------------------
DO $$
DECLARE
  v_dups integer;
BEGIN
  SELECT count(*) INTO v_dups FROM (
    SELECT 1 FROM public.clients GROUP BY public.sicsc_norm_text(company_name) HAVING count(*) > 1
  ) d;

  IF v_dups > 0 THEN
    RAISE NOTICE 'Índice clients_company_name_norm_key NÃO criado: existem % grupo(s) de empresas com o mesmo nome normalizado. Funda-as na página de Clientes («Duplicados») e execute esta migração de novo.', v_dups;
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS clients_company_name_norm_key ON public.clients (public.sicsc_norm_text(company_name));
  END IF;
END $$;
