import React, { useMemo, useState } from 'react';
import { X, Building2, CheckCircle2, AlertCircle } from 'lucide-react';
import type { Client, Evaluation } from '../../types';
import { chaveEmpresa, procurarEmpresa } from '../../services/clientMatching';
import { limparNomeEmpresa, validarNomeEmpresa } from '../../services/clientRegistration';

/**
 * Registar de uma vez as empresas novas que estão à espera nas avaliações.
 *
 * Junta as avaliações sem empresa cujo nome não corresponde a nenhuma empresa cadastrada, agrupando as
 * grafias da mesma empresa («Chevron», «CHEVRON LDA»), e deixa registar todas com um clique (só o nome é obrigatório).
 * Cada empresa é registada a partir da primeira avaliação do grupo; as restantes avaliações do grupo ficam prontas para
 * «Associar … empresa(s) automaticamente», que passa a encontrá-las.
 */

interface Props {
  evaluations: Evaluation[];
  clients: Client[];
  onRegister: (evaluationId: string, dados: { companyName: string }) => Promise<{ success: boolean; created?: boolean; error?: string }>;
  onClose: () => void;
}

interface Grupo {
  chave: string;
  nomeProposto: string;
  avaliacoes: Evaluation[];
}

export function agruparEmpresasNovas(evaluations: Evaluation[], clients: Client[]): Grupo[] {
  const porChave = new Map<string, Evaluation[]>();
  for (const ev of evaluations) {
    if (ev.clientId || ev.finalizedAt) continue;
    const escrito = limparNomeEmpresa(ev.clientNameInput || ev.clientName || '');
    if (!escrito || validarNomeEmpresa(escrito)) continue;
    if (procurarEmpresa(escrito, clients).status !== 'NONE') continue; // só as que não têm nada parecido
    const chave = chaveEmpresa(escrito) || escrito.toLowerCase();
    if (!porChave.has(chave)) porChave.set(chave, []);
    porChave.get(chave)!.push(ev);
  }
  return Array.from(porChave.entries()).map(([chave, avaliacoes]) => {
    const contagem = new Map<string, number>();
    avaliacoes.forEach(e => { const n = limparNomeEmpresa(e.clientNameInput || e.clientName || ''); contagem.set(n, (contagem.get(n) ?? 0) + 1); });
    // grafia mais usada; em empate, a mais completa (mais comprida)
    const nomeProposto = Array.from(contagem.entries()).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0][0];
    return { chave, nomeProposto, avaliacoes };
  }).sort((a, b) => b.avaliacoes.length - a.avaliacoes.length || a.nomeProposto.localeCompare(b.nomeProposto, 'pt'));
}

export const RegistarEmpresasEmLote: React.FC<Props> = ({ evaluations, clients, onRegister, onClose }) => {
  const grupos = useMemo(() => agruparEmpresasNovas(evaluations, clients), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [marcadas, setMarcadas] = useState<Record<string, boolean>>(() => Object.fromEntries(grupos.map(g => [g.chave, true])));
  const [nomes, setNomes] = useState<Record<string, string>>(() => Object.fromEntries(grupos.map(g => [g.chave, g.nomeProposto])));
  const [aGravar, setAGravar] = useState(false);
  const [resultados, setResultados] = useState<Record<string, { ok: boolean; texto: string }>>({});
  const [terminou, setTerminou] = useState(false);

  const escolhidas = grupos.filter(g => marcadas[g.chave] && !resultados[g.chave]?.ok);

  const registar = async () => {
    setAGravar(true);
    const novos: typeof resultados = { ...resultados };
    for (const g of escolhidas) {
      const nome = limparNomeEmpresa(nomes[g.chave] ?? g.nomeProposto);
      const invalido = validarNomeEmpresa(nome);
      if (invalido) { novos[g.chave] = { ok: false, texto: invalido }; continue; }
      const r = await onRegister(g.avaliacoes[0].id, { companyName: nome });
      novos[g.chave] = r.success
        ? { ok: true, texto: r.created === false ? 'Já existia: associada.' : 'Registada.' }
        : { ok: false, texto: r.error || 'Não foi possível registar.' };
      setResultados({ ...novos });
    }
    setAGravar(false);
    setTerminou(true);
  };

  const registadas = Object.values(resultados).filter(r => r.ok).length;

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-start justify-center p-3 sm:p-6 overflow-y-auto" role="dialog" aria-modal="true" aria-label="Registar empresas novas">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl my-4">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <div>
            <h3 className="text-base font-black text-slate-900 flex items-center gap-2"><Building2 className="w-4 h-4 text-brand-dark" /> Registar empresas novas</h3>
            <p className="text-[11px] text-slate-500">Empresas escritas pelos clientes que ainda não estão na base de dados. Só o nome é obrigatório.</p>
          </div>
          <button onClick={onClose} aria-label="Fechar" className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="p-5 space-y-3">
          {grupos.length === 0 && <p className="text-sm text-slate-600">Não há empresas novas por registar.</p>}

          {grupos.map(g => {
            const res = resultados[g.chave];
            return (
              <div key={g.chave} className={`flex items-center gap-2.5 p-2.5 rounded-lg border text-xs ${res?.ok ? 'bg-emerald-50 border-emerald-200' : 'border-slate-200'}`}>
                <input type="checkbox" className="accent-brand-dark" disabled={aGravar || !!res?.ok}
                  checked={!!marcadas[g.chave]} onChange={e => setMarcadas(p => ({ ...p, [g.chave]: e.target.checked }))} aria-label={`Registar ${g.nomeProposto}`} />
                <input value={nomes[g.chave] ?? ''} maxLength={200} disabled={aGravar || !!res?.ok}
                  onChange={e => setNomes(p => ({ ...p, [g.chave]: e.target.value }))}
                  className="flex-1 min-w-0 px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-900 text-xs font-semibold" />
                <span className="text-[10px] font-bold text-slate-500 whitespace-nowrap">{g.avaliacoes.length} aval.</span>
                {res && (res.ok
                  ? <span className="flex items-center gap-1 text-emerald-700 font-bold"><CheckCircle2 className="w-3.5 h-3.5" />{res.texto}</span>
                  : <span className="flex items-center gap-1 text-red-700 font-bold max-w-[40%]"><AlertCircle className="w-3.5 h-3.5 shrink-0" />{res.texto}</span>)}
              </div>
            );
          })}

          {terminou && registadas > 0 && (
            <p className="text-xs p-2.5 rounded-lg bg-emerald-50 text-emerald-800 font-semibold">
              {registadas} empresa(s) registada(s). Use agora «Associar … empresa(s) automaticamente» para ligar as restantes avaliações com o mesmo nome.
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-slate-200">
          <button onClick={onClose} className="px-3.5 py-2 text-xs font-bold text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer">{terminou ? 'Fechar' : 'Cancelar'}</button>
          <button onClick={registar} disabled={aGravar || escolhidas.length === 0}
            className="px-4 py-2 bg-brand-dark text-white font-black rounded-lg text-xs disabled:opacity-40 cursor-pointer">
            {aGravar ? 'A registar…' : `Registar ${escolhidas.length} empresa(s)`}
          </button>
        </div>
      </div>
    </div>
  );
};
