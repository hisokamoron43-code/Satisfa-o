import React, { useEffect, useRef, useState } from 'react';
import { Building2, Check } from 'lucide-react';
import { suggestCompanyNames } from '../../services/supabaseService';

/**
 * Campo «Empresa» do formulário público com sugestões das empresas já cadastradas.
 *
 * O cliente continua a poder escrever qualquer nome (empresa nova, ou que ainda não está na base de dados):
 * as sugestões são só uma ajuda para não escrever o nome todo e para que a mesma empresa não chegue escrita de
 * dez maneiras diferentes. Escolher uma sugestão preenche o campo com o nome oficial.
 *
 * Privacidade: a função da base de dados só devolve nomes, só a partir de 3 letras e no máximo 6.
 */

interface Props {
  value: string;
  onChange: (valor: string) => void;
  placeholder?: string;
  inputClassName?: string;
}

const ATRASO_MS = 250;

const semAcentos = (t: string) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');

export const CompanyNameAutocomplete: React.FC<Props> = ({ value, onChange, placeholder, inputClassName }) => {
  const [sugestoes, setSugestoes] = useState<string[]>([]);
  const [aberto, setAberto] = useState(false);
  const [ativa, setAtiva] = useState(-1);
  const [escolhida, setEscolhida] = useState<string | null>(null);
  const pedido = useRef(0);
  const raiz = useRef<HTMLDivElement>(null);

  // Procura (com espera de 250 ms depois da última letra) e ignora respostas atrasadas
  useEffect(() => {
    const texto = value.trim();
    if (texto.length < 3 || escolhida === value) { setSugestoes([]); return; }
    const meu = ++pedido.current;
    const t = setTimeout(async () => {
      const lista = await suggestCompanyNames(texto);
      if (meu !== pedido.current) return;
      // não sugere o que já está escrito exatamente (mas «unitel sa» ainda sugere «Unitel S.A.»)
      const util = lista.filter(n => n !== texto);
      setSugestoes(util);
      setAtiva(-1);
      setAberto(util.length > 0);
    }, ATRASO_MS);
    return () => clearTimeout(t);
  }, [value, escolhida]);

  // Fecha ao clicar fora
  useEffect(() => {
    const fora = (e: MouseEvent) => { if (raiz.current && !raiz.current.contains(e.target as Node)) setAberto(false); };
    document.addEventListener('mousedown', fora);
    return () => document.removeEventListener('mousedown', fora);
  }, []);

  const escolher = (nome: string) => {
    setEscolhida(nome);
    onChange(nome);
    setAberto(false);
    setSugestoes([]);
  };

  const aoTeclar = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!aberto || sugestoes.length === 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setAtiva(i => (i + 1) % sugestoes.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAtiva(i => (i <= 0 ? sugestoes.length - 1 : i - 1)); }
    else if (e.key === 'Enter' && ativa >= 0) { e.preventDefault(); escolher(sugestoes[ativa]); }
    else if (e.key === 'Escape') { setAberto(false); }
  };

  return (
    <div className="relative" ref={raiz}>
      <Building2 className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        type="text"
        required
        autoComplete="off"
        role="combobox"
        aria-expanded={aberto}
        aria-autocomplete="list"
        aria-controls="sugestoes-empresa"
        value={value}
        maxLength={200}
        onChange={(e) => { setEscolhida(null); onChange(e.target.value); }}
        onFocus={() => { if (sugestoes.length > 0) setAberto(true); }}
        onKeyDown={aoTeclar}
        placeholder={placeholder}
        className={inputClassName}
      />
      {aberto && sugestoes.length > 0 && (
        <ul
          id="sugestoes-empresa"
          role="listbox"
          className="absolute z-30 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
        >
          <li className="px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500 bg-slate-50 border-b border-slate-100">
            Empresas já registadas. Toque na sua, ou continue a escrever
          </li>
          {sugestoes.map((nome, i) => (
            <li key={nome} role="option" aria-selected={i === ativa}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => escolher(nome)}
                onMouseEnter={() => setAtiva(i)}
                className={`w-full flex items-center justify-between gap-2 text-left px-3.5 py-2.5 text-xs font-semibold text-slate-900 ${i === ativa ? 'bg-brand/15' : 'hover:bg-slate-50'}`}
              >
                <span>{nome}</span>
                <Check className="w-3.5 h-3.5 text-brand-dark opacity-60" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
