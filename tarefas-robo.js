// Fila de TAREFAS do robô (botões do painel: "Buscar produtos" e "Corrigir produtos").
//
// Como funciona:
//   1) O painel (site) cria uma tarefa  -> POST /api/robo/tarefas
//   2) O "agente" que roda no PC do Gustavo (coletor/agente.js) consulta a fila a cada ~15 s,
//      pega a tarefa e roda o coletor/revisor de verdade (eles usam o Chrome do PC).
//   3) O agente vai mandando o progresso; o painel lê em GET /api/robo/tarefas.
//   4) Quando termina, os produtos entram no sistema em até 5 min (importador/aplicador do servidor).
//
// Tudo fica em tarefas-robo.json (gravação atômica). Só existe UMA tarefa ativa por vez.
const fs = require('fs');
const path = require('path');

const ARQUIVO = process.env.TAREFAS_ARQUIVO || path.join(__dirname, 'tarefas-robo.json');

const TIPOS = ['coleta', 'revisao'];
const MODOS_COLETA = ['normal', 'elite', 'mecanica'];
const ESCOPOS_REVISAO = ['ativos', 'todos'];
const LIMITES = { coleta: { min: 5, max: 100, padrao: 40 }, revisao: { min: 5, max: 200, padrao: 40 } };

const AGENTE_ONLINE_MS = 60 * 1000;          // sem contato há mais disso = PC desligado / agente fechado
const PENDENTE_EXPIRA_MS = 3 * 60 * 60 * 1000;   // tarefa que ninguém pegou em 3 h vira "expirada"
const SEM_PROGRESSO_MS = 10 * 60 * 1000;     // rodando sem sinal há 10 min = o agente sumiu
const MAX_LINHAS = 40;
const MAX_TAREFAS = 60;

function ler() {
  try {
    const d = JSON.parse(fs.readFileSync(ARQUIVO, 'utf8').replace(/^﻿/, ''));
    return { tarefas: Array.isArray(d.tarefas) ? d.tarefas : [], agente: d.agente || {}, proximoId: d.proximoId || 1 };
  } catch (_) {
    return { tarefas: [], agente: {}, proximoId: 1 };
  }
}

function salvar(d) {
  d.tarefas = d.tarefas.slice(-MAX_TAREFAS);
  const tmp = ARQUIVO + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2));
  fs.renameSync(tmp, ARQUIVO);
}

const agora = () => new Date().toISOString();
const ativa = (t) => ['pendente', 'rodando', 'cancelando'].includes(t.status);

// Fecha tarefas que ficaram "penduradas" (ninguém pegou ou o agente sumiu).
function faxina(d) {
  const t0 = Date.now();
  let mudou = false;
  for (const t of d.tarefas) {
    if (t.status === 'pendente' && t0 - new Date(t.criadoEm).getTime() > PENDENTE_EXPIRA_MS) {
      t.status = 'expirada'; t.fimEm = agora(); t.resumo = 'Ninguém pegou a tarefa (PC desligado ou agente fechado).'; mudou = true;
    } else if ((t.status === 'rodando' || t.status === 'cancelando') && t0 - new Date(t.atualizadoEm || t.iniciadoEm).getTime() > SEM_PROGRESSO_MS) {
      t.status = t.status === 'cancelando' ? 'cancelada' : 'erro'; t.fimEm = agora();
      t.resumo = 'O robô parou de responder (PC desligou ou o agente foi fechado).'; mudou = true;
    }
  }
  return mudou;
}

function publica(t, comLinhas) {
  const { cancelarSolicitado, ...resto } = t;
  const out = { ...resto };
  if (!comLinhas && out.progresso) out.progresso = { ...out.progresso, linhas: undefined };
  return out;
}

function agenteInfo(d) {
  const ult = d.agente.ultimoContato ? new Date(d.agente.ultimoContato).getTime() : 0;
  return { online: !!ult && Date.now() - ult < AGENTE_ONLINE_MS, ultimoContato: d.agente.ultimoContato || null, versao: d.agente.versao || null };
}

// ---------- usado pelo painel (rotas) ----------
function criar({ tipo, modo, quantidade, escopo, todosOsProdutos }) {
  if (!TIPOS.includes(tipo)) return { erro: 'tipo deve ser "coleta" ou "revisao".' };
  const lim = LIMITES[tipo];
  let q = quantidade === undefined || quantidade === null || quantidade === '' ? lim.padrao : Number(quantidade);
  const revisaTodos = tipo === 'revisao' && todosOsProdutos === true;
  if (!Number.isFinite(q) || q < (revisaTodos ? 1 : lim.min) || (!revisaTodos && q > lim.max)) return { erro: `quantidade deve estar entre ${lim.min} e ${lim.max}.` };
  q = Math.round(q);
  const t = { tipo, quantidade: q };
  if (revisaTodos) t.todos = true;
  if (tipo === 'coleta') {
    t.modo = modo || 'normal';
    if (!MODOS_COLETA.includes(t.modo)) return { erro: `modo deve ser: ${MODOS_COLETA.join(', ')}.` };
  } else {
    t.escopo = escopo || 'ativos';
    if (!ESCOPOS_REVISAO.includes(t.escopo)) return { erro: `escopo deve ser: ${ESCOPOS_REVISAO.join(', ')}.` };
  }
  const d = ler();
  faxina(d);
  const emAndamento = d.tarefas.find(ativa);
  if (emAndamento) { salvar(d); return { conflito: publica(emAndamento, false) }; }
  const nova = { id: d.proximoId++, ...t, status: 'pendente', criadoEm: agora(), iniciadoEm: null, fimEm: null, atualizadoEm: agora(), progresso: { texto: 'Na fila, aguardando o robô do PC...', linhas: [], novos: 0, ignorados: 0 }, resumo: null };
  d.tarefas.push(nova);
  salvar(d);
  return { tarefa: publica(nova, true), agente: agenteInfo(d) };
}

function listar() {
  const d = ler();
  if (faxina(d)) salvar(d);
  const lista = d.tarefas.slice().reverse();
  const a = lista.find(ativa) || null;
  return { agente: agenteInfo(d), ativa: a ? publica(a, true) : null, historico: lista.filter((t) => !ativa(t)).slice(0, 15).map((t) => publica(t, false)) };
}

function obter(id) {
  const d = ler();
  if (faxina(d)) salvar(d);
  const t = d.tarefas.find((x) => x.id === Number(id));
  return t ? publica(t, true) : null;
}

function cancelar(id) {
  const d = ler();
  const t = d.tarefas.find((x) => x.id === Number(id));
  if (!t) return { naoExiste: true };
  if (!ativa(t)) return { jaTerminou: publica(t, false) };
  if (t.status === 'pendente') { t.status = 'cancelada'; t.fimEm = agora(); t.resumo = 'Cancelada antes de começar.'; }
  else { t.status = 'cancelando'; t.cancelarSolicitado = true; t.progresso.texto = 'Cancelando...'; }
  t.atualizadoEm = agora();
  salvar(d);
  return { tarefa: publica(t, true) };
}

// ---------- usado pelo agente do PC (via tarefas-cli.js) ----------
function pegarProxima(versao) {
  const d = ler();
  d.agente = { ultimoContato: agora(), versao: versao || d.agente.versao || null };
  faxina(d);
  const t = d.tarefas.find((x) => x.status === 'pendente');
  if (t) { t.status = 'rodando'; t.iniciadoEm = agora(); t.atualizadoEm = agora(); t.progresso.texto = 'Robô do PC pegou a tarefa. Iniciando...'; }
  salvar(d);
  return { tarefa: t ? { id: t.id, tipo: t.tipo, modo: t.modo || null, escopo: t.escopo || null, quantidade: t.quantidade, todos: !!t.todos } : null };
}

function progresso(id, info) {
  const d = ler();
  d.agente = { ...d.agente, ultimoContato: agora() };
  const t = d.tarefas.find((x) => x.id === Number(id));
  if (!t) { salvar(d); return { cancelar: true, motivo: 'tarefa não existe' }; }
  if (ativa(t)) {
    t.atualizadoEm = agora();
    const p = t.progresso || (t.progresso = {});
    if (info && typeof info.texto === 'string') p.texto = info.texto.slice(0, 300);
    if (info && Array.isArray(info.linhas)) p.linhas = info.linhas.slice(-MAX_LINHAS).map((l) => String(l).slice(0, 300));
    if (info && Number.isFinite(info.novos)) p.novos = info.novos;
    if (info && Number.isFinite(info.ignorados)) p.ignorados = info.ignorados;
    if (t.status === 'cancelando') p.texto = 'Cancelando...';
  }
  salvar(d);
  return { cancelar: !!t.cancelarSolicitado || !ativa(t) };
}

function concluir(id, { status, resumo, novos, ignorados } = {}) {
  const d = ler();
  d.agente = { ...d.agente, ultimoContato: agora() };
  const t = d.tarefas.find((x) => x.id === Number(id));
  if (t && ativa(t)) {
    const final = ['concluida', 'erro', 'cancelada'].includes(status) ? status : 'erro';
    t.status = t.cancelarSolicitado && final !== 'concluida' ? 'cancelada' : final;
    t.fimEm = agora(); t.atualizadoEm = agora();
    t.resumo = String(resumo || '').slice(0, 400) || null;
    if (Number.isFinite(novos)) t.progresso.novos = novos;
    if (Number.isFinite(ignorados)) t.progresso.ignorados = ignorados;
    t.progresso.texto = t.status === 'concluida' ? 'Concluída.' : t.status === 'cancelada' ? 'Cancelada.' : 'Terminou com erro.';
  }
  salvar(d);
  return { ok: true };
}

module.exports = { criar, listar, obter, cancelar, pegarProxima, progresso, concluir, TIPOS, MODOS_COLETA, ESCOPOS_REVISAO };
