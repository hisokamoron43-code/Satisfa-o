-- ============================================================================
-- 1023 — Registar a empresa cliente a partir da avaliação
-- Migração nova. Não altera as migrações 1000–1022 (não faz UPDATE em avaliações existentes).
--
-- Contexto: a empresa presta serviços a clientes que ainda não estão na base de dados e eles também
-- avaliam. O cliente escreve o nome da empresa no formulário público (texto livre). Quando o RH/Administrador
-- vai associar a avaliação a uma empresa e a empresa ainda não existe, pode registá-la nesse momento.
--
-- register_client_for_evaluation(avaliação, dados):
--   • só o NOME da empresa é obrigatório; NIF, contacto, e-mail, telefone, morada, cidade, sector e notas
--     são opcionais (só são validados se forem preenchidos);
--   • cria a empresa E associa a avaliação numa única transação (ou faz as duas coisas, ou nenhuma);
--   • não cria duplicados: se já existir uma empresa ATIVA com o mesmo nome (sem diferenças de maiúsculas,
--     acentos, pontuação), reutiliza-a e devolve created = false; se existir INATIVA, recusa e indica-o;
--   • gera o código interno (CLI-XXXXXX) e regista na empresa de onde veio (referência da avaliação);
--   • bloqueio por nome dentro da transação: dois utilizadores a registar a mesma empresa ao mesmo tempo
--     não criam duas.
-- Depende de public.sicsc_norm_text (migração 1020).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.register_client_for_evaluation(p_evaluation_id uuid, p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_eval    public.evaluations%ROWTYPE;
  v_client  public.clients%ROWTYPE;
  v_email   text := public.current_user_email();
  v_name    text := btrim(regexp_replace(COALESCE(p_data ->> 'companyName', ''), '\s+', ' ', 'g'));
  v_norm    text;
  v_nif     text := NULLIF(btrim(COALESCE(p_data ->> 'nif', '')), '');
  v_contact text := NULLIF(btrim(COALESCE(p_data ->> 'contactPerson', '')), '');
  v_mail    text := NULLIF(btrim(COALESCE(p_data ->> 'email', '')), '');
  v_phone   text := NULLIF(btrim(COALESCE(p_data ->> 'phone', '')), '');
  v_address text := NULLIF(btrim(COALESCE(p_data ->> 'address', '')), '');
  v_city    text := COALESCE(NULLIF(btrim(COALESCE(p_data ->> 'city', '')), ''), 'Luanda');
  v_sector  text := NULLIF(btrim(COALESCE(p_data ->> 'sector', '')), '');
  v_extra   text := NULLIF(btrim(COALESCE(p_data ->> 'notes', '')), '');
  v_notes   text;
  v_code    text;
  v_other   text;
  v_created boolean := false;
BEGIN
  IF COALESCE(public.current_user_role()::text, '') NOT IN ('ADMIN', 'HR', 'DIRECTOR') THEN
    RAISE EXCEPTION 'Acesso negado: apenas ADMIN, HR ou DIRECTOR podem registar clientes a partir de avaliações.';
  END IF;

  -- Só o nome é obrigatório; o resto só é validado se tiver sido preenchido.
  IF length(v_name) < 2 OR length(v_name) > 200 THEN
    RAISE EXCEPTION 'O nome da empresa deve ter entre 2 e 200 caracteres.';
  END IF;
  IF v_nif IS NOT NULL AND v_nif !~ '^[0-9]{9,14}$' THEN
    RAISE EXCEPTION 'O NIF deve ter entre 9 e 14 dígitos (ou deixe em branco).';
  END IF;
  IF v_mail IS NOT NULL AND v_mail !~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' THEN
    RAISE EXCEPTION 'O e-mail não é válido (ou deixe em branco).';
  END IF;
  IF v_phone IS NOT NULL AND v_phone !~ '^\+?[0-9 ()-]{7,20}$' THEN
    RAISE EXCEPTION 'O telefone não é válido (ou deixe em branco).';
  END IF;
  IF v_contact IS NOT NULL AND (length(v_contact) < 2 OR length(v_contact) > 100) THEN
    RAISE EXCEPTION 'A pessoa de contacto deve ter entre 2 e 100 caracteres (ou deixe em branco).';
  END IF;

  v_norm := public.sicsc_norm_text(v_name);
  IF v_norm = '' THEN
    RAISE EXCEPTION 'O nome da empresa deve conter letras ou números.';
  END IF;

  -- Um registo de cada vez por nome (evita duplicados quando dois utilizadores registam a mesma empresa).
  PERFORM pg_advisory_xact_lock(hashtext('sicsc:cliente:' || v_norm));

  SELECT * INTO v_eval FROM public.evaluations WHERE id = p_evaluation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Avaliação não encontrada.'; END IF;
  IF v_eval.finalized_at IS NOT NULL THEN RAISE EXCEPTION 'Avaliação já homologada é imutável.'; END IF;
  IF v_eval.client_id IS NOT NULL THEN
    RAISE EXCEPTION 'Esta avaliação já está associada a uma empresa cliente.';
  END IF;

  -- Já existe uma empresa com este nome?
  SELECT * INTO v_client
  FROM public.clients
  WHERE public.sicsc_norm_text(company_name) = v_norm
  ORDER BY (status = 'ACTIVE') DESC, created_at
  LIMIT 1;

  IF FOUND THEN
    IF v_client.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Já existe uma empresa inativa com este nome («%»). Reative-a na página de Clientes e associe-a.', v_client.company_name;
    END IF;
    -- empresa ativa com o mesmo nome: reutiliza, não duplica
  ELSE
    IF v_nif IS NOT NULL THEN
      SELECT company_name INTO v_other FROM public.clients WHERE nif = v_nif LIMIT 1;
      IF FOUND THEN
        RAISE EXCEPTION 'O NIF % já pertence a outra empresa («%»).', v_nif, v_other;
      END IF;
    END IF;

    v_notes := format('Registado a partir da avaliação %s em %s (nome escrito pelo cliente: «%s»).',
                      v_eval.reference, to_char(now(), 'DD/MM/YYYY'),
                      COALESCE(NULLIF(btrim(v_eval.client_name_input), ''), v_name));
    IF v_extra IS NOT NULL THEN v_notes := v_extra || E'\n' || v_notes; END IF;

    -- Código interno único (CLI-XXXXXX)
    LOOP
      v_code := 'CLI-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.clients WHERE internal_code = v_code);
    END LOOP;

    INSERT INTO public.clients (
      company_name, internal_code, contact_person, email, phone, nif, address, city, sector, notes,
      contracted_services, status
    ) VALUES (
      v_name, v_code, v_contact, v_mail, v_phone, v_nif, v_address, v_city, v_sector, v_notes,
      '{}', 'ACTIVE'
    ) RETURNING * INTO v_client;

    v_created := true;
    PERFORM public.log_audit_event('CREATE', 'clients', v_client.id::text, 'SUCCESS',
      format('Cliente %s registado a partir da avaliação %s', v_client.company_name, v_eval.reference), v_email);
  END IF;

  UPDATE public.evaluations
  SET client_id = v_client.id, client_name = v_client.company_name, updated_at = now()
  WHERE id = p_evaluation_id;

  PERFORM public.log_audit_event('UPDATE', 'evaluations', p_evaluation_id::text, 'SUCCESS',
    format('Avaliação %s associada ao cliente oficial %s%s', v_eval.reference, v_client.company_name,
           CASE WHEN v_created THEN ' (registado nesse momento)' ELSE ' (já existia)' END), v_email);

  RETURN jsonb_build_object(
    'success', true,
    'created', v_created,
    'evaluationId', p_evaluation_id,
    'clientId', v_client.id,
    'clientName', v_client.company_name,
    'client', to_jsonb(v_client)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_client_for_evaluation(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_client_for_evaluation(uuid, jsonb) TO authenticated;
