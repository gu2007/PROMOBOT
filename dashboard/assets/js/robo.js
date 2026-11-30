/* =====================================================================
   robo.js — tela ROBÔ DO PC
   ---------------------------------------------------------------------
   O "robô do PC" (agente) roda no seu computador com o Chrome logado.
   O painel não fala direto com o PC: ele cria uma TAREFA no servidor e o
   PC pega a tarefa, executa e vai mandando o progresso.

   Rotas (back-end):
     GET  /api/robo/tarefas               -> { agente, ativa, historico }
     POST /api/robo/tarefas               -> cria tarefa (busca ou correção)
     GET  /api/robo/tarefas/:id           -> uma tarefa
     POST /api/robo/tarefas/:id/cancelar  -> cancela

   Atualização automática ("polling"):
     - a cada 4 s enquanto existe tarefa rodando;
     - a cada 30 s quando não tem nada (para ver se o PC ficou online).

   Funções do menu.js: icone, escaparHtml, mostrarAviso.
   ===================================================================== */

let estado = { agente: null, ativa: null, historico: [] };

let idTarefaAcompanhada = null;   // id da tarefa que estava rodando
let temporizador = null;

// Escolhas atuais dos botões de modo/escopo
const escolhas = { modo: "normal", escopo: "ativos" };

/* ---------- Textos para mostrar na tela ---------- */

const NOMES_STATUS = {
    pendente:   { texto: "Esperando o PC", cor: "aviso" },
    rodando:    { texto: "Rodando", cor: "ok" },
    cancelando: { texto: "Cancelando", cor: "aviso" },
    concluida:  { texto: "Concluída", cor: "ok" },
    erro:       { texto: "Erro", cor: "perigo" },
    cancelada:  { texto: "Cancelada", cor: "neutra" },
    expirada:   { texto: "Expirada", cor: "neutra" }
};

const NOMES_MODO = { normal: "Normal", elite: "Elite", mecanica: "Mecânica" };
const NOMES_ESCOPO = { ativos: "Só os ativos", todos: "Todos" };

const STATUS_ATIVOS = ["pendente", "rodando", "cancelando"];

function nomeTarefa(tarefa) {

    return tarefa.tipo === "coleta" ? "Busca de produtos" : "Correção de produtos";

}

// "Normal · 40 produtos" ou "Só os ativos · 40 produtos"
function detalheTarefa(tarefa) {

    const opcao = tarefa.tipo === "coleta"
        ? NOMES_MODO[tarefa.modo] || tarefa.modo
        : NOMES_ESCOPO[tarefa.escopo] || tarefa.escopo;

    return `${opcao || ""} · ${tarefa.quantidade} produtos`;

}

// Data/hora curta: "hoje 14:32" ou "28/11 09:10"
function quando(valor) {

    if (!valor) return "";

    const data = new Date(valor);

    if (isNaN(data)) return "";

    const hora = data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

    return data.toDateString() === new Date().toDateString()
        ? `hoje ${hora}`
        : `${data.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${hora}`;

}

// "há 2 min", "há 3 h"
function haQuanto(valor) {

    if (!valor) return "nunca";

    const segundos = Math.round((Date.now() - new Date(valor)) / 1000);

    if (isNaN(segundos)) return "";
    if (segundos < 60) return "agora há pouco";
    if (segundos < 3600) return `há ${Math.round(segundos / 60)} min`;
    if (segundos < 86400) return `há ${Math.round(segundos / 3600)} h`;

    return `há ${Math.round(segundos / 86400)} dias`;

}

// O "resumo" pode vir como texto ou como objeto. Transforma em HTML.
function htmlResumo(resumo) {

    if (!resumo) return "";

    if (typeof resumo === "string") return escaparHtml(resumo);

    return Object.entries(resumo)
        .map(([chave, valor]) => `${escaparHtml(chave)}: <strong>${escaparHtml(valor)}</strong>`)
        .join(" · ");

}

/* ---------- Buscar estado no servidor ---------- */
async function atualizar() {

    clearTimeout(temporizador);

    try {

        const resposta = await fetch("/api/robo/tarefas");
        const dados = await resposta.json();

        if (!dados.sucesso) throw new Error(dados.mensagem || "falhou");

        // A tarefa que estávamos acompanhando terminou? Mostra o resultado.
        if (idTarefaAcompanhada && (!dados.ativa || dados.ativa.id !== idTarefaAcompanhada)) {
            const terminada = (dados.historico || []).find(t => t.id === idTarefaAcompanhada);
            if (terminada) mostrarResultado(terminada);
            idTarefaAcompanhada = null;
        }

        estado = {
            agente: dados.agente || null,
            ativa: dados.ativa || null,
            historico: dados.historico || []
        };

        if (estado.ativa) idTarefaAcompanhada = estado.ativa.id;

        desenharTudo();

    } catch (erro) {

        console.error("Erro ao buscar tarefas:", erro);
        document.getElementById("statusAgente").innerHTML =
            `<span class="etiqueta perigo">Não foi possível falar com o servidor</span>`;

    }

    // Agenda a próxima atualização (mais rápida se tem tarefa rodando)
    temporizador = setTimeout(atualizar, estado.ativa ? 4000 : 30000);

}

/* ---------- Desenhar ---------- */
function desenharTudo() {

    desenharAgente();
    desenharTarefaAtiva();
    desenharHistorico();

    // Botões ficam bloqueados enquanto tem tarefa rodando
    const ocupado = !!estado.ativa;

    ["btnBuscar", "btnCorrigir"].forEach(id => {
        const botao = document.getElementById(id);
        botao.disabled = ocupado;
        botao.style.cursor = ocupado ? "not-allowed" : "";
        botao.title = ocupado ? "Espere a tarefa atual terminar" : "";
    });

}

function desenharAgente() {

    const caixa = document.getElementById("statusAgente");
    const agente = estado.agente;

    if (!agente) {
        caixa.innerHTML = `<span class="etiqueta neutra">PC nunca se conectou</span>`;
        return;
    }

    caixa.innerHTML = agente.online
        ? `<span class="etiqueta ok">● Robô do PC online</span>
           <span class="infoAgente">último contato ${haQuanto(agente.ultimoContato)}${agente.versao ? ` · versão ${escaparHtml(agente.versao)}` : ""}</span>`
        : `<span class="etiqueta perigo">● Robô do PC offline</span>
           <span class="infoAgente">último contato ${haQuanto(agente.ultimoContato)}. Ligue o PC e abra o robô para as tarefas rodarem.</span>`;

}

function desenharTarefaAtiva() {

    const cartao = document.getElementById("tarefaAtiva");
    const tarefa = estado.ativa;

    if (!tarefa) {
        cartao.style.display = "none";
        cartao.innerHTML = "";
        return;
    }

    const status = NOMES_STATUS[tarefa.status] || { texto: tarefa.status, cor: "neutra" };
    const progresso = tarefa.progresso || {};
    const linhas = (progresso.linhas || []).slice(-8);   // só as 8 últimas

    // Contadores só fazem sentido na busca
    const contadores = tarefa.tipo === "coleta"
        ? `<div class="contadoresTarefa">
               <div><span>Novos</span><strong>${progresso.novos ?? 0}</strong></div>
               <div><span>Ignorados</span><strong>${progresso.ignorados ?? 0}</strong></div>
           </div>`
        : "";

    // Aviso se a tarefa está esperando e o PC está desligado
    const avisoOffline = tarefa.status === "pendente" && estado.agente && !estado.agente.online
        ? `<p class="avisoFolha">O PC está offline. A tarefa começa sozinha quando o robô do PC ligar.</p>`
        : "";

    const htmlLinhas = linhas.length
        ? `<div class="logAtividade" style="margin-top:12px;">
               ${linhas.map(linha => `<div class="linhaLog linhaLog-info">${escaparHtml(typeof linha === "string" ? linha : linha.texto || JSON.stringify(linha))}</div>`).join("")}
           </div>`
        : "";

    cartao.style.display = "";
    cartao.innerHTML = `
        <div class="topoTarefa">
            <div>
                <strong>${nomeTarefa(tarefa)}</strong>
                <small>${escaparHtml(detalheTarefa(tarefa))} · começou ${quando(tarefa.iniciadoEm || tarefa.criadoEm)}</small>
            </div>
            <span class="etiqueta ${status.cor}">${status.texto}</span>
        </div>

        <div class="barraAndamento" aria-hidden="true"><div></div></div>

        <p class="textoProgresso">${escaparHtml(progresso.texto || "Preparando...")}</p>

        ${contadores}
        ${avisoOffline}
        ${htmlLinhas}

        <button class="perigo largo" style="margin-top:14px;" id="btnCancelar"
                ${tarefa.status === "cancelando" ? "disabled" : ""}>
            ${tarefa.status === "cancelando" ? "Cancelando..." : `${icone("fechar")} Cancelar tarefa`}
        </button>
    `;

    const botaoCancelar = document.getElementById("btnCancelar");
    if (botaoCancelar) botaoCancelar.addEventListener("click", () => cancelarTarefa(tarefa.id));

}

function desenharHistorico() {

    const lista = document.getElementById("historico");

    if (estado.historico.length === 0) {
        lista.innerHTML = `<p class="estadoVazio">Nenhuma tarefa ainda. Use os botões acima para começar.</p>`;
        return;
    }

    lista.innerHTML = estado.historico.map(tarefa => {

        const status = NOMES_STATUS[tarefa.status] || { texto: tarefa.status, cor: "neutra" };

        return `
            <div class="itemHistorico">
                <span class="quadradoIcone ${tarefa.tipo === "coleta" ? "ok" : "aviso"}">${icone(tarefa.tipo === "coleta" ? "busca" : "ferramenta")}</span>
                <div class="textoHistorico">
                    <strong>${nomeTarefa(tarefa)}</strong>
                    <small>${escaparHtml(detalheTarefa(tarefa))} · ${quando(tarefa.fimEm || tarefa.criadoEm)}</small>
                    ${tarefa.resumo ? `<p>${htmlResumo(tarefa.resumo)}</p>` : ""}
                </div>
                <span class="etiqueta ${status.cor}">${status.texto}</span>
            </div>
        `;

    }).join("");

}

// Caixa que aparece quando uma tarefa termina
function mostrarResultado(tarefa) {

    const caixa = document.getElementById("resultadoTarefa");
    const status = NOMES_STATUS[tarefa.status] || { texto: tarefa.status, cor: "neutra" };
    const deuCerto = tarefa.status === "concluida";

    const proximoPasso = deuCerto
        ? (tarefa.tipo === "coleta"
            ? "Os produtos novos entram no sistema em até 5 min."
            : "As correções entram no sistema em até 5 min.")
        : "";

    caixa.innerHTML = `
        <section class="cartaoResultado ${deuCerto ? "ok" : "perigo"}" role="status">
            <div class="topoTarefa">
                <strong>${nomeTarefa(tarefa)}: ${status.texto.toLowerCase()}</strong>
                <button class="fantasma redondo" onclick="this.closest('.cartaoResultado').remove()" aria-label="Fechar">${icone("fechar")}</button>
            </div>
            ${tarefa.resumo ? `<p>${htmlResumo(tarefa.resumo)}</p>` : ""}
            ${proximoPasso ? `<p><strong>${proximoPasso}</strong></p>` : ""}
        </section>
    `;

    mostrarAviso(deuCerto ? "Tarefa concluída" : `Tarefa ${status.texto.toLowerCase()}`, deuCerto ? "" : "erro");

}

/* ---------- Ações ---------- */

// Garante que a quantidade fica entre o mínimo e o máximo
function lerQuantidade(idCampo) {

    const campo = document.getElementById(idCampo);
    const minimo = Number(campo.min);
    const maximo = Number(campo.max);
    let valor = Math.round(Number(campo.value) || 40);

    valor = Math.min(maximo, Math.max(minimo, valor));
    campo.value = valor;

    return valor;

}

async function criarTarefa(corpo) {

    document.getElementById("resultadoTarefa").innerHTML = "";

    ["btnBuscar", "btnCorrigir"].forEach(id => (document.getElementById(id).disabled = true));

    try {

        const resposta = await fetch("/api/robo/tarefas", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(corpo)
        });

        const dados = await resposta.json();

        if (resposta.status === 409) {
            mostrarAviso("Já existe uma tarefa rodando. Espere ela terminar.", "erro");
        } else if (!dados.sucesso) {
            mostrarAviso(dados.mensagem || "Não foi possível criar a tarefa.", "erro");
        } else {
            // aviso != null quer dizer que o PC está desligado
            mostrarAviso(dados.aviso || "Tarefa enviada para o PC");
            if (dados.tarefa) idTarefaAcompanhada = dados.tarefa.id;
        }

    } catch (erro) {

        console.error("Erro ao criar tarefa:", erro);
        mostrarAviso("Erro de conexão. Tente de novo.", "erro");

    }

    atualizar();

}

async function cancelarTarefa(id) {

    if (!confirm("Cancelar a tarefa em andamento?\n\nO que já foi feito até agora continua salvo.")) return;

    try {

        const resposta = await fetch(`/api/robo/tarefas/${id}/cancelar`, { method: "POST" });
        const dados = await resposta.json();

        mostrarAviso(dados.sucesso ? "Pedido de cancelamento enviado" : (dados.mensagem || "Não foi possível cancelar"),
            dados.sucesso ? "" : "erro");

    } catch (erro) {

        mostrarAviso("Erro de conexão. Tente de novo.", "erro");

    }

    atualizar();

}

/* ---------- Começo ---------- */

document.getElementById("iconeBuscar").innerHTML = icone("busca");
document.getElementById("iconeCorrigir").innerHTML = icone("ferramenta");

// Botões de escolha (Normal/Elite/Mecânica e Só ativos/Todos)
[["escolhaModo", "modo"], ["escolhaEscopo", "escopo"]].forEach(([idGrupo, chave]) => {

    document.getElementById(idGrupo).addEventListener("click", evento => {

        const botao = evento.target.closest("[data-valor]");
        if (!botao) return;

        escolhas[chave] = botao.dataset.valor;

        botao.parentElement.querySelectorAll("button").forEach(b => {
            const marcado = b === botao;
            b.classList.toggle("ativo", marcado);
            b.setAttribute("aria-checked", marcado);
        });

    });

});

// Botões − e + das quantidades
document.addEventListener("click", evento => {

    const botao = evento.target.closest("[data-ajuste]");
    if (!botao) return;

    const campo = document.getElementById(botao.dataset.ajuste);
    campo.value = Number(campo.value) + Number(botao.dataset.passo);
    lerQuantidade(botao.dataset.ajuste);

});

document.getElementById("btnBuscar").addEventListener("click", () => {
    criarTarefa({ tipo: "coleta", modo: escolhas.modo, quantidade: lerQuantidade("quantidadeColeta") });
});

document.getElementById("btnCorrigir").addEventListener("click", () => {
    criarTarefa({ tipo: "revisao", escopo: escolhas.escopo, quantidade: lerQuantidade("quantidadeRevisao") });
});

// Quando você volta para esta aba do navegador, atualiza na hora
document.addEventListener("visibilitychange", () => {
    if (!document.hidden) atualizar();
});

atualizar();
