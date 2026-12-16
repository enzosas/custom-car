// config.ts
//
// Tudo em unidades do SI: comprimentos em metros, tempo em segundos, massas não aparecem (se cancelam). Para ficar
// legível, velocidades do carro vêm em km/h e giros em graus/s (a física converte na entrada).

// ajustes técnicos que não aparecem aqui (decolagem nas cristas, rastro de pneu, giro em baixa velocidade,
// recuperação da aderência) ficam em FIS, no Veiculo.ts
const FISICA_BASE = {
    // motor e freio
    aceleracao: 10.8,             // m/s²: aceleração do motor partindo do zero (cai perto da velocidade máxima)
    frenagem: 14.4,               // m/s²: desaceleração do freio (e da ré trocando de sentido)
    velMaxKmh: 200,               // km/h
    velMaxReKmh: 43.2,            // km/h: velocidade máxima de ré
    perdaPontoMorto: 0.066,       // 1/s: fração da velocidade perdida por segundo sem acelerar nem frear
    // direção
    giroGrausS: 103.13,           // graus/s: rotação do carro com o volante todo virado
    tempoVolante: 0.658,          // s: quanto o volante demora para responder (constante de tempo)
    aderenciaLateral: 1.828,      // 1/s: quanto do deslize lateral os pneus corrigem por segundo (maior = gruda mais;
                                  // o deslize cai como e^(-1,828·t): metade em 0,38 s, quase todo em 1,6 s)
    aderenciaFreioMao: 0.907,     // 1/s: a aderência lateral enquanto o freio de mão está puxado (menor = drift mais longo);
                                  // independente da aderência lateral (0,907 dá o mesmo drift de antes: metade de 1,828)
    // pulo
    alturaPulo: 1.633,            // m: altura do pulo com carga cheia (a gravidade muda só o tempo no ar)
    fatorPuloMinimo: 0.55,        // fração da velocidade do pulo sem carga
    tempoCargaPulo: 0.6,          // s: tempo segurando para a carga cheia
    gravidade: 9.81,              // m/s²
};

/**
 * Suspensão da carroceria (só visual: não muda por onde o carro anda), com grandezas de um carro de verdade.
 * A inclinação ao frear, acelerar e fazer curva SAI DELAS (transferência de peso), junto com o entre-eixos e a
 * distância entre rodas das dimensões; a massa do carro se cancela nas contas, por isso não aparece aqui.
 */
const SUSPENSAO_BASE = {
    frequencia: 1.42,             // Hz: frequência natural da suspensão (carro comum 1 a 1,5; esportivo 2 a 3)
    amortecimento: 0.45,          // fração do amortecimento crítico (carro comum 0,2 a 0,4; 1 = volta sem balançar)
    alturaCentroMassa: 0.55,      // m: altura do centro de massa acima do chão; mais alto = inclina mais
    barraEstabilizadora: 2.5,     // quantas vezes a rolagem nas curvas é mais dura que a mola sozinha (1 = sem barra)
    curso: 0.19,                  // m: quanto a suspensão comprime ou estica; nunca passa da altura do chão
};

const COCKPIT_BASE = {
    taxaBaseCockpitTras: 0.1,
    taxaTopoCockpitTras: 0.2,
    taxaTopoCockpitFrente: 0.6,
    taxaBaseCockpitFrente: 0.7,
};

/** Carro procedural (o "vermelho") */
/**
 * Largura total do asfalto (m): as faixas, mais a linha lateral e a margem de cada lado.
 * Com 1 faixa não há linha no meio; com várias, metade vai para cada sentido (com número ímpar, o sentido em que a pista
 * é gerada fica com a faixa a mais). Ver Estrada.gerarMarcacoesChunk.
 */
export function larguraPista(e: { faixas: number; larguraFaixa: number; linhaLargura: number; linhaMargem: number }): number {
    const n = Math.max(1, Math.round(e.faixas));
    return n * Math.max(0.5, e.larguraFaixa) + 2 * (Math.max(0, e.linhaMargem) + Math.max(0.005, e.linhaLargura));
}

export const PERFIL_CARRO_VERMELHO = {
    dimensoes: {                 // metros
        largura: 1.0,
        comprimento: 2.0,
        alturachao: 0.2,
        alturaporta: 0.45,
        alturaparabrisa: 0.45,
        comprimentorodas: 1.3,
        largurarodas: 1.0,
        offsetchassi: 0.0,
        ...COCKPIT_BASE,
    },
    rodas: { raio: 0.2, largura: 0.15, segmentos: 16 },   // metros
    fisica: { ...FISICA_BASE },
    // carro menor e mais duro que o GLB
    suspensao: { ...SUSPENSAO_BASE, frequencia: 1.95, amortecimento: 0.33, alturaCentroMassa: 0.35 },
};

/** Carro carregado de um modelo .glb */
export const PERFIL_CARRO_GLB = {
    dimensoes: {                 // metros
        largura: 1.0,
        comprimento: 4.0,
        alturachao: 0.2,
        alturaporta: 0.45,
        alturaparabrisa: 0.45,
        comprimentorodas: 2.65,
        largurarodas: 1.59,
        offsetchassi: 0.01,
        ...COCKPIT_BASE,
    },
    rodas: { raio: 0.32, largura: 0.15, segmentos: 16 },  // metros
    fisica: { ...FISICA_BASE, aderenciaLateral: 3 },
    suspensao: { ...SUSPENSAO_BASE },
};

export type PerfilCarro = typeof PERFIL_CARRO_VERMELHO;

export const GAME_CONFIG = {
    pilotoAutomaticoOn: false,
    // o jogo sempre come a no carro vermelho; o Jogo troca para o perfil GLB com a tecla X
    carro: structuredClone(PERFIL_CARRO_VERMELHO) as PerfilCarro,
    /** amassados no carro (vermelho e .glb) quando ele bate (vale para os dois estilos; fica fora da memória de cada estilo) */
    /**
     * Regiões de bioma (só no estilo retro, com a paleta ligada): o mapa vira manchas de `tamanho` metros, cada uma com um
     * bioma sorteado da lista pela `chance`. Cada bioma tem cor do chão, árvores, grama e superfície próprias. Para criar
     * um bioma novo, some uma entrada na lista (ver Biomas.ts). A neve e a rocha continuam vindo da altitude e da encosta.
     */
    biomas: {
        ligado: true,
        tamanho: 1600,               // m: tamanho aproximado de cada região
        transicao: 140,              // m: largura da faixa em que dois biomas vizinhos se misturam
        lista: [
            {
                nome: 'campo aberto', chance: 1.0, superficie: 'grama',
                cor: [0.45, 0.57, 0.22],         // verde vivo de gramado
                arvores: 0.12, pinheiros: 0.0, tinta: [1, 1, 1, 0],
                grama: 1.0, moitas: 1.0,
            },
            {
                nome: 'pinheiral', chance: 1.0, superficie: 'grama',
                cor: [0.30, 0.42, 0.20],         // verde escuro, de sombra de mata
                arvores: 1.7, pinheiros: 1.0, tinta: [1, 1, 1, 0],
                grama: 0.3, moitas: 1.0,
            },
            {
                nome: 'bosque de outono', chance: 1.0, superficie: 'outono',
                cor: [0.62, 0.46, 0.24],         // ocre de folhas secas
                arvores: 1.0, pinheiros: 0.0, tinta: [1.9, 0.95, 0.35, 0.85],   // so copa larga: pinheiro nao fica laranja
                grama: 0.5, moitas: 1.0,
            },
            {
                nome: 'deserto', chance: 0.7, superficie: 'deserto',
                cor: [0.80, 0.70, 0.52],
                arvores: 0.0, pinheiros: 0.0, tinta: [1, 1, 1, 0],
                grama: 0.0, moitas: 1.0,
            },
            {
                nome: 'cerrado', chance: 0.8, superficie: 'grama',
                cor: [0.70, 0.62, 0.30],         // capim seco amarelado (a grama em camadas pega esta cor)
                arvores: 0.18, pinheiros: 0.0, tinta: [1.05, 1.1, 0.5, 0.5],   // copa larga verde-oliva
                grama: 1.0, moitas: 0.15,
            },
            {
                nome: 'mata mista', chance: 1.0, superficie: 'grama',
                cor: [0.38, 0.50, 0.21],         // verde médio
                arvores: 1.2, pinheiros: 0.5, tinta: [1, 1, 1, 0],
                grama: 0.6, moitas: 2.0,
            },
            {
                nome: 'pinheiral nevado', chance: 0.6, superficie: 'neve',
                cor: [0.93, 0.95, 0.98],
                arvores: 0.45, pinheiros: 1.0, tinta: [1, 1, 1, 0], neveCopa: 0.7,
                grama: 0.0, moitas: 0.0,
            },
        ] as {
            nome: string; chance: number; superficie: 'grama' | 'outono' | 'deserto' | 'neve'; cor: number[];
            arvores: number; pinheiros: number; tinta: number[]; grama: number; moitas?: number; neveCopa?: number;
        }[],
    },
    amassados: {
        ligado: true,
        forca: 1.0,              // multiplica a profundidade de cada amassado
        profundidadeMax: 7,      // m: o quanto a lataria pode afundar num ponto, somando todas as batidas
        velocidadeMinima: 10,    // km/h: batidas mais fracas que isso (na direção do obstáculo) não amassam
    },
    /** sons (sintetizados, ver Som.ts); M liga e desliga */
    som: {
        ligado: true,
        volume: 0.25,
        motor: 0.0,              // volume do motor
        pneus: 0.5,              // pneus cantando e rodando na terra
        ambiente: 0.25,          // vento e grilos à noite
    },
    /** faróis do carro (estilo retro): iluminam o chão, a grama e as árvores à frente; L acende e apaga */
    farois: {
        automatico: true,        // acendem sozinhos quando o sol baixa
        intensidade: 3.0,        // força da luz no centro do feixe
        alcance: 70,             // m: até onde a luz chega
        abertura: 32,            // graus: meia abertura do feixe para os lados
    },
    /** interruptores (liga/desliga) do painel; cada chave aqui vira uma linha de switch via `interruptores` em painelCampos.ts */
    opcoes: {
        rodasVisiveis: true,
        /** qualidade gráfica: 0 = automática (desce e sobe sozinha para segurar 60 fps), 1 baixa, 2 media, 3 alta, 4 ultra */
        qualidade: 0,
        /** sombras: meia largura da área com sombra em volta do carro (m); mais = vai mais longe, menos nítida */
        alcanceSombra: 200,
        /** sombras: resolução do mapa (1 = 1024, 2 = 2048, 3 = 4096, 4 = 8192); mais = mais nítida e mais pesada */
        qualidadeSombra: 1,
        /** false = low poly (padrão); true = visual de PS2 (GT4). Alterna também com a tecla G */
        estiloPS2: true,
        /** estilo PS2: altura interna fixa do desenho, em pixels (o PS2 fazia 480 linhas; o padrão aqui é 360); o navegador amplia com filtro bilinear */
        alturaInternaPS2: 360,
        /** estilo PS2: onde a neblina começa e onde cobre tudo (m); no low poly são 500 e 1500 */
        neblinaInicioPS2: 150,
        neblinaFimPS2: 900,
        /** estilo PS2: quanto o horizonte (céu, neblina e fundo) é puxado para um azul-acinzentado de dia; 0 = nada, 1 = todo */
        tomHorizontePS2: 0.55,
        /** estilo PS2: tamanho das texturas do chão (1 = padrão; 2 = o dobro, mais esticadas; 0.5 = a metade, mais repetidas) */
        escalaTexturaPS2: 1,
        /** estilo PS2: força do detalhe da grama (0 = grama lisa, 1 = a textura inteira) */
        contrasteGramaPS2: 1,
        /** estilo PS2: quanto da COR da foto de grama entra no detalhe (0 = só claro e escuro, 1 = a cor toda, com as folhas secas laranja) */
        corDetalheGramaPS2: 0.35,
        /** estilo PS2: força do detalhe de pedra, neve, areia e terra de outono (0 = cor lisa, 1 = a textura inteira) */
        contrasteSuperficiesPS2: 1,
        /**
         * estilo PS2: quanto a cor do terreno (bioma) tinge a terra de outono quando existe a foto terra.jpg.
         * 0 = a foto original, sem tintura; 1 = a foto vira só um detalhe claro/escuro por cima da cor do bioma. Sem a foto, não faz nada.
         */
        influenciaCorTerrenoTerraPS2: 0.15,
    },
    terreno: {
        parametros: {
            espacamento: 3006.0,     // distância entre vértices = espacamento * 0.005 m (~15 m): triângulos grandes
            ondulacao: 2400.0,       // altura máxima do relevo = ondulacao * 0.05 m (120 m)
            comprimentoOnda: 196.29446, // m: tamanho dos morros
            oitavas: 4,              // camadas de detalhe do relevo
            persistencia: 0.5,       // quanto cada camada de detalhe seguinte pesa (0 = suave, 1 = muito rugoso)
            celulasPorChunk: 32,     // resolução de um chunk (4 a 250); mudar recria todos os chunks
            raioChunks: 4,           // chunks carregados em volta do carro; precisa cobrir a neblina (~1500 m / tamanho do chunk). Menos = mais leve
        },
        // Cor do terreno por altitude, inclinação e bioma (e onde cresce vegetação). Mudar reconstrói o terreno.
        paleta: {
            ativa: false,            // false = terreno de uma cor só. O low poly fica sem paleta; o retro a liga (AJUSTES_RETRO)
            escalaBioma: 2600.0,     // m: tamanho aproximado de cada região de bioma (verde, oliva, dourado, outono, savana, deserto)
            altitudeRocha: 0.62,     // altitude (0..1 da altura máxima) em que a grama dá lugar à rocha e acaba a vegetação
            altitudeNeve: 0.90,      // altitude em que começa a neve
            inclinacaoRocha: 0.45,   // inclinação (0 = plano, 1 = 45°) a partir da qual a encosta vira rocha
            variacaoCor: 0.08,       // variação de brilho por manchas e por vértice (0 = cor chapada)
        },
        superficie: {
            offsetprofundidadegrama: 0.0,
            particulas: true,        // false = desliga todas as partículas do carro (fumaça, grama, areia, neve, folhas, poeira)
        },
        /** folhas com foto que o carro levanta no outono (só no estilo retro; o low poly usa as folhas de triângulo) */
        folhas: {
            quantidade: 30,          // folhas por segundo por roda, na velocidade máxima e em terreno todo de outono
            velocidadeMinima: 15,    // km/h: abaixo disso nenhuma folha sai
            tamanho: 0.3,            // m: largura média de uma folha
            corFoto: 0.25,           // 0 = cor do chão (a foto da folha só dá o claro e escuro), 1 = cor da foto
        },
        /** filetes de grama que o carro arranca da grama (só no estilo retro) */
        gramaLevantada: {
            quantidade: 25,          // filetes por segundo por roda, na velocidade máxima e em grama
            velocidadeMinima: 30,    // km/h
            tamanho: 0.2,            // m: largura da imagem de um filete (o filete tem 1,5 vez isso de comprimento)
            corFoto: 0.2,            // 0 = cor da grama do chão, 1 = cor da foto
        },
        /** nuvens de neve e areia que o carro levanta fora do asfalto (só no estilo retro; o low poly fica como era) */
        neveAreia: {
            quantidade: 75,          // nuvens por segundo por roda, na velocidade máxima e em terreno todo de neve/areia (low poly: 30)
            velocidadeMinima: 15,    // km/h: abaixo disso nada sai (low poly: ~22)
            drift: 2.5,              // multiplica o que sai das rodas de trás derrapando (low poly: 1)
        },
        /** marcas de pneu no estilo retro */
        marcasRetro: {
            naPedra: true,           // no retro as marcas só ficam no asfalto; true = também na rocha (mais fracas)
        },
    },
    arvore: {
        arvores: {
            quantidade: 8000,
            alturaTronco: 4.0,       // m (a árvore inteira tem ~1,85x isso, com as copas)
            alturaTroncoRand: 0.35,
            raioTronco: 0.4,         // m, na base (a copa mais larga tem 4,5x isso)
            raioTroncoRand: 0.3,
            anguloRandMax: 360.0,
            inclinacaoRandMax: 0.1,
            afundamentoBase: 0.25,   // m
            segmentosTronco: 4,
            distanciaEstrada: 2.0,   // m
            // regiões: um ruído de escala grande divide o mapa em campos abertos e matas (a densidade acima vale nas matas)
            tamanhoRegioes: 1500.0,  // m: tamanho típico de cada campo aberto ou mata
            campoAberto: 0.35,       // 0..1: fração do mapa em campo aberto
            bordaRegioes: 0.5,       // 0..1: 0 = borda da mata marcada, 1 = a mata vai rareando aos poucos
            arvoresIsoladas: 30.0,   // grupos de 1 a 3 árvores por km² no campo aberto
        },
        // o carro bate no tronco das árvores (um cilindro vertical). Fica fora de `arvores`: mudar não refaz a vegetação
        hibrida: {
            ligada: true,            // retro: perto da câmera (LOD 0) a árvore é tronco sólido + cartões de folhagem
            folhas: 60,              // tufos de folhagem por árvore
            tamanhoFolha: 1.0,       // escala dos cartões
        },
        colisao: {
            ligada: true,
            escalaRaio: 1.0,         // multiplica o raio do tronco (low poly: o raio desenhado; retro: o tronco da foto)
            quique: 0.25,            // 0 = o carro para no tronco, 1 = volta com a mesma velocidade
        },
        // distâncias (da câmera, em metros) em que cada árvore troca de nível de detalhe. Ficam fora de
        // `arvores` de propósito: mudar aqui não reconstrói a vegetação, vale no quadro seguinte.
        lod: {
            lod1: 300.0,            // até aqui: árvore completa (low poly) / dois cartões em cruz (retro)
            lod2: 418.3,            // até aqui: 3 segmentos (low poly) / cartão de frente (retro)
            lod3: 612.4,            // até aqui: cone único (low poly); depois: billboard
            maxima: 2738.6,         // além disso a árvore não é desenhada
        },
    },
    grama: {
        grama: {
            quantidade: 16000,
            altura: 0.5,             // m
            raio: 0.1,               // m
            segmentos: 4,
            distanciaEstrada: 3.0,   // m
        },
        /** moitas: só no estilo retro, com a foto public/texturas/moita.png (no low poly não aparecem) */
        moitas: {
            quantidade: 1200,        // moitas por km² (em grupos de 1 a 4), onde a paleta aceita vegetação
            altura: 1.8,             // m: altura da moita (a largura segue a proporção da foto)
            distanciaEstrada: 4.0,   // m: distância mínima da borda do asfalto
            alcance: 300,            // m: até onde as moitas são desenhadas
            corFoto: 0.3,            // 0 = moita no tom exato da grama (a foto só dá o claro e escuro); 1 = leva a cor da foto
            brilho: 0.85,            // 1 = o mesmo brilho do chão; menos = um pouco mais escura que a grama, para destacar
            cartoes: 2,              // cartões cruzados por moita: 2 = cruz, 3 = estrela (um pouco mais cheia vista de lado, 50% mais pixels)
            porGrupo: 4,             // grupos de 1 até este número de moitas
        },
        /** grama em camadas (estilo retro): o chão perto da câmera desenhado várias vezes, formando um gramado com volume */
        camadas: {
            camadas: 32,             // quantas cópias do chão (0 = desligada); mais = fios mais lisos, mais pixels para desenhar
            altura: 1.0,             // m: altura máxima dos fios
            espessuraFio: 0.09,      // m: largura de cada fio (no retro, 360 linhas, fios muito finos viram chuvisco)
            densidade: 0.75,         // fração dos fios que crescem inteiros (o resto fica curto)
            alcance: 250,            // m: até onde a grama tem volume; depois abaixa até virar só o chão
            brilho: 1.6,             // 1 = a cor do chão; a base dos fios fica mais escura e a ponta um pouco mais clara
            vento: 0,                // m: quanto a ponta dos fios balança
            camadasLonge: 4,         // mínimo de camadas longe (perto da câmera, todas)
            distanciaCheia: 10,      // m: até aqui todas as camadas; depois caem com a distância (metade no dobro) até `camadasLonge`
            alturaMata: 0.5,         // fração da altura dentro da mata (as mesmas regiões das árvores); lá também fica mais rala
            larguraAparada: 6,       // m além da borda do asfalto com a grama aparada (0 = sem acostamento)
            alturaAparada: 0.15,     // fração da altura na beira da pista
            inclinacaoMax: 40,       // graus: acima disso a grama encurta (curta a partir de 15° a mais)
            falhas: 0.12,            // fração do chão com manchas de terra sem grama
            bordaFalhas: 0.5,        // 0..1: 0 = borda das manchas de terra marcada, 1 = a grama vai rareando bem aos poucos
            tamanhoFalhas: 6,        // m: tamanho típico de uma mancha de terra
            rastro: 8,               // s: quanto a grama amassada pelo carro leva para levantar (0 = sem rastro)
        },
        /** grama alta: como as moitas, com a foto public/texturas/grama_alta.png (só no estilo retro) */
        gramaAlta: {
            quantidade: 750,         // tufos por km² onde a paleta aceita vegetação (0 = desligada)
            altura: 0.7,             // m
            distanciaEstrada: 2.0,   // m
            alcance: 150,            // m: a grama alta é baixa e longe não se vê; ela some aos poucos no fim do alcance
            corFoto: 0.2,
            brilho: 0.8,
            cartoes: 2,
            porGrupo: 6,
        },
    },
    estrada: {
        estrada: {
            larguraFaixa: 3.4,       // m: largura de cada faixa
            faixas: 2,               // quantidade de faixas (1 ou mais); a largura do asfalto sai daqui (ver larguraPista)
            anguloCurva: 40.0,       // graus: quanto a pista pode se desviar da direção geral (0 = reta; acima de 85 é limitado)
            comprimentoCurva: 180.0, // m: comprimento típico de cada curva (de uma inversão de sentido à outra)
            seguirVales: 2.0,        // pela pista nos vales: 0 = rumo só das curvas (como antes); maior = desvia mais das serras
            larguraTransicao: 40.0,  // m: faixa em volta do platô da pista onde o terreno volta ao relevo natural (maior = pista corta menos os morros)
            // marcações: duas linhas brancas contínuas nas laterais e uma tracejada no centro (só visual)
            marcacoes: true,
            linhaLargura: 0.15,      // m: largura de cada linha
            linhaMargem: 0.4,        // m: distância entre a borda do asfalto e a linha lateral
            tracoComprimento: 5.0,   // m: comprimento de cada traço da linha central
            tracoVao: 7.5,           // m: espaço entre os traços (0 = linha central contínua)
        },
        // beira da pista (só no estilo retro): a borda do asfalto ondula e, por fora, uma faixa de terra se mistura com a grama
        beira: {
            ligada: true,
            recorte: 0.25,           // m: quanto a borda do asfalto ondula para dentro e para fora
            larguraTerra: 1.2,       // m: largura média da faixa de terra por fora do asfalto
            poeira: 0.6,             // m: faixa empoeirada no asfalto, junto da borda
        }
    },
    luz: {
        // Todas as cores são HSV: H em graus (0-360), S e V de 0 a 1.
        // Cada papel tem a sua própria cor, para o céu poder ser azul sem tingir o resto do mapa.
        parametros: {
            // sol (difuso + especular)
            corH: 0.0,
            corS: 0.0,
            corV: 1.0,
            // céu: fundo da tela (clearColor) e também a cor da neblina; não ilumina nada
            ceuH: 210.0,
            ceuS: 0.1111,
            ceuV: 0.90,
            neblina: 1.0,           // intensidade da neblina (0 desliga); a cor é a do céu
            // luz ambiente (uniforme, não depende da direção da face)
            ambienteH: 210.0,
            ambienteS: 0.1111,
            ambienteV: 0.90,
            intensidadeAmbiente: 0.5,
            intensidadeDifusa: 0.45,
            intensidadeEspecular: 0.05,
            shininess: 20.0,
        }
    },

    // Céu, hora do dia e nuvens. A luz de cima (luz.parametros) é o visual de DIA: ao baixar o sol as cores
    // escorregam para o pôr do sol e para a noite sem mexer nela.
    ceu: {
        parametros: {
            hora: 13.0,              // 0 a 24 (6 = nascer do sol, 12 = meio-dia, 18 = pôr do sol)
            cicloAtivo: false,       // o tempo passa sozinho
            duracaoDia: 480.0,       // segundos reais que um dia inteiro leva
            azimute: 283.0,          // graus: direção horizontal do nascente (0 = +x, 90 = +z); o pôr do sol fica no lado oposto
            inclinacaoSol: 25.0,     // graus: quanto a trajetória do sol se inclina (o sol a pino fica a 90 - isto de altura)
            // cor do céu no alto, fixa (não aparece mais no painel); o horizonte usa a cor do céu de luz.parametros
            zeniteH: 215.0,
            zeniteS: 0.55,
            zeniteV: 0.85,
            solTamanho: 0.035,       // raio do disco do sol (radianos)
            solBrilho: 1.0,          // intensidade do halo em volta do sol
            estrelas: true,
            nuvens: true,
            nuvensQuantidade: 60.0,  // sem limite: o buffer de instâncias cresce conforme precisa
            nuvensAltura: 210.0,     // m: altitude das nuvens (as montanhas chegam a ~120 m)
            nuvensRaio: 1400.0,      // m: até onde as nuvens aparecem em volta da câmera
            nuvensEscala: 1.0,
            nuvensBrilho: 1.0,       // multiplica a luz das nuvens low poly (1 = padrão)
            nuvensVelocidade: 1.2,   // m/s
            nuvensDirecao: 30.0,     // graus (0 = +x, 90 = +z)
        }
    },
    camera: {
        parametros: {
            distanciaRaioBase: 8.0,  // m
            fov: 60,                 // graus: campo de visão vertical da câmera
            pitchPadrao: 15.0,
            suavizacaoPos: 0.5,
            suavizacaoTarget: 1.0,
            taxaRetornoOrbita: 0.03,
            autoCentrarVerticalmente: true, // true = o pitch ajustado com o mouse é relativo à inclinação do terreno (a câmera acompanha morros na mesma velocidade de taxaRetornoOrbita)
            sensibilidadeMouse: 0.35,
            offsetX: 0.0,
            offsetY: 0.0,
            offsetZ: 0.0,
            offsetYaw: 0.0,          // graus: gira a câmera em órbita em volta do carro (positivo = para a direita do carro)
            offsetRoll: 0.0,         // graus: inclina o horizonte (positivo = câmera inclina para a direita)
            seguirChassi: false,     // true = a câmera acompanha a carroceria (afunda, inclina e rola com a suspensão)
            voltarParaTraseira: true, // true = a câmera gira sozinha até ficar atrás do carro; false = só o mouse gira
        }
    },
    pilotoAutomatico: {
        parametros: {
            lookaheadBase: 8.0,      // m
            antecipacaoTempo: 0.8,   // s: o ponto mirado fica a mais esta quantidade de segundos à frente na velocidade atual
            lookaheadForaPista: 15.0, // m
            kLead: 2.0,
            kYaw: 0.05,
            fatorVelCurva: 0.9,
            fatorFreio: 0.8,
            velMinCurvaKmh: 32.4,    // km/h: o piloto nunca planeja passar das curvas abaixo disso
            fatorLinha: 0.5,
            margemLinha: 1.2,        // m
            raioRefLinha: 60.0,      // m
            evitarVoo: true,         // nas curvas, chega às cristas devagar o bastante para não decolar
            margemDecolagem: 0.8,    // fração da velocidade em que o carro decolaria numa crista (menos = mais cuidado)
            raioRetaVoo: 400,        // m: pista com raio maior que isso conta como reta (lá o carro pode voar)
            puloToleradoCurva: 0.3,  // s: pulinho que o piloto aceita numa curva (0 = nem sair do chão)
            velMinVooKmh: 50,        // km/h: nem a crista mais forte faz o piloto chegar mais devagar que isso (senão ele não sobe a rampa)
        },
        /** modo drift do piloto: faz as curvas de lado, regulando a aderência com o freio de mão */
        drift: {
            ligado: false,
            angulo: 40,              // graus: ângulo de derrapagem buscado no meio das curvas
            fatorVel: 0.9,           // fração da velocidade máxima que a curva aguenta de lado
            aderencia: 0.4,          // aderência média planejada no meio do drift, entre a do freio de mão (0) e a lateral (1): menor = curvas mais lentas e mais de lado
            antecipacao: 0.6,        // s: quanto antes da curva o carro começa a virar de lado
            linhaOtima: true,        // segue o traçado de curvatura mínima (abre, toca o lado de dentro, abre) em vez do eixo
            usoPista: 0.75,           // fração da largura útil da pista que a linha ótima pode usar
        },
    }
};
/**
 * O que o estilo retro muda em relação ao low poly (os valores acima) quando começa: árvores maiores e mais grossas
 * (cartões de frente, como no GT4) e a paleta de cores do terreno ligada. O painel usa isso como o valor original
 * de cada campo no retro, então esses valores não aparecem como alterados.
 */
export const AJUSTES_RETRO = {
    arvore: { arvores: { alturaTronco: 30, raioTronco: 1 } },   // m
    terreno: { paleta: { ativa: true } },
};
