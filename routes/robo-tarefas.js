// Botões do painel para o robô de busca/correção.
//   GET  /api/robo/tarefas               -> { agente:{online,ultimoContato}, ativa, historico }
//   POST /api/robo/tarefas               -> cria  { tipo:"coleta"|"revisao", modo?, quantidade?, escopo? }
//        revisão de TODOS os produtos: { tipo:"revisao", quantidade:"todos" }  (a tarefa volta com quantidade = total e todos:true)
//   GET  /api/robo/tarefas/:id           -> uma tarefa (com as últimas linhas do log)
//   POST /api/robo/tarefas/:id/cancelar  -> cancela
// Erros no formato { sucesso:false, mensagem }.
const express = require('express');
const tarefas = require('../tarefas-robo');
const { carregarProdutos } = require('../produtos');

const router = express.Router();
const erro = (res, status, mensagem, extra) => res.status(status).json({ sucesso: false, mensagem, ...(extra || {}) });

router.get('/', (req, res) => {
  try { res.json({ sucesso: true, ...tarefas.listar() }); }
  catch (e) { erro(res, 500, 'Não consegui ler as tarefas do robô.'); }
});

router.post('/', (req, res) => {
  try {
    const corpo = { ...(req.body || {}) };
    // "Corrigir TODOS os produtos de uma vez": quantidade "todos" (ou todos:true) = sem o limite de 200.
    if (corpo.tipo === 'revisao' && (corpo.quantidade === 'todos' || corpo.todos === true)) {
      const escopo = corpo.escopo || 'ativos';
      const n = carregarProdutos().filter((p) => /mercadolivre/i.test(p.marketplace || '') && p.linkOriginal && p.linkAfiliado
        && (escopo === 'todos' || p.ativo || p.desativadoPeloRevisor)).length;
      if (!n) return erro(res, 400, 'Não há produtos do Mercado Livre para revisar.');
      corpo.quantidade = n;
      corpo.todosOsProdutos = true;
    }
    const r = tarefas.criar(corpo);
    if (r.erro) return erro(res, 400, r.erro);
    if (r.conflito) return erro(res, 409, 'Já existe uma tarefa em andamento. Espere terminar ou cancele.', { tarefa: r.conflito });
    const aviso = r.agente.online ? null : 'O robô do PC está desligado ou o agente está fechado. A tarefa fica na fila e começa quando ele ligar (expira em 3 h).';
    res.status(201).json({ sucesso: true, tarefa: r.tarefa, agente: r.agente, aviso });
  } catch (e) { erro(res, 500, 'Não consegui criar a tarefa.'); }
});

router.get('/:id', (req, res) => {
  try {
    const t = tarefas.obter(req.params.id);
    if (!t) return erro(res, 404, 'Tarefa não encontrada.');
    res.json({ sucesso: true, tarefa: t });
  } catch (e) { erro(res, 500, 'Não consegui ler a tarefa.'); }
});

router.post('/:id/cancelar', (req, res) => {
  try {
    const r = tarefas.cancelar(req.params.id);
    if (r.naoExiste) return erro(res, 404, 'Tarefa não encontrada.');
    if (r.jaTerminou) return erro(res, 400, 'Essa tarefa já terminou.', { tarefa: r.jaTerminou });
    res.json({ sucesso: true, tarefa: r.tarefa });
  } catch (e) { erro(res, 500, 'Não consegui cancelar a tarefa.'); }
});

module.exports = router;
