import React, { useMemo, useState } from 'react';
import { X, GitMerge, CheckCircle2, AlertCircle } from 'lucide-react';
import type { Client, Evaluation } from '../../types';
import { agruparDuplicados, completudeCliente } from '../../services/clientRegistration';

/**
 * Empresas duplicadas: mostra os grupos (mesmo nome sem contar maiúsculas, acentos, pontuação e forma jurídica,
 * ou mesmo NIF) e deixa fundir cada grupo numa só empresa, escolhendo a que fica.
 *
 * Fundir passa as avaliações pendentes, atividades e metas para a empresa que fica e completa os dados em falta.
 * Avaliações homologadas são imutáveis: se a duplicada as tiver, fica inativa (não é apagada) só para preservar o histórico.
 */

interface Props {
  clients: Client[];
  evaluations: Pick<Evaluation, 'clientId'>[];
  /** Só mostra o grupo desta empresa (quando se abre a partir da ficha de uma empresa). */
  apenasClienteId?: string;
  onMerge: (keepId: string, removeId: string) => Promise<{ success: boolean; error?: string; evaluationsMoved?: number; homologatedKept?: number; removedKept?: boolean }>;
  onClose: () => void;
}

export const DuplicadosModal: React.FC<Props> = ({ clients, evaluations, apenasClienteId, onMerge, onClose }) => {
  const [mantem, setMantem] = useState<Record<string, string>>({});
  const [aFundir, setAFundir] = useState<string | null>(null);
  const [mensagens, setMensagens] = useState<Record<string, { ok: boolean; texto: string }>>({});

  const avaliacoesPorCliente = useMemo(() => {
    const n: Record<string, number> = {};
    evaluations.forEach(e => { if (e.clientId) n[e.clientId] = (n[e.clientId] ?? 0) + 1; });
    return n;
  }, [evaluations]);

  const grupos = useMemo(() => {
    const todos = agruparDuplicados(clients, avaliacoesPorCliente);
    return apenasClienteId ? todos.filter(g => g.clientes.some(c => c.id === apenasClienteId)) : todos;
  }, [clients, avaliacoesPorCliente, apenasClienteId]);

  const fundir = async (grupoId: string, clientesDoGrupo: Client[]) => {
    const keepId = mantem[grupoId] ?? clientesDoGrupo[0].id;
    const keep = clientesDoGrupo.find(c => c.id === keepId)!;
    const outras = clientesDoGrupo.filter(c => c.id !== keepId);
    const lista = outras.map(c => `• ${c.companyName} (${c.internalCode})`).join('\n');
    if (!window.confirm(`Fundir em «${keep.companyName}» (${keep.internalCode})?\n\n${lista}\n\nAs avaliações pendentes, atividades e metas passam para a empresa que fica. Esta ação não pode ser desfeita.`)) return;

    setAFundir(grupoId);
    let avaliacoes = 0, homologadas = 0;
    for (const o of outras) {
      const r = await onMerge(keepId, o.id);
      if (!r.success) {
        setMensagens(p => ({ ...p, [grupoId]: { ok: false, texto: `«${o.companyName}»: ${r.error || 'não foi possível fundir.'}` } }));
        setAFundir(null);
        return;
      }
      avaliacoes += r.evaluationsMoved ?? 0;
      homologadas += r.homologatedKept ?? 0;
    }
    setAFundir(null);
    setMensagens(p => ({
      ...p,
      [grupoId]: {
        ok: true,
        texto: `Fundidas em «${keep.companyName}»: ${avaliacoes} avaliação(ões) movida(s).` +
          (homologadas > 0 ? ` ${homologadas} avaliação(ões) homologada(s) (imutáveis) ficam no registo antigo, agora inativo.` : ''),
      },
    }));
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-start justify-center p-3 sm:p-6 overflow-y-auto" role="dialog" aria-modal="true" aria-label="Empresas duplicadas">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl my-4">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <div>
            <h3 className="text-base font-black text-slate-900 flex items-center gap-2"><GitMerge className="w-4 h-4 text-brand-dark" /> Empresas duplicadas</h3>
            <p className="text-[11px] text-slate-500">Mesmo nome (ignorando maiúsculas, acentos, pontuação e Lda/S.A.) ou mesmo NIF.</p>
          </div>
          <button onClick={onClose} aria-label="Fechar" className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="p-5 space-y-4">
          {grupos.length === 0 && Object.keys(mensagens).length === 0 && (
            <p className="text-sm text-slate-600 flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-emerald-600" /> Não há empresas duplicadas.</p>
          )}

          {grupos.map(g => {
            const keepId = mantem[g.id] ?? g.clientes[0].id;
            return (
              <div key={g.id} className="border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                <p className="text-[11px] font-bold uppercase text-slate-500">{g.clientes.length} registos · {g.motivo}</p>
                <div className="space-y-1.5">
                  {g.clientes.map(c => (
                    <label key={c.id} className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer text-xs ${keepId === c.id ? 'bg-brand/10 border-brand-dark' : 'border-slate-200 hover:bg-slate-50'}`}>
                      <input type="radio" name={`manter-${g.id}`} className="mt-0.5 accent-brand-dark" checked={keepId === c.id}
                        onChange={() => setMantem(p => ({ ...p, [g.id]: c.id }))} />
                      <span className="flex-1">
                        <span className="font-black text-slate-900">{c.companyName}</span>{' '}
                        <span className="font-mono text-[10px] text-slate-500">{c.internalCode}</span>
                        {c.status !== 'ACTIVE' && <span className="ml-1.5 text-[10px] font-bold text-slate-500">(inativa)</span>}
                        <span className="block text-[11px] text-slate-600">
                          {avaliacoesPorCliente[c.id] ?? 0} avaliação(ões) · {completudeCliente(c)} dado(s) preenchido(s)
                          {c.nif ? ` · NIF ${c.nif}` : ''}{c.email ? ` · ${c.email}` : ''}
                        </span>
                      </span>
                      {keepId === c.id && <span className="text-[10px] font-black text-brand-dark uppercase">Fica</span>}
                    </label>
                  ))}
                </div>
                {mensagens[g.id] && (
                  <p className={`text-xs p-2 rounded-lg flex items-start gap-1.5 ${mensagens[g.id].ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
                    {mensagens[g.id].ok ? <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0" /> : <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />}
                    {mensagens[g.id].texto}
                  </p>
                )}
                <div className="flex justify-end">
                  <button onClick={() => fundir(g.id, g.clientes)} disabled={aFundir !== null}
                    className="px-3.5 py-2 bg-brand-dark text-white font-black rounded-lg text-xs disabled:opacity-40 cursor-pointer">
                    {aFundir === g.id ? 'A fundir…' : 'Fundir na empresa escolhida'}
                  </button>
                </div>
              </div>
            );
          })}

          {/* grupos já resolvidos nesta sessão (já saíram da lista) */}
          {Object.entries(mensagens).filter(([id]) => !grupos.some(g => g.id === id)).map(([id, m]) => (
            <p key={id} className={`text-xs p-2.5 rounded-lg flex items-start gap-1.5 ${m.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>
              <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0" /> {m.texto}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
};
