/**
 * Registo de empresas clientes (lógica pura, sem React nem Supabase).
 *
 * Regra de negócio: a empresa tem uma base grande de clientes mas também presta serviços a empresas que
 * ainda não estão na base de dados, e elas avaliam. Por isso uma empresa pode ser criada
 *   • na página de Clientes (manualmente ou em lote), ou
 *   • a partir de uma avaliação, quando o nome escrito pelo cliente não existe na base de dados.
 *
 * Em qualquer dos casos a ÚNICA coisa obrigatória é o NOME. Todo o resto (NIF, contacto, e-mail, telefone,
 * morada, sector, contrato, serviços, notas) é opcional: só é validado se for preenchido, e pode ser completado
 * mais tarde, ao editar a empresa.
 */
import type { Client } from '../types';
import { procurarEmpresa, chaveEmpresa, type ClientMatch } from './clientMatching.ts';

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const PHONE_RE = /^\+?[0-9 ()-]{7,20}$/;
export const NIF_RE = /^[0-9]{9,14}$/;

export const NOME_EMPRESA_MIN = 2;
export const NOME_EMPRESA_MAX = 200;

/** Campos opcionais de uma empresa. Texto vazio equivale a «não preenchido». */
export interface DadosOpcionaisCliente {
  nif?: string;
  contactPerson?: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  sector?: string;
  notes?: string;
  contractStart?: string;
  contractEnd?: string;
  contractedServices?: string[];
}

export type NovoCliente = Omit<Client, 'id' | 'createdAt'>;

/** Nome pronto a gravar: sem espaços nas pontas e com espaços repetidos reduzidos a um. */
export function limparNomeEmpresa(bruto: string): string {
  return (bruto || '').replace(/\s+/g, ' ').trim();
}

/** Valida só o nome (o único campo obrigatório). Devolve a mensagem de erro, ou null se estiver bem. */
export function validarNomeEmpresa(bruto: string): string | null {
  const nome = limparNomeEmpresa(bruto);
  if (nome.length < NOME_EMPRESA_MIN || nome.length > NOME_EMPRESA_MAX) {
    return `O nome da empresa deve ter entre ${NOME_EMPRESA_MIN} e ${NOME_EMPRESA_MAX} caracteres.`;
  }
  if (!/[\p{L}\p{N}]/u.test(nome)) return 'O nome da empresa deve conter letras ou números.';
  return null;
}

/**
 * Valida os campos opcionais: só os que foram preenchidos. Campos vazios nunca dão erro.
 * Devolve a primeira mensagem de erro, ou null.
 */
export function validarDadosOpcionais(d: DadosOpcionaisCliente): string | null {
  const t = (v?: string) => (v ?? '').trim();
  if (t(d.nif) && !NIF_RE.test(t(d.nif))) return 'O NIF deve ter entre 9 e 14 dígitos (ou deixe em branco).';
  if (t(d.email) && !EMAIL_RE.test(t(d.email))) return 'O e-mail não é válido (exemplo: nome@empresa.ao). Pode deixar em branco.';
  if (t(d.phone) && !PHONE_RE.test(t(d.phone))) return 'O telefone não é válido (use dígitos, espaços, + e parênteses). Pode deixar em branco.';
  if (t(d.contactPerson) && (t(d.contactPerson).length < 2 || t(d.contactPerson).length > 100)) {
    return 'A pessoa de contacto deve ter entre 2 e 100 caracteres (ou deixe em branco).';
  }
  if (t(d.contractStart) && t(d.contractEnd) && t(d.contractEnd) < t(d.contractStart)) {
    return 'A data de fim do contrato é anterior ao início.';
  }
  if ((d.notes ?? '').length > 2000) return 'As notas não podem ter mais de 2000 caracteres.';
  return null;
}

/** Valida nome + opcionais de uma só vez (é o que os formulários chamam antes de gravar). */
export function validarNovoCliente(nome: string, d: DadosOpcionaisCliente = {}): string | null {
  return validarNomeEmpresa(nome) ?? validarDadosOpcionais(d);
}

/** Código interno único no formato CLI-XXXXXX (6 caracteres alfanuméricos, sem repetir os já usados). */
export function gerarCodigoCliente(existentes: Iterable<string> = [], aleatorio: () => number = Math.random): string {
  const usados = new Set(Array.from(existentes, c => (c || '').toUpperCase()));
  const alfabeto = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // sem «I» e «O», para não confundir com 1 e 0
  for (let tentativa = 0; tentativa < 50; tentativa++) {
    let sufixo = '';
    for (let i = 0; i < 6; i++) sufixo += alfabeto[Math.floor(aleatorio() * alfabeto.length)];
    const codigo = `CLI-${sufixo}`;
    if (!usados.has(codigo)) return codigo;
  }
  return `CLI-${Date.now().toString(36).toUpperCase().slice(-8)}`;
}

/** Constrói o registo a gravar: nome limpo, opcionais vazios ficam vazios (nunca inventados), código gerado. */
export function montarNovoCliente(
  nome: string,
  extras: DadosOpcionaisCliente = {},
  codigosExistentes: Iterable<string> = [],
): NovoCliente {
  const t = (v?: string) => (v ?? '').trim();
  return {
    companyName: limparNomeEmpresa(nome),
    internalCode: gerarCodigoCliente(codigosExistentes),
    nif: t(extras.nif) || undefined,
    contactPerson: t(extras.contactPerson),
    email: t(extras.email),
    phone: t(extras.phone),
    address: t(extras.address) || undefined,
    city: t(extras.city) || 'Luanda',
    sector: t(extras.sector) || undefined,
    contractStart: t(extras.contractStart) || undefined,
    contractEnd: t(extras.contractEnd) || undefined,
    notes: t(extras.notes) || undefined,
    contractedServices: extras.contractedServices ?? [],
    status: 'ACTIVE',
  };
}

// ---------------------------------------------------------------------------
// Verificação antes de registar (evita duplicados)
// ---------------------------------------------------------------------------

export type VerificacaoNome =
  /** Nenhuma empresa igual ou muito parecida: pode registar. */
  | { tipo: 'LIVRE' }
  /** Já existe uma empresa ativa com este nome (ignorando maiúsculas, acentos, pontuação): usar essa. */
  | { tipo: 'JA_EXISTE'; cliente: Client }
  /** Existe uma empresa com este nome, mas está inativa: reativá-la em vez de criar outra. */
  | { tipo: 'JA_EXISTE_INATIVO'; cliente: Client }
  /** Existem empresas muito parecidas (ex.: «Sonangol» e «Sonangol E.P.»): confirmar que é outra. */
  | { tipo: 'PARECIDO'; candidatos: ClientMatch<Client>[] };

/** Semelhança a partir da qual se pede confirmação antes de criar (equivale a «correspondência muito provável»). */
export const LIMITE_PARECIDO = 88;

/** Compara o nome a registar com TODAS as empresas (ativas e inativas) e diz se pode registar. */
export function verificarNomeNovoCliente(nome: string, clientes: Client[]): VerificacaoNome {
  const limpo = limparNomeEmpresa(nome);
  if (limpo.length < NOME_EMPRESA_MIN) return { tipo: 'LIVRE' };

  const r = procurarEmpresa(limpo, clientes, { limite: 5, apenasAtivas: false });
  const iguais = r.candidates.filter(m => m.similarity === 100);
  const ativa = iguais.find(m => m.client.status === 'ACTIVE');
  if (ativa) return { tipo: 'JA_EXISTE', cliente: ativa.client };
  if (iguais.length > 0) return { tipo: 'JA_EXISTE_INATIVO', cliente: iguais[0].client };

  const parecidos = r.candidates.filter(m => m.similarity >= LIMITE_PARECIDO);
  if (parecidos.length > 0) return { tipo: 'PARECIDO', candidatos: parecidos };
  return { tipo: 'LIVRE' };
}

// ---------------------------------------------------------------------------
// Dados em falta (para mostrar o que falta completar, sem bloquear nada)
// ---------------------------------------------------------------------------

/** Dados de contacto e identificação ainda por preencher. São sempre opcionais. */
export function dadosEmFalta(c: Pick<Client, 'contactPerson' | 'email' | 'phone' | 'nif' | 'address' | 'sector'>): string[] {
  return [
    !c.contactPerson?.trim() && 'pessoa de contacto',
    !c.email?.trim() && 'e-mail',
    !c.phone?.trim() && 'telefone',
    !c.nif?.trim() && 'NIF',
    !c.address?.trim() && 'morada',
    !c.sector?.trim() && 'sector',
  ].filter(Boolean) as string[];
}

// ---------------------------------------------------------------------------
// Duplicados já existentes na base de dados (para fundir)
// ---------------------------------------------------------------------------

export interface GrupoDuplicados {
  /** Identificador estável do grupo (ids ordenados). */
  id: string;
  /** Porque se consideram a mesma empresa. */
  motivo: string;
  /** Empresas do grupo, a sugerida para ficar vem primeiro. */
  clientes: Client[];
}

/** Quantos campos opcionais estão preenchidos (usado para sugerir qual empresa deve ficar). */
export function completudeCliente(c: Client): number {
  return [c.nif, c.contactPerson, c.email, c.phone, c.address, c.sector, c.contractStart]
    .filter(v => !!(v ?? '').toString().trim()).length + (c.contractedServices?.length ? 1 : 0);
}

/**
 * Agrupa empresas que são a mesma: mesmo nome depois de normalizar (sem maiúsculas, acentos, pontuação nem forma jurídica,
 * ex.: «Unitel» e «UNITEL, S.A.») ou mesmo NIF. Não compara todas com todas (a base pode ter milhares de empresas): agrupa por chave.
 * `avaliacoesPorCliente` (opcional) ajuda a escolher a que fica: ativa > mais avaliações > mais completa > mais antiga.
 */
export function agruparDuplicados(
  clientes: Client[],
  avaliacoesPorCliente: Record<string, number> = {},
): GrupoDuplicados[] {
  const pai = new Map<string, string>();
  const raiz = (x: string): string => { while (pai.get(x) !== x) { pai.set(x, pai.get(pai.get(x)!)!); x = pai.get(x)!; } return x; };
  const uniao = (a: string, b: string) => { const ra = raiz(a), rb = raiz(b); if (ra !== rb) pai.set(ra, rb); };
  clientes.forEach(c => pai.set(c.id, c.id));

  const porNome = new Map<string, string>();
  const porNif = new Map<string, string>();
  const motivos = new Map<string, Set<string>>();
  const marcar = (id: string, m: string) => { if (!motivos.has(id)) motivos.set(id, new Set()); motivos.get(id)!.add(m); };

  for (const c of clientes) {
    const chave = chaveEmpresa(c.companyName);
    if (chave.length >= 2) {
      const outro = porNome.get(chave);
      if (outro) { uniao(c.id, outro); marcar(c.id, 'mesmo nome'); marcar(outro, 'mesmo nome'); } else porNome.set(chave, c.id);
    }
    const nif = (c.nif ?? '').trim();
    if (nif) {
      const outro = porNif.get(nif);
      if (outro) { uniao(c.id, outro); marcar(c.id, 'mesmo NIF'); marcar(outro, 'mesmo NIF'); } else porNif.set(nif, c.id);
    }
  }

  const grupos = new Map<string, Client[]>();
  for (const c of clientes) {
    const r = raiz(c.id);
    if (!grupos.has(r)) grupos.set(r, []);
    grupos.get(r)!.push(c);
  }

  const ordem = (a: Client, b: Client) =>
    (Number(b.status === 'ACTIVE') - Number(a.status === 'ACTIVE'))
    || ((avaliacoesPorCliente[b.id] ?? 0) - (avaliacoesPorCliente[a.id] ?? 0))
    || (completudeCliente(b) - completudeCliente(a))
    || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''));

  return Array.from(grupos.values())
    .filter(g => g.length > 1)
    .map(g => {
      const ordenado = [...g].sort(ordem);
      const todos = new Set<string>();
      g.forEach(c => motivos.get(c.id)?.forEach(m => todos.add(m)));
      return {
        id: ordenado.map(c => c.id).sort().join('|'),
        motivo: Array.from(todos).join(' e ') || 'nomes muito parecidos',
        clientes: ordenado,
      };
    })
    .sort((a, b) => a.clientes[0].companyName.localeCompare(b.clientes[0].companyName, 'pt'));
}
