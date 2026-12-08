// ======= AGENTE DO PC: obedece os botões do painel =======
// Fica rodando no seu PC. A cada ~15 s pergunta ao servidor se o painel pediu uma tarefa
// ("Buscar produtos" ou "Corrigir produtos"). Se pediu, roda o coletor/revisor de verdade
// (com o Chrome do robô), manda o progresso para o painel e avisa quando termina.
// Os produtos/correções entram no sistema em até 5 min depois (como sempre).
//
//   node coletor\agente.js          (ou dê dois cliques em iniciar-agente.bat)
//
// Não use junto com o modo automático (automatico.js): os dois usariam o mesmo Chrome.
const { spawn, execFile } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const VERSAO = 'agente-1';
const SERVIDOR = {
  host: 'ubuntu@163.176.135.189',
  chave: 'C:\\GUSTAVO\\SSH\\ssh-key-2026-07-14.key',
  pasta: '~/PROMOBOT',
};
const CFG = {
  consultaMs: Number(process.env.AGENTE_CONSULTA_MS) || 15000,       // de quanto em quanto tempo olha a fila
  progressoMs: Number(process.env.AGENTE_PROGRESSO_MS) || 15000,      // de quanto em quanto tempo manda o progresso
  limiteMin: { coleta: 90, revisao: 120 },
};
const PASTA_PERFIL = path.join(RAIZ, 'coletor', 'perfil-chrome-real');
const CAMINHOS_CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
];

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toLocaleTimeString('pt-BR')}]`, ...a);
const b64 = (o) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');

// Roda um comando do tarefas-cli.js no servidor e devolve o JSON da resposta (ou null se falhar).
function remoto(args) {
  return new Promise((resolve) => {
    const cmd = `cd ${SERVIDOR.pasta} && node tarefas-cli.js ${args}`;
    execFile('ssh', ['-i', SERVIDOR.chave, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', SERVIDOR.host, cmd],
      { timeout: 40000, windowsHide: true }, (erro, saida) => {
        if (erro) return resolve(null);
        try { resolve(JSON.parse(String(saida).trim().split('\n').pop())); } catch (_) { resolve(null); }
      });
  });
}

function chromeAberto() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:9222/json/version', { timeout: 3000 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function garantirChrome() {
  if (await chromeAberto()) return true;
  const exe = CAMINHOS_CHROME.find((c) => c && fs.existsSync(c));
  if (!exe) { log('❌ Não achei o chrome.exe.'); return false; }
  log('🌐 Abrindo o Chrome do robô...');
  spawn(exe, ['--remote-debugging-port=9222', `--user-data-dir=${PASTA_PERFIL}`], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 25; i++) { await esperar(1000); if (await chromeAberto()) { log('✅ Chrome do robô aberto.'); return true; } }
  return false;
}

const semHora = (l) => String(l).replace(/^\[\d{1,2}:\d{2}:\d{2}\]\s*/, '').trim();

async function executar(t) {
  log(`📥 Tarefa #${t.id}: ${t.tipo}${t.modo ? ' (' + t.modo + ')' : ''}${t.escopo ? ' (' + t.escopo + ')' : ''} | quantidade ${t.quantidade}`);
  if (process.env.AGENTE_SEM_CHROME !== '1' && !(await garantirChrome())) {
    await remoto(`concluir ${t.id} ${b64({ status: 'erro', resumo: 'Não consegui abrir o Chrome do robô no PC.' })}`);
    return;
  }
  const script = (t.tipo === 'coleta' ? process.env.AGENTE_COLETOR : process.env.AGENTE_REVISOR) || path.join(__dirname, t.tipo === 'coleta' ? 'coletor.js' : 'revisor.js');
  const args = [script, `--n=${t.todos ? 100000 : t.quantidade}`];
  if (t.tipo === 'coleta' && t.modo === 'elite') args.push('--elite');
  if (t.tipo === 'coleta' && t.modo === 'mecanica') args.push('--mecanica');
  if (t.tipo === 'revisao' && t.escopo === 'todos') args.push('--todos');

  const filho = spawn(process.execPath, args, { cwd: RAIZ, windowsHide: true });
  let linhas = [];
  let novos = 0, ignorados = 0, resumo = '', ultimoErro = '';
  let cancelado = false, acabou = false, buffer = '';
  let totalRev = t.quantidade, feitos = 0;

  const tratar = (texto) => {
    buffer += texto;
    const partes = buffer.split(/\r?\n/);
    buffer = partes.pop();
    for (const l of partes) {
      if (!l.trim()) continue;
      console.log(l);
      const s = semHora(l);
      linhas.push(s); if (linhas.length > 40) linhas.shift();
      if (t.tipo === 'revisao') { const m = s.match(/Vou revisar (\d+)/); if (m) totalRev = Number(m[1]); if (s.startsWith('➡️')) feitos++; }
      if (/^✅ https?:/.test(s)) novos++;
      else if (/^⏭️/.test(s)) ignorados++;
      if (s.startsWith('🏁')) resumo = s;
      if (/^(❌|⚠️)/.test(s)) ultimoErro = s;
    }
  };
  filho.stdout.on('data', (d) => tratar(String(d)));
  filho.stderr.on('data', (d) => tratar(String(d)));

  const limite = setTimeout(() => { log('⏱️ Passou do tempo limite: encerrando.'); filho.kill(); }, (t.todos ? 480 : CFG.limiteMin[t.tipo]) * 60 * 1000);

  const enviarProgresso = async () => {
    const texto = t.tipo === 'revisao' && feitos ? `Revisando produto ${feitos} de ${totalRev}` : [...linhas].reverse().find((l) => /^(🔎|➡️|✅|🏁|📤|🔍|🔄)/.test(l)) || linhas[linhas.length - 1] || 'Iniciando...';
    const r = await remoto(`progresso ${t.id} ${b64({ texto, linhas: linhas.slice(-15), novos: t.tipo === 'coleta' ? novos : undefined, ignorados: t.tipo === 'coleta' ? ignorados : undefined })}`);
    if (r && r.cancelar && !cancelado && !acabou) { cancelado = true; log('🛑 Cancelamento pedido pelo painel. Parando...'); filho.kill(); }
  };
  const timer = setInterval(() => { enviarProgresso().catch(() => {}); }, CFG.progressoMs);

  const codigo = await new Promise((resolve) => {
    filho.on('exit', (c) => resolve(c));
    filho.on('error', () => resolve(1));
  });
  acabou = true;
  clearInterval(timer); clearTimeout(limite);
  if (buffer.trim()) tratar('\n');

  const status = cancelado ? 'cancelada' : codigo === 0 ? 'concluida' : 'erro';
  const texto = status === 'concluida' ? (resumo || 'Concluída.') : status === 'cancelada' ? 'Cancelada pelo painel.' : (ultimoErro || `O robô terminou com erro (código ${codigo}).`);
  await remoto(`concluir ${t.id} ${b64({ status, resumo: texto, novos: t.tipo === 'coleta' ? novos : undefined, ignorados: t.tipo === 'coleta' ? ignorados : undefined })}`);
  log(`🏁 Tarefa #${t.id} ${status}. ${texto}`);
}

(async () => {
  log(`🤖 Agente do painel ligado (${VERSAO}). Olho a fila a cada ${CFG.consultaMs / 1000}s. Deixe esta janela aberta; Ctrl+C para parar.`);
  let semServidor = false;
  for (;;) {
    const r = await remoto(`pegar ${VERSAO}`);
    if (!r) {
      if (!semServidor) { log('⚠️ Não consegui falar com o servidor (internet/SSH). Tento de novo em instantes.'); semServidor = true; }
    } else {
      if (semServidor) { log('✅ Servidor respondeu de novo.'); semServidor = false; }
      if (r.tarefa) { try { await executar(r.tarefa); } catch (e) { log('❌ Erro inesperado:', e.message); await remoto(`concluir ${r.tarefa.id} ${b64({ status: 'erro', resumo: 'Erro no agente: ' + e.message })}`); } continue; }
    }
    await esperar(CFG.consultaMs);
  }
})();
