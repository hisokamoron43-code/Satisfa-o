import React, { useEffect, useMemo, useState } from 'react';
import { Building2, CheckCircle2, AlertCircle, Plus, Sparkles } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import type { Client, Evaluation } from '../../types';
import { SearchableSelect } from '../ui/SearchableSelect';
import { descreverCorrespondencia, procurarEmpresa } from '../../services/clientMatching';
import {
  limparNomeEmpresa, validarNovoCliente, verificarNomeNovoCliente, type DadosOpcionaisCliente,
} from '../../services/clientRegistration';

/**
 * Associar uma avaliação a uma empresa — e registar a empresa na hora quando ela ainda não existe.
 *
 * A empresa presta serviços a muitos clientes que não estão na base de dados, e eles também avaliam.
 * O nome escrito no formulário público é texto livre. Aqui o RH:
 *   1. vê a empresa sugerida (se houver correspondência) e confirma; ou
 *   2. pesquisa na base de dados (pode ter milhares de empresas); ou
 *   3. se a empresa não existe, regista-a: só o NOME é obrigatório, o resto é opcional.
 * O nome original escrito pelo cliente fica sempre guardado na avaliação.
 */

type AvaliacaoMinima = Pick<Evaluation, 'id' | 'reference' | 'clientName' | 'clientNameInput' | 'clientId'>;

const nomeEscrito = (ev: AvaliacaoMinima) => (ev.clientNameInput || ev.clientName || '').trim();

// ---------------------------------------------------------------------------
// 1) Oferta de registo: «A empresa não existe. Deseja registá-la?»
// ---------------------------------------------------------------------------

interface OfertaProps {
  evaluation: AvaliacaoMinima;
  /**
   * true  → não há nenhuma empresa parecida: a pergunta «Deseja registar?» aparece em destaque.
   * false → há sugestões ou o utilizador está a pesquisar: aparece só uma ligação discreta.
   */
  destaque?: boolean;
  onDone?: (resultado: { client: Client; created: boolean }) => void;
}

export const RegistarEmpresaOferta: React.FC<OfertaProps> = ({ evaluation, destaque = false, onDone }) => {
  const { clients, evaluations, registerClientForEvaluation, associateEvaluationClient, toggleClientStatus } = useApp();

  const [aberto, setAberto] = useState(false);
  const [recusado, setRecusado] = useState(false);
  const [nome, setNome] = useState('');
  const [extras, setExtras] = useState<DadosOpcionaisCliente>({});
  const [maisDados, setMaisDados] = useState(false);
  const [confirmaOutra, setConfirmaOutra] = useState(false);
  const [aGravar, setAGravar] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<{ client: Client; created: boolean } | null>(null);
  const [outrasMsg, setOutrasMsg] = useState<string | null>(null);
  const [aAssociarOutras, setAAssociarOutras] = useState(false);

  // Ao mudar de avaliação, recomeça com o nome que o cliente escreveu.
  useEffect(() => {
    setAberto(false); setRecusado(false); setNome(limparNomeEmpresa(nomeEscrito(evaluation)));
    setExtras({}); setMaisDados(false); setConfirmaOutra(false); setErro(null);
    setResultado(null); setOutrasMsg(null);
  }, [evaluation.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const verificacao = useMemo(() => verificarNomeNovoCliente(nome, clients), [nome, clients]);
  const parecido = verificacao.tipo === 'PARECIDO';

  const campo = (k: keyof DadosOpcionaisCliente) => ({
    value: (extras[k] as string | undefined) ?? '',
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setExtras(prev => ({ ...prev, [k]: e.target.value })),
  });

  // Outras avaliações ainda sem empresa cujo nome escrito corresponde com segurança a esta empresa
  const outrasPendentes = useMemo(() => {
    if (!resultado) return [];
    return evaluations.filter(e => e.id !== evaluation.id && !e.clientId && (() => {
      const m = procurarEmpresa((e.clientNameInput || e.clientName || '').trim(), [resultado.client]);
      return (m.status === 'EXACT' || m.status === 'AUTO') && !!m.best;
    })());
  }, [resultado, evaluations, evaluation.id]);

  const registar = async () => {
    setErro(null);
    const invalido = validarNovoCliente(nome, extras);
    if (invalido) { setErro(invalido); return; }
    if (parecido && !confirmaOutra) { setErro('Há uma empresa muito parecida. Escolha-a na lista, ou marque «É outra empresa» para continuar.'); return; }

    setAGravar(true);
    try {
      if (verificacao.tipo === 'JA_EXISTE_INATIVO') {
        // Reativa a empresa existente em vez de criar outra com o mesmo nome.
        const r = await toggleClientStatus(verificacao.cliente.id);
        if (!r.success) { setErro(r.error || 'Não foi possível reativar a empresa.'); return; }
        const a = await associateEvaluationClient(evaluation.id, verificacao.cliente.id);
        if (!a.success) { setErro(a.error || 'Não foi possível associar a empresa.'); return; }
        const fim = { client: { ...verificacao.cliente, status: 'ACTIVE' as const }, created: false };
        setResultado(fim); onDone?.(fim);
        return;
      }
      const r = await registerClientForEvaluation(evaluation.id, { ...extras, companyName: nome });
      if (!r.success || !r.client) { setErro(r.error || 'Não foi possível registar a empresa.'); return; }
      const fim = { client: r.client, created: !!r.created };
      setResultado(fim);
      onDone?.(fim);
    } finally {
      setAGravar(false);
    }
  };

  const associarOutras = async () => {
    if (!resultado || outrasPendentes.length === 0) return;
    setAAssociarOutras(true);
    let ok = 0;
    for (const e of outrasPendentes) {
      const r = await associateEvaluationClient(e.id, resultado.client.id);
      if (r.success) ok++;
    }
    setAAssociarOutras(false);
    setOutrasMsg(`${ok} avaliação(ões) associada(s) a «${resultado.client.companyName}».`);
  };

  // ----- Depois de registar -----
  if (resultado) {
    return (
      <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 space-y-2">
        <p className="flex items-start gap-2 font-bold">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <span>
            {resultado.created
              ? <>Empresa «{resultado.client.companyName}» registada e associada a esta avaliação. Pode completar os restantes dados mais tarde, na página de Clientes.</>
              : <>Avaliação associada a «{resultado.client.companyName}», que já estava na base de dados.</>}
          </span>
        </p>
        {outrasMsg ? (
          <p className="font-semibold">{outrasMsg}</p>
        ) : outrasPendentes.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-emerald-200">
            <span>Há mais {outrasPendentes.length} avaliação(ões) pendente(s) com este nome.</span>
            <button type="button" onClick={associarOutras} disabled={aAssociarOutras}
              className="px-3 py-1 bg-emerald-700 text-white font-bold rounded-lg disabled:opacity-50">
              {aAssociarOutras ? 'A associar…' : `Associar também as ${outrasPendentes.length}`}
            </button>
          </div>
        )}
      </div>
    );
  }

  // ----- Fechado: pergunta em destaque ou ligação discreta -----
  if (!aberto) {
    if (destaque && !recusado) {
      return (
        <div className="p-3.5 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-950 space-y-2">
          <p className="flex items-start gap-2 font-bold">
            <Building2 className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span>A empresa «{nomeEscrito(evaluation) || '—'}» ainda não está na base de dados. Deseja registá-la agora?</span>
          </p>
          <p className="text-[11px] text-amber-900/80">Só o nome é obrigatório. Os restantes dados podem ser preenchidos depois.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setAberto(true)}
              className="px-3 py-1.5 bg-brand-dark text-white font-black rounded-lg flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5" /> Sim, registar empresa
            </button>
            <button type="button" onClick={() => setRecusado(true)}
              className="px-3 py-1.5 bg-white border border-amber-300 text-amber-950 font-bold rounded-lg">
              Não, escolher outra da lista
            </button>
          </div>
        </div>
      );
    }
    return (
      <button type="button" onClick={() => setAberto(true)}
        className="text-[11px] font-bold text-brand-dark hover:underline flex items-center gap-1">
        <Plus className="w-3 h-3" /> A empresa não está na lista? Registar «{limparNomeEmpresa(nomeEscrito(evaluation)) || 'nova empresa'}» como nova empresa
      </button>
    );
  }

  // ----- Formulário de registo -----
  return (
    <div className="p-3.5 bg-white border-2 border-brand-dark/40 rounded-xl text-xs space-y-3">
      <div className="flex items-center justify-between">
        <span className="font-black text-slate-900 uppercase text-[11px] flex items-center gap-1.5">
          <Building2 className="w-4 h-4 text-brand-dark" /> Registar nova empresa cliente
        </span>
        <button type="button" onClick={() => { setAberto(false); setRecusado(false); setErro(null); }} className="text-slate-400 hover:text-slate-700 font-bold">Cancelar</button>
      </div>

      <label className="block space-y-1">
        <span className="block text-[11px] font-bold text-slate-700 uppercase">Nome da empresa * <span className="normal-case font-medium text-slate-500">(único dado obrigatório)</span></span>
        <input value={nome} onChange={e => { setNome(e.target.value); setConfirmaOutra(false); }} maxLength={200}
          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white text-slate-900" />
      </label>

      {verificacao.tipo === 'JA_EXISTE' && (
        <p className="p-2.5 bg-sky-50 border border-sky-200 text-sky-900 rounded-lg">
          Já existe a empresa «{verificacao.cliente.companyName}» ({verificacao.cliente.internalCode}). Não vai ser criada outra: a avaliação será associada a essa.
        </p>
      )}
      {verificacao.tipo === 'JA_EXISTE_INATIVO' && (
        <p className="p-2.5 bg-amber-50 border border-amber-300 text-amber-950 rounded-lg">
          Já existe a empresa «{verificacao.cliente.companyName}», mas está <strong>inativa</strong>. Ao continuar, será reativada e associada a esta avaliação.
        </p>
      )}
      {verificacao.tipo === 'PARECIDO' && (
        <div className="p-2.5 bg-amber-50 border border-amber-300 text-amber-950 rounded-lg space-y-1.5">
          <p className="font-bold">Já existe uma empresa muito parecida:</p>
          <ul className="list-disc pl-4">
            {verificacao.candidatos.map(({ client, similarity }) => (
              <li key={client.id}>{client.companyName} <span className="font-mono text-[10px]">({client.internalCode} · {similarity}%)</span>{client.status !== 'ACTIVE' ? ' — inativa' : ''}</li>
            ))}
          </ul>
          <label className="flex items-center gap-2 font-semibold cursor-pointer">
            <input type="checkbox" className="accent-brand-dark" checked={confirmaOutra} onChange={e => setConfirmaOutra(e.target.checked)} />
            É outra empresa, registar mesmo assim
          </label>
        </div>
      )}

      <button type="button" onClick={() => setMaisDados(v => !v)} className="font-bold text-brand-dark hover:underline">
        {maisDados ? '− Ocultar dados opcionais' : '+ Adicionar mais dados (opcional)'}
      </button>
      {maisDados && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {([
            ['nif', 'NIF', 'text', 14], ['sector', 'Sector', 'text', 80],
            ['contactPerson', 'Pessoa de contacto', 'text', 100], ['email', 'E-mail', 'email', 254],
            ['phone', 'Telefone', 'text', 20], ['city', 'Cidade', 'text', 80],
          ] as const).map(([k, rotulo, tipo, max]) => (
            <label key={k} className="block space-y-1">
              <span className="block text-[11px] font-bold text-slate-700 uppercase">{rotulo}</span>
              <input type={tipo} maxLength={max} placeholder={k === 'city' ? 'Luanda' : undefined} {...campo(k)}
                className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white text-slate-900" />
            </label>
          ))}
          <label className="block space-y-1 sm:col-span-2">
            <span className="block text-[11px] font-bold text-slate-700 uppercase">Morada</span>
            <input maxLength={200} {...campo('address')} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white text-slate-900" />
          </label>
          <label className="block space-y-1 sm:col-span-2">
            <span className="block text-[11px] font-bold text-slate-700 uppercase">Notas</span>
            <textarea rows={2} maxLength={2000} {...campo('notes')} className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white text-slate-900" />
          </label>
        </div>
      )}

      {erro && (
        <p className="p-2.5 bg-red-50 text-red-700 border border-red-200 rounded-lg flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" /><span>{erro}</span>
        </p>
      )}

      <div className="flex justify-end">
        <button type="button" onClick={registar} disabled={aGravar || limparNomeEmpresa(nome).length < 2}
          className="px-4 py-2 bg-brand-dark text-white font-black rounded-lg disabled:opacity-40">
          {aGravar ? 'A gravar…'
            : verificacao.tipo === 'JA_EXISTE' ? 'Associar à empresa existente'
            : verificacao.tipo === 'JA_EXISTE_INATIVO' ? 'Reativar e associar'
            : 'Registar empresa e associar'}
        </button>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 2) Painel completo: sugestão + pesquisa + registo (usado em RH e Análise)
// ---------------------------------------------------------------------------

interface PainelProps {
  evaluation: AvaliacaoMinima;
  onAssociated?: (client: Client) => void;
  onError?: (mensagem: string) => void;
}

export const AssociarEmpresaPanel: React.FC<PainelProps> = ({ evaluation, onAssociated, onError }) => {
  const { clients, associateEvaluationClient } = useApp();
  const [escolhida, setEscolhida] = useState('');
  const [aAssociar, setAAssociar] = useState(false);

  const correspondencia = useMemo(
    () => procurarEmpresa(nomeEscrito(evaluation), clients, { limite: 3 }),
    [evaluation, clients],
  );

  useEffect(() => {
    // Correspondência clara (igual ou muito provável): vem já escolhida.
    setEscolhida((correspondencia.status === 'EXACT' || correspondencia.status === 'AUTO') && correspondencia.best ? correspondencia.best.client.id : '');
  }, [evaluation.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const opcoes = useMemo(
    () => clients.filter(c => c.status === 'ACTIVE').map(c => ({ value: c.id, label: c.companyName, hint: c.internalCode })),
    [clients],
  );

  const associar = async () => {
    if (!escolhida) return;
    setAAssociar(true);
    const r = await associateEvaluationClient(evaluation.id, escolhida);
    setAAssociar(false);
    if (!r.success) { onError?.(r.error || 'Falha ao associar a empresa.'); return; }
    const c = clients.find(x => x.id === escolhida);
    if (c) onAssociated?.(c);
  };

  const semResultados = correspondencia.status === 'NONE';

  return (
    <div className="space-y-3">
      {correspondencia.candidates.length > 0 && (
        <div className="space-y-1.5">
          <p className="flex items-center gap-1.5 text-[11px] font-black text-slate-900 uppercase">
            <Sparkles className="w-3.5 h-3.5 text-brand-dark" /> {descreverCorrespondencia(correspondencia.status)}
          </p>
          {correspondencia.candidates.map(({ client, similarity }) => (
            <button key={client.id} type="button" onClick={() => setEscolhida(client.id)}
              className={`w-full p-2.5 rounded-lg border text-left text-xs flex items-center justify-between gap-2 ${
                escolhida === client.id ? 'bg-brand/15 border-2 border-brand-dark' : 'bg-white border-slate-200 hover:border-slate-300'}`}>
              <span className="font-black text-slate-900">{client.companyName} <span className="font-mono font-normal text-[10px] text-slate-500">{client.internalCode}</span></span>
              <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${similarity >= 88 ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700'}`}>{similarity}% parecido</span>
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-2 sm:items-start">
        <div className="sm:flex-1">
          <SearchableSelect options={opcoes} value={escolhida} onChange={setEscolhida} maxVisible={60}
            placeholder={`Pesquisar empresa entre ${opcoes.length} cadastrada(s)…`} ariaLabel="Empresa cliente" />
        </div>
        <button type="button" onClick={associar} disabled={!escolhida || aAssociar}
          className="px-4 py-2 min-h-[42px] bg-brand-dark text-white font-black rounded-xl text-xs disabled:opacity-40 whitespace-nowrap">
          {aAssociar ? 'A associar…' : 'Associar à empresa'}
        </button>
      </div>

      <RegistarEmpresaOferta evaluation={evaluation} destaque={semResultados}
        onDone={r => onAssociated?.(r.client)} />
    </div>
  );
};
