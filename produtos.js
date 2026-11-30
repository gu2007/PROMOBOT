const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'config.json');

const marcasConhecidas = [
    'Bosch',
    'Makita',
    'The Black Tools',
    'DeWalt',
    'Vonder',
    'Worker',
    'Stanley',
    'Tramontina',
    'Black+Decker',
    'Black & Decker',
    'Einhell',
    'Ingco',
    'WAP',
    'Philips',
    'Philco',
    'Mondial',
    'Britânia',
    'Electrolux',
    'Samsung',
    'LG',
    'Motorola',
    'Apple',
    'Lenovo',
    'Dell',
    'Asus',
    'Acer',
    'Kingston',
    'Sandisk',
    'TP-Link',
    'Intelbras',
    'Logitech',
    'HyperX',
    'Redragon',
    'Corsair'
];

const PRODUCTS_PATH = path.join(__dirname, 'products.json');

// Com quanto de "parecido" (0 a 1) dois títulos já contam como suspeitos, e
// qual a diferença de preço máxima aceitável (15%) para reforçar a suspeita.
const SIMILARIDADE_MINIMA_TITULO = 0.5;
const TOLERANCIA_PRECO = 0.15;

function normalizarTitulo(titulo) {

    return (titulo || '')
        .toString()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

}

function calcularSimilaridadeTitulos(tituloA, tituloB) {

    const palavrasA = new Set(
        normalizarTitulo(tituloA).split(' ').filter(palavra => palavra.length >= 3)
    );

    const palavrasB = new Set(
        normalizarTitulo(tituloB).split(' ').filter(palavra => palavra.length >= 3)
    );

    if (palavrasA.size === 0 || palavrasB.size === 0) return 0;

    let palavrasEmComum = 0;

    palavrasA.forEach(palavra => {
        if (palavrasB.has(palavra)) palavrasEmComum++;
    });

    const totalPalavrasUnicas = new Set([...palavrasA, ...palavrasB]).size;

    return palavrasEmComum / totalPalavrasUnicas;

}

function precosSaoProximos(precoA, precoB) {

    if (typeof precoA !== 'number' || typeof precoB !== 'number') return false;
    if (precoA <= 0 || precoB <= 0) return false;

    const diferenca = Math.abs(precoA - precoB) / Math.max(precoA, precoB);

    return diferenca <= TOLERANCIA_PRECO;

}

function normalizarMarketplace(marketplace) {

    return (marketplace || '')
        .toString()
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '');

}

// Procura, entre os produtos já cadastrados no mesmo marketplace, algum com
// título muito parecido e preço próximo do produto novo. Se achar, retorna
// esse produto (o "original" suspeito); senão, retorna null.
function encontrarDuplicataSuspeita(produtoNovo, produtosExistentes) {

    const marketplaceNovo = normalizarMarketplace(produtoNovo.marketplace);

    const candidatos = produtosExistentes.filter(
        p => normalizarMarketplace(p.marketplace) === marketplaceNovo
    );

    for (const candidato of candidatos) {

        const similaridade = calcularSimilaridadeTitulos(produtoNovo.titulo, candidato.titulo);

        if (similaridade >= SIMILARIDADE_MINIMA_TITULO && precosSaoProximos(produtoNovo.preco, candidato.preco)) {
            return candidato;
        }

    }

    return null;

}

// Um produto só conta como "com desconto real" se tiver um preço antigo
// preenchido e esse preço antigo for de fato maior que o preço atual. Sem
// isso não é uma promoção de verdade, só um preço normal — e por isso o
// produto não deve ficar ativo nem ser mandado pro grupo.
function produtoSemDescontoReal(produto) {

    const precoAntigo = Number(produto.precoAntigo);
    const preco = Number(produto.preco);

    if (!precoAntigo || isNaN(precoAntigo)) return true;
    if (isNaN(preco)) return true;
    if (precoAntigo <= preco) return true;

    return false;

}

// ---- Banco de dados (SQLite) ----
// Se "bancoDeDados": true no config.json, os produtos ficam no banco (banco.js) e o
// products.json vira só um espelho de leitura. Se for false/ausente, tudo funciona como
// antes (arquivo JSON). A flag é relida a cada 10 s.
const banco = require('./banco');
let flagBanco = { valor: false, lidoEm: 0 };

function usarBanco() {
    const agora = Date.now();
    if (agora - flagBanco.lidoEm > 10 * 1000) {
        flagBanco.lidoEm = agora;
        try {
            const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
            flagBanco.valor = cfg.bancoDeDados === true;
        } catch (_) {
            flagBanco.valor = false;
        }
    }
    return flagBanco.valor;
}

function carregarProdutosDoJson() {
    if (!fs.existsSync(PRODUCTS_PATH)) return [];

    return JSON.parse(
        fs.readFileSync(PRODUCTS_PATH, 'utf8').replace(/^\uFEFF/, '')
    );
}

function carregarProdutos() {
    if (usarBanco()) {
        try {
            return banco.lerTodos();
        } catch (erro) {
            // Leitura nunca derruba o robô: usa o espelho (products.json), que é atualizado a cada mudança.
            console.error('⚠️ Banco de dados falhou na leitura, usando o products.json:', erro.message);
            return carregarProdutosDoJson();
        }
    }
    return carregarProdutosDoJson();
}

// Grava num arquivo temporário e só depois troca pelo products.json. Se o
// processo for interrompido no meio da gravação (falta de memória, queda de
// energia, restart), o products.json antigo continua inteiro em vez de ficar
// cortado pela metade.
function salvarProdutos(produtos) {
    if (usarBanco()) {
        banco.salvarTodos(produtos);
        return;
    }

    const temporario = PRODUCTS_PATH + '.tmp';

    fs.writeFileSync(
        temporario,
        JSON.stringify(produtos, null, 2)
    );

    fs.renameSync(temporario, PRODUCTS_PATH);
}

function listarProdutos() {
    return carregarProdutos();
}

function adicionarProduto(produtoNovo) {

    const produtos = carregarProdutos();

    const linkValido = produtoNovo.linkAfiliado && produtoNovo.linkAfiliado !== 'LINK_NAO_CONFIRMADO';

    const existente = linkValido
        ? produtos.find(p => p.linkAfiliado === produtoNovo.linkAfiliado)
        : null;

    if (existente) {

        Object.assign(existente, produtoNovo);

        existente.id = existente.id;
        existente.enviado = existente.enviado || 0;
        existente.criadoEm = existente.criadoEm;
        existente.atualizadoEm = new Date().toISOString();

        if (produtoSemDescontoReal(existente)) {
            existente.ativo = false;
        }

    } else {

        produtoNovo.id =
            produtos.length > 0
                ? Math.max(...produtos.map(p => p.id)) + 1
                : 1;

        produtoNovo.enviado = 0;
        produtoNovo.ultimaDivulgacao = null;
        produtoNovo.criadoEm = new Date().toISOString();
        produtoNovo.atualizadoEm = null;
        produtoNovo.ativo = typeof produtoNovo.ativo === 'boolean' ? produtoNovo.ativo : true;

        const duplicataSuspeita = encontrarDuplicataSuspeita(produtoNovo, produtos);

        if (duplicataSuspeita) {

            produtoNovo.duplicataSuspeita = true;
            produtoNovo.duplicataDeId = duplicataSuspeita.id;

            // Trava a divulgação até revisão manual na aba de Duplicados,
            // evitando mandar pro grupo um produto que pode ser repetido.
            produtoNovo.ativo = false;

        } else {

            produtoNovo.duplicataSuspeita = false;
            produtoNovo.duplicataDeId = null;

        }

        if (produtoSemDescontoReal(produtoNovo)) {
            produtoNovo.ativo = false;
        }

        produtos.push(produtoNovo);

    }

    salvarProdutos(produtos);

    return existente || produtoNovo;

}

function listarProdutosAtivos() {
    return carregarProdutos().filter(p => p.ativo);
}

function totalProdutos() {
    return carregarProdutos().length;
}

function totalProdutosAtivos() {
    return listarProdutosAtivos().length;
}

function totalCategorias() {

    const categorias = carregarProdutos().map(p => p.categoria);

    return [...new Set(categorias)].length;

}

function buscarProduto(id) {

    id = Number(id);

    return carregarProdutos().find(produto => produto.id === id);

}

// Embaralha um array no lugar (Fisher-Yates), sem viés de posição.
function embaralhar(lista) {
    for (let i = lista.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [lista[i], lista[j]] = [lista[j], lista[i]];
    }
    return lista;
}

// ---- Diversidade das divulgações ----
const normalizarTexto = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// "Tipo" do produto = primeira palavra relevante do título (martelo, compressor, pistola...).
function tipoDoProduto(p) {
    const ignorar = new Set(['kit', 'jogo', 'conjunto', 'caixa', 'maleta', 'para', 'com', 'de', 'profissional']);
    const palavras = normalizarTexto(p.titulo).match(/[a-z]{4,}/g) || [];
    return palavras.find(w => !ignorar.has(w)) || '';
}

function marcaDoProduto(p) {
    const marcas = ['makita', 'dewalt', 'gedore', 'milwaukee', 'hikoki', 'wurth', 'irwin', 'bosch', 'stanley', 'metabo', 'knipex',
        'hilti', 'black decker', 'the black tools', 'tramontina', 'vonder', 'sparta', 'wap', 'worker', 'mtx', 'tork', 'einhell',
        'ingco', 'karcher', 'skil', 'schulz', 'chiaperini', 'robust', 'evolut', 'bellota'];
    const t = ' ' + normalizarTexto(p.titulo).replace(/[^a-z0-9]+/g, ' ') + ' ';
    return marcas.find(m => t.includes(' ' + m + ' ')) || '';
}

// Escolhe, entre "candidatos", o menos parecido com as últimas divulgações.
// Pontos de repetição (menor = melhor): mesmo tipo nas últimas 8 (x3), mesma
// categoria nas últimas 10 (x2), mesma marca nas últimas 5 (x1).
function escolherComDiversidade(candidatos, todos) {
    if (!candidatos.length) return null;
    const recentes = todos
        .filter(p => p.ultimaDivulgacao)
        .sort((x, y) => new Date(y.ultimaDivulgacao) - new Date(x.ultimaDivulgacao))
        .slice(0, 10);
    const tipos = recentes.slice(0, 8).map(tipoDoProduto);
    const cats = recentes.map(p => p.categoria);
    const marcas = recentes.slice(0, 5).map(marcaDoProduto);
    let melhor = null;
    let melhorNota = Infinity;
    for (const c of candidatos) { // já vêm embaralhados: empate = sorteio
        const tipo = tipoDoProduto(c);
        const marca = marcaDoProduto(c);
        const nota = 3 * (tipo ? tipos.filter(t => t === tipo).length : 0)
            + 2 * cats.filter(x => x === c.categoria).length
            + (marca ? marcas.filter(m => m === marca).length : 0);
        if (nota < melhorNota) { melhorNota = nota; melhor = c; }
    }
    return melhor;
}

// Escolhe o próximo produto a ser enviado SEM marcá-lo como enviado. Quem
// chama deve chamar registrarEnvio(id) só depois que a mensagem realmente
// sair, para que um envio que falhou não "queime" o produto.
// idsExcluidos (opcional): ids que não podem ser escolhidos agora.
function escolherProximoProduto(idsExcluidos) {

    const excluidos = new Set(idsExcluidos || []);

    let intervaloHoras = 24;

    if (fs.existsSync(CONFIG_PATH)) {
        const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
        if (typeof config.intervaloRepeticaoHoras === 'number') {
            intervaloHoras = config.intervaloRepeticaoHoras;
        }
    }

    const agora = Date.now();

    const produtos = listarProdutosAtivos().filter(p => {
        if (excluidos.has(p.id)) return false;
        if (!p.ultimaDivulgacao) return true;
        const horasDesdeEnvio = (agora - new Date(p.ultimaDivulgacao).getTime()) / (1000 * 60 * 60);
        return horasDesdeEnvio >= intervaloHoras;
    });

    if (produtos.length === 0) return null;

    // Prioridade continua sendo quem foi menos enviado (fairness/rotação).
    // Dentro do grupo de quem foi enviado o mesmo número de vezes, a
    // escolha é aleatória em vez de seguir a ordem de cadastro ou a data da
    // última divulgação — evita que produtos da mesma marca, cadastrados em
    // sequência, saiam um atrás do outro.
    const menorEnviado = Math.min(...produtos.map(p => p.enviado || 0));
    const candidatos = produtos.filter(p => (p.enviado || 0) === menorEnviado);

    embaralhar(candidatos);

    // Diversidade: dentre os candidatos, prefere o que MENOS se parece com as
    // últimas divulgações (mesmo tipo de produto, mesma categoria, mesma marca).
    try {
        return escolherComDiversidade(candidatos, carregarProdutos());
    } catch (erro) {
        console.error('⚠️ Diversidade falhou, usando escolha simples:', erro.message);
        return candidatos[0];
    }

}

// Marca um produto como enviado agora (soma 1 em "enviado" e atualiza a data
// da última divulgação). Retorna o produto atualizado, ou null se não existir.
function registrarEnvio(id) {

    const todos = carregarProdutos();

    const produtoReal = todos.find(p => p.id === Number(id));

    if (!produtoReal) return null;

    produtoReal.enviado = (produtoReal.enviado || 0) + 1;
    produtoReal.ultimaDivulgacao = new Date().toISOString();

    salvarProdutos(todos);

    if (usarBanco()) {
        try { banco.registrarEnvio(produtoReal.id); } catch (erro) { console.error('⚠️ Não registrei o envio no histórico:', erro.message); }
    }

    return produtoReal;

}

// Mantida para compatibilidade: escolhe e já marca como enviado, no mesmo
// passo (comportamento antigo). O envio automático do robô usa
// escolherProximoProduto + registrarEnvio, que só marca após o envio dar certo.
function proximoProduto() {

    const escolhido = escolherProximoProduto();

    if (!escolhido) return null;

    return registrarEnvio(escolhido.id);

}

// Diferença mínima de preço (10%) pra considerar que "mudou de verdade" e
// vale a pena atualizar sozinho + avisar você, evitando ruído por centavos
// de arredondamento.
const TOLERANCIA_MUDANCA_PRECO = 0.10;

// Acima disso (30%), a diferença é grande demais pra confiar cegamente na
// leitura da IA — é mais provável ser erro de leitura (preço parcelado,
// variação errada, produto errado) do que uma promoção real. Nesses casos
// o sistema não aplica sozinho, só sugere e espera confirmação manual.
const TOLERANCIA_SUGESTAO_MAXIMA = 0.30;

// Aplica o resultado da verificação de um produto: se ficou indisponível,
// desativa e marca pra revisão; se o preço mudou pouco (10%-30%), atualiza
// sozinho e marca pra revisão; se mudou muito (acima de 30%), não mexe no
// preço, só guarda a sugestão pra aprovação manual; se a IA achou uma foto
// que ainda não tínhamos, salva sem gerar alerta de revisão.
function aplicarResultadoVerificacao(id, resultado) {

    const produtos = carregarProdutos();

    const produto = produtos.find(p => p.id === Number(id));

    if (!produto) return;

    let houveMudancaSilenciosa = false;

    if (
        resultado.imagemUrl &&
        typeof resultado.imagemUrl === 'string' &&
        resultado.imagemUrl.startsWith('http') &&
        produto.imagem !== resultado.imagemUrl
    ) {
        produto.imagem = resultado.imagemUrl;
        houveMudancaSilenciosa = true;
    }

    if (resultado.disponivel === false) {

        produto.ativo = false;
        produto.alteracaoDetectada = true;
        produto.tipoAlteracao = 'indisponivel';
        produto.dataVerificacao = new Date().toISOString();

        salvarProdutos(produtos);
        return;

    }

    if (typeof resultado.preco === 'number' && resultado.preco > 0) {

        const precoAtual = produto.preco;
        const diferenca = Math.abs(resultado.preco - precoAtual) / Math.max(resultado.preco, precoAtual);

        if (diferenca > TOLERANCIA_SUGESTAO_MAXIMA) {

            produto.precoSugerido = resultado.preco;
            produto.alteracaoDetectada = true;
            produto.tipoAlteracao = 'preco_sugerido';
            produto.dataVerificacao = new Date().toISOString();

            salvarProdutos(produtos);
            return;

        }

        if (diferenca >= TOLERANCIA_MUDANCA_PRECO) {

            produto.precoAnterior = precoAtual;
            produto.preco = resultado.preco;
            produto.alteracaoDetectada = true;
            produto.tipoAlteracao = 'preco';
            produto.dataVerificacao = new Date().toISOString();

            salvarProdutos(produtos);
            return;

        }

    }

    if (houveMudancaSilenciosa) {
        salvarProdutos(produtos);
    }

}

function listarAlteracoesDetectadas() {
    return carregarProdutos().filter(p => p.alteracaoDetectada);
}

module.exports = {

    carregarProdutos,
    salvarProdutos,

    listarProdutos,
    listarProdutosAtivos,

    totalProdutos,
    totalProdutosAtivos,
    totalCategorias,

    buscarProduto,

    adicionarProduto,

    produtoSemDescontoReal,

    escolherProximoProduto,
    escolherComDiversidade,
    registrarEnvio,
    proximoProduto,

    aplicarResultadoVerificacao,
    listarAlteracoesDetectadas,

    // Reaproveitadas pelo buscador automático de produto no Mercado Livre
    // (resolvedorAfiliado.js), pra não duplicar a lógica de comparação de
    // título/preço em dois lugares.
    calcularSimilaridadeTitulos,
    precosSaoProximos

};