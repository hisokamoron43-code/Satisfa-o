// Testes do registo de empresas clientes (lógica pura): só o nome é obrigatório, sem duplicados.
// Executar: npm run test:clientes   (Node 22.6+)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  limparNomeEmpresa, validarNomeEmpresa, validarDadosOpcionais, validarNovoCliente,
  gerarCodigoCliente, montarNovoCliente, verificarNomeNovoCliente, dadosEmFalta,
} from '../src/services/clientRegistration.ts';

const C = (id, companyName, extra = {}) => ({
  id, companyName, internalCode: `CLI-${id}`, contactPerson: '', email: '', phone: '',
  contractedServices: [], status: 'ACTIVE', createdAt: '2026-01-01', ...extra,
});

test('o nome é o único campo obrigatório', () => {
  assert.equal(validarNovoCliente('Empresa Nova'), null);
  assert.equal(validarNovoCliente('Empresa Nova', {}), null);
  assert.equal(validarNovoCliente('Empresa Nova', { email: '', phone: '', nif: '', contactPerson: '', notes: '' }), null);
  assert.match(validarNovoCliente(''), /entre 2 e 200/);
  assert.match(validarNovoCliente('A'), /entre 2 e 200/);
  assert.match(validarNovoCliente('   '), /entre 2 e 200/);
  assert.match(validarNovoCliente('!!!'), /letras ou números/);
  assert.match(validarNomeEmpresa('x'.repeat(201)), /entre 2 e 200/);
});

test('o nome é limpo (espaços repetidos e pontas)', () => {
  assert.equal(limparNomeEmpresa('  Empresa   Nova,  Lda '), 'Empresa Nova, Lda');
});

test('opcionais só são validados quando preenchidos', () => {
  assert.equal(validarDadosOpcionais({ email: 'a@b.ao' }), null);
  assert.match(validarDadosOpcionais({ email: 'mau' }), /e-mail/i);
  assert.match(validarDadosOpcionais({ phone: 'abc' }), /telefone/i);
  assert.match(validarDadosOpcionais({ nif: '123' }), /NIF/);
  assert.equal(validarDadosOpcionais({ nif: '5417123456' }), null);
  assert.match(validarDadosOpcionais({ contractStart: '2026-05-01', contractEnd: '2026-04-01' }), /fim do contrato/);
  assert.match(validarDadosOpcionais({ contactPerson: 'A' }), /contacto/);
});

test('montarNovoCliente: opcionais vazios ficam vazios, nunca inventados; cidade por defeito Luanda', () => {
  const c = montarNovoCliente('  Cliente   Sem Dados ');
  assert.equal(c.companyName, 'Cliente Sem Dados');
  assert.equal(c.email, '');
  assert.equal(c.phone, '');
  assert.equal(c.contactPerson, '');
  assert.equal(c.nif, undefined);
  assert.equal(c.sector, undefined);
  assert.equal(c.city, 'Luanda');
  assert.equal(c.status, 'ACTIVE');
  assert.deepEqual(c.contractedServices, []);
  assert.match(c.internalCode, /^CLI-[0-9A-Z]{6}$/);
});

test('código interno nunca repete um existente', () => {
  const seq = [0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
  let i = 0;
  const aleatorio = () => seq[i++ % seq.length];
  const primeiro = gerarCodigoCliente([], () => 0);                 // CLI-000000
  assert.equal(primeiro, 'CLI-000000');
  const segundo = gerarCodigoCliente([primeiro], aleatorio);        // 1.ª tentativa repete → tenta outro
  assert.notEqual(segundo, primeiro);
  assert.match(segundo, /^CLI-[0-9A-Z]{6}$/);
  // sem I nem O (confundem-se com 1 e 0)
  for (let k = 0; k < 200; k++) assert.doesNotMatch(gerarCodigoCliente().slice(4), /[IO]/);
});

test('verificar nome: livre, já existe, inativa, parecida', () => {
  const base = [
    C('1', 'Sonangol E.P.'),
    C('2', 'Banco Velho', { status: 'INACTIVE' }),
    C('3', 'Unitel S.A.'),
  ];
  assert.equal(verificarNomeNovoCliente('Empresa Totalmente Nova', base).tipo, 'LIVRE');
  // mesmo nome com outra grafia → já existe (ignora maiúsculas, acentos, pontuação)
  const igual = verificarNomeNovoCliente('SONANGOL EP', base);
  assert.equal(igual.tipo, 'JA_EXISTE');
  assert.equal(igual.cliente.id, '1');
  // existe, mas inativa → reativar, não criar
  const inativa = verificarNomeNovoCliente('banco velho', base);
  assert.equal(inativa.tipo, 'JA_EXISTE_INATIVO');
  assert.equal(inativa.cliente.id, '2');
  // sem a forma jurídica → muito parecido: pede confirmação
  const parecido = verificarNomeNovoCliente('Unitel', base);
  assert.ok(['PARECIDO', 'JA_EXISTE'].includes(parecido.tipo));
  // lista vazia (base ainda sem clientes)
  assert.equal(verificarNomeNovoCliente('Qualquer Empresa', []).tipo, 'LIVRE');
  assert.equal(verificarNomeNovoCliente('A', base).tipo, 'LIVRE');
});

test('dados em falta: lista o que falta, sem exigir nada', () => {
  assert.deepEqual(
    dadosEmFalta(C('1', 'X')),
    ['pessoa de contacto', 'e-mail', 'telefone', 'NIF', 'morada', 'sector'],
  );
  assert.deepEqual(
    dadosEmFalta(C('1', 'X', { contactPerson: 'Ana', email: 'a@b.ao', phone: '+244 923 000 000', nif: '5417123456', address: 'Rua 1', sector: 'Banca' })),
    [],
  );
});

import { agruparDuplicados, completudeCliente } from '../src/services/clientRegistration.ts';

test('duplicados: agrupa por nome normalizado (ignora forma jurídica) e por NIF; sugere a mais completa e ativa', () => {
  const lista = [
    C('1', 'Unitel', { createdAt: '2026-01-01' }),
    C('2', 'UNITEL, S.A.', { createdAt: '2026-02-01', email: 'a@unitel.ao', phone: '+244 923 000 000', nif: '5400000001' }),
    C('3', 'Outra Marca', { nif: '5400000001' }),                       // mesmo NIF que a 2 → entra no grupo
    C('4', 'Sonangol E.P.'),                                             // sozinha
    C('5', 'Unitel Antiga', { status: 'INACTIVE' }),                     // nome diferente → fora
  ];
  const g = agruparDuplicados(lista);
  assert.equal(g.length, 1);
  assert.deepEqual(g[0].clientes.map(c => c.id).sort(), ['1', '2', '3']);
  assert.equal(g[0].clientes[0].id, '2');                                // mais completa fica em primeiro
  assert.match(g[0].motivo, /mesmo nome/);
  assert.match(g[0].motivo, /mesmo NIF/);
  assert.ok(completudeCliente(lista[1]) > completudeCliente(lista[0]));
});

test('duplicados: o número de avaliações pesa mais do que a completude; inativas ficam depois', () => {
  const lista = [
    C('a', 'Banco BAI', { email: 'x@y.ao', phone: '+244 923 000 000' }),
    C('b', 'banco bai', {}),
    C('c', 'Banco  BAI', { status: 'INACTIVE', email: 'x@y.ao', phone: '+244 923 000 000', nif: '5400000009' }),
  ];
  const g = agruparDuplicados(lista, { b: 12 });
  assert.equal(g[0].clientes[0].id, 'b');
  assert.equal(g[0].clientes[2].id, 'c');
  assert.deepEqual(agruparDuplicados([]), []);
  assert.deepEqual(agruparDuplicados([C('z', 'Só Uma')]), []);
});
