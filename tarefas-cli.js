// Ponte usada pelo agente do PC (coletor/agente.js) via SSH. Não é para uso manual.
//   node tarefas-cli.js pegar [versao]
//   node tarefas-cli.js progresso <id> <json-em-base64>
//   node tarefas-cli.js concluir  <id> <json-em-base64>
const t = require('./tarefas-robo');
const [, , cmd, a, b] = process.argv;
const dec = (s) => { try { return JSON.parse(Buffer.from(s || '', 'base64').toString('utf8')); } catch (_) { return {}; } };
let saida;
try {
  if (cmd === 'pegar') saida = t.pegarProxima(a);
  else if (cmd === 'progresso') saida = t.progresso(Number(a), dec(b));
  else if (cmd === 'concluir') saida = t.concluir(Number(a), dec(b));
  else saida = { erro: 'comando desconhecido' };
} catch (e) {
  saida = { erro: e.message };
}
console.log(JSON.stringify(saida));
