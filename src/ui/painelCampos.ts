// painelCampos.ts — descrição das abas, seções e campos do painel de config.
//
// Cada campo tem:
//   nome         chave real dentro do GAME_CONFIG (não mudar sem mudar o config);
//   apresentacao texto mostrado no painel (se faltar, aparece o próprio `nome`);
//   tipo         'float' ou 'uint';
//   min / max    limites opcionais (com os dois, 300 px de arrasto percorrem a faixa inteira);
//   ciclico      matiz: ao passar de max volta para min.
//
// Cada seção pode ter `aplicarAoSoltar: true`: enquanto o campo é arrastado o valor mostrado muda, mas o
// GAME_CONFIG (e portanto o jogo) só é atualizado ao soltar. Usado nas seções que reconstroem o terreno.
import { GAME_CONFIG } from '@/core/config';

export interface CampoDef {
  nome: string;
  apresentacao?: string;
  tipo: 'float' | 'uint';
  min?: number;
  max?: number;
  /** matiz: ao passar de max volta para min */
  ciclico?: boolean;
  /** unidade mostrada à direita do valor (ex.: 'km/h', 'm') */
  unidade?: string;
  /** a config guarda uma fração (0,55) e o painel mostra porcentagem (55 %); só a exibição muda */
  percentual?: boolean;
  /** o campo só aparece num dos estilos (no outro ele não teria efeito) */
  estilo?: Estilo;
  /** texto mostrado no estilo retro, quando diferente de `apresentacao` */
  apresentacaoRetro?: string;
}

/** 'retro' ou 'lowpoly': cada estilo é como um jogo separado, com seus próprios valores e só os campos que o afetam */
export type Estilo = 'retro' | 'lowpoly';

export interface InterruptorDef { nome: string; rotulo: string; estilo?: Estilo }

/** ações que um botão do painel pode disparar (implementadas em ConfigPanel, via AcoesPainel) */
export type AcaoPainel = 'novaSeed';

export interface BotaoDef {
  /** texto do botão */
  rotulo: string;
  /** o que acontece ao clicar */
  acao: AcaoPainel;
  /** linha de informação, em cinza, acima do botão (mostra o valor atual relacionado à ação) */
  info?: 'seed';
}

export interface AmostraHSV { h: string; s: string; v: string }

export interface SecaoDef {
  titulo: string;
  caminho: string[];
  campos: CampoDef[];
  interruptores?: InterruptorDef[];
  botoes?: BotaoDef[];
  amostra?: AmostraHSV;
  /** mostra, logo abaixo do título, a linha com os dois botões "low poly" e "retro" (escolhe opcoes.estiloPS2) */
  seletorEstilo?: boolean;
  /** o jogo só recebe o novo valor quando o arrasto termina (para ajustes caros, como reconstruir o terreno) */
  aplicarAoSoltar?: boolean;
  /** a seção só aparece no estilo retro (no low poly ela não teria efeito) */
  somenteRetro?: boolean;
  /** a seção só aparece no estilo low poly */
  somenteLowPoly?: boolean;
}

export interface AbaDef { titulo: string; secoes: SecaoDef[] }

const cacheVisiveis = new WeakMap<AbaDef, { retro: SecaoDef[]; lowpoly: SecaoDef[] }>();

function filtrarAba(aba: AbaDef, retro: boolean): SecaoDef[] {
  const vale = (e?: Estilo) => !e || (e === 'retro') === retro;
  const out: SecaoDef[] = [];
  for (const s of aba.secoes) {
    if (s.somenteRetro && !retro) continue;
    if (s.somenteLowPoly && retro) continue;
    const campos = s.campos.filter((c) => vale(c.estilo))
      .map((c) => (retro && c.apresentacaoRetro ? { ...c, apresentacao: c.apresentacaoRetro } : c));
    const interruptores = s.interruptores?.filter((i) => vale(i.estilo));
    // seção que ficou sem nada para mostrar some
    if (!campos.length && !interruptores?.length && !s.botoes?.length && !s.seletorEstilo) continue;
    out.push({ ...s, campos, interruptores });
  }
  return out;
}

/** seções da aba que aparecem no estilo atual, só com os campos que afetam esse estilo */
export function secoesVisiveis(aba: AbaDef): SecaoDef[] {
  let c = cacheVisiveis.get(aba);
  if (!c) { c = { retro: filtrarAba(aba, true), lowpoly: filtrarAba(aba, false) }; cacheVisiveis.set(aba, c); }
  return GAME_CONFIG.opcoes.estiloPS2 ? c.retro : c.lowpoly;
}

export const ABAS: AbaDef[] = [
  {
    titulo: 'carro config 1', secoes: [
      {
        titulo: 'dimensoes', caminho: ['carro', 'dimensoes'], campos: [
          { nome: 'largura', apresentacao: 'largura', unidade: 'm', tipo: 'float' },
          { nome: 'comprimento', apresentacao: 'comprimento', unidade: 'm', tipo: 'float' },
          { nome: 'alturachao', apresentacao: 'altura do chao', unidade: 'm', tipo: 'float' },
          { nome: 'alturaporta', apresentacao: 'altura da porta', unidade: 'm', tipo: 'float' },
          { nome: 'alturaparabrisa', apresentacao: 'altura do parabrisa', unidade: 'm', tipo: 'float' },
          { nome: 'comprimentorodas', apresentacao: 'distancia entre eixos', unidade: 'm', tipo: 'float' },
          { nome: 'largurarodas', apresentacao: 'distancia entre rodas', unidade: 'm', tipo: 'float' },
          { nome: 'offsetchassi', apresentacao: 'offset chassi', unidade: 'm', tipo: 'float' },
          { nome: 'taxaBaseCockpitTras', apresentacao: 'cockpit base traseira', percentual: true, tipo: 'float' },
          { nome: 'taxaTopoCockpitTras', apresentacao: 'cockpit topo traseira', percentual: true, tipo: 'float' },
          { nome: 'taxaTopoCockpitFrente', apresentacao: 'cockpit topo frente', percentual: true, tipo: 'float' },
          { nome: 'taxaBaseCockpitFrente', apresentacao: 'cockpit base frente', percentual: true, tipo: 'float' },
        ]
      },
      {
        titulo: 'rodas', caminho: ['carro', 'rodas'], campos: [
          { nome: 'raio', apresentacao: 'raio', unidade: 'm', tipo: 'float' },
          { nome: 'largura', apresentacao: 'largura', unidade: 'm', tipo: 'float' },
          { nome: 'segmentos', apresentacao: 'segmentos', tipo: 'uint' },
        ]
      },
      { titulo: 'opcoes', caminho: ['opcoes'], campos: [], interruptores: [{ nome: 'rodasVisiveis', rotulo: 'mostrar rodas' }] },
    ]
  },
  {
    titulo: 'carro config 2', secoes: [
      {
        titulo: 'motor e freio', caminho: ['carro', 'fisica'], campos: [
          { nome: 'aceleracao', apresentacao: 'aceleracao', unidade: 'm/s²', tipo: 'float' },
          { nome: 'frenagem', apresentacao: 'frenagem', unidade: 'm/s²', tipo: 'float' },
          { nome: 'velMaxKmh', apresentacao: 'velocidade maxima', unidade: 'km/h', tipo: 'float' },
          { nome: 'velMaxReKmh', apresentacao: 'velocidade maxima de re', unidade: 'km/h', tipo: 'float' },
          { nome: 'perdaPontoMorto', apresentacao: 'perda em ponto morto', unidade: '1/s', tipo: 'float' },
        ]
      },
      {
        titulo: 'direcao', caminho: ['carro', 'fisica'], campos: [
          { nome: 'giroGrausS', apresentacao: 'giro', unidade: 'graus/s', tipo: 'float' },
          { nome: 'tempoVolante', apresentacao: 'resposta do volante', unidade: 's', tipo: 'float' },
          { nome: 'aderenciaLateral', apresentacao: 'aderencia lateral', unidade: '1/s', tipo: 'float' },
          { nome: 'aderenciaFreioMao', apresentacao: 'aderencia com freio de mao', unidade: '1/s', tipo: 'float', min: 0 },
        ]
      },
      {
        titulo: 'pulo', caminho: ['carro', 'fisica'], campos: [
          { nome: 'alturaPulo', apresentacao: 'altura do pulo', unidade: 'm', tipo: 'float' },
          { nome: 'fatorPuloMinimo', apresentacao: 'pulo minimo', percentual: true, tipo: 'float' },
          { nome: 'tempoCargaPulo', apresentacao: 'tempo de carga do pulo', unidade: 's', tipo: 'float' },
          { nome: 'gravidade', apresentacao: 'gravidade', unidade: 'm/s²', tipo: 'float' },
        ]
      },
      {
        titulo: 'suspensao', caminho: ['carro', 'suspensao'], campos: [
          { nome: 'frequencia', apresentacao: 'frequencia', unidade: 'Hz', tipo: 'float' },
          { nome: 'amortecimento', apresentacao: 'amortecimento', percentual: true, tipo: 'float', min: 0.05, max: 1 },
          { nome: 'alturaCentroMassa', apresentacao: 'altura do centro de massa', unidade: 'm', tipo: 'float' },
          { nome: 'barraEstabilizadora', apresentacao: 'barra estabilizadora', unidade: 'x', tipo: 'float' },
          { nome: 'curso', apresentacao: 'curso da suspensao', unidade: 'm', tipo: 'float' },
        ]
      },
      {
        titulo: 'amassados', caminho: ['amassados'], campos: [
          { nome: 'forca', apresentacao: 'forca do amassado', percentual: true, tipo: 'float', min: 0 },
          { nome: 'profundidadeMax', apresentacao: 'profundidade maxima', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'velocidadeMinima', apresentacao: 'batida minima', unidade: 'km/h', tipo: 'float', min: 0 },
        ],
        interruptores: [{ nome: 'ligado', rotulo: 'amassados ligados (R conserta)' }],
      },
    ]
  },
  {
    titulo: 'camera config', secoes: [
      {
        titulo: 'parametros', caminho: ['camera', 'parametros'], campos: [
          { nome: 'distanciaRaioBase', apresentacao: 'distancia', unidade: 'm', tipo: 'float' },
          { nome: 'fov', apresentacao: 'campo de visao (fov)', unidade: 'graus', tipo: 'float' },
          { nome: 'pitchPadrao', apresentacao: 'inclinacao padrao (pitch)', unidade: 'graus', tipo: 'float' },
          { nome: 'suavizacaoPos', apresentacao: 'suavizacao da posicao', tipo: 'float' },
          { nome: 'suavizacaoTarget', apresentacao: 'suavizacao do alvo', tipo: 'float' },
          { nome: 'taxaRetornoOrbita', apresentacao: 'retorno da orbita', tipo: 'float' },
          { nome: 'sensibilidadeMouse', apresentacao: 'sensibilidade do mouse', tipo: 'float' },
          { nome: 'offsetX', apresentacao: 'offset x', unidade: 'm', tipo: 'float' },
          { nome: 'offsetY', apresentacao: 'offset y', unidade: 'm', tipo: 'float' },
          { nome: 'offsetZ', apresentacao: 'offset z', unidade: 'm', tipo: 'float' },
          { nome: 'offsetYaw', apresentacao: 'offset yaw', unidade: 'graus', tipo: 'float' },
          { nome: 'offsetRoll', apresentacao: 'offset roll', unidade: 'graus', tipo: 'float' },
        ],
        interruptores: [
          { nome: 'autoCentrarVerticalmente', rotulo: 'auto-centrar verticalmente' },
          { nome: 'seguirChassi', rotulo: 'seguir o chassi (suspensao)' },
        ],
      },
    ]
  },
  {
    titulo: 'terreno config', secoes: [
      {
        titulo: 'seed', caminho: ['terreno', 'parametros'], campos: [],
        botoes: [{ rotulo: 'nova seed', acao: 'novaSeed', info: 'seed' }],
      },
      {
        titulo: 'parametros', caminho: ['terreno', 'parametros'], aplicarAoSoltar: true, campos: [
          { nome: 'espacamento', apresentacao: 'espacamento', tipo: 'float' },
          { nome: 'ondulacao', apresentacao: 'ondulacao (altura)', tipo: 'float' },
          { nome: 'comprimentoOnda', apresentacao: 'comprimento da onda', unidade: 'm', tipo: 'float' },
          { nome: 'oitavas', apresentacao: 'oitavas', tipo: 'uint', min: 1, max: 8 },
          { nome: 'persistencia', apresentacao: 'persistencia', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'celulasPorChunk', apresentacao: 'celulas por chunk', tipo: 'uint', min: 4, max: 250 },
          { nome: 'raioChunks', apresentacao: 'raio de chunks', tipo: 'uint', min: 1, max: 12 },
        ]
      },
      {
        titulo: 'paleta (cor por bioma, altitude e inclinacao)', caminho: ['terreno', 'paleta'], aplicarAoSoltar: true, somenteRetro: true, campos: [
          { nome: 'escalaBioma', apresentacao: 'tamanho dos biomas (regioes desligadas)', unidade: 'm', tipo: 'float' },
          { nome: 'altitudeRocha', apresentacao: 'altitude da rocha', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'altitudeNeve', apresentacao: 'altitude da neve', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'inclinacaoRocha', apresentacao: 'inclinacao da rocha', percentual: true, tipo: 'float', min: 0, max: 1.5 },
          { nome: 'variacaoCor', apresentacao: 'variacao de cor', percentual: true, tipo: 'float', min: 0, max: 0.3 },
        ],
      },
      {
        titulo: 'regioes de bioma', caminho: ['biomas'], aplicarAoSoltar: true, somenteRetro: true, campos: [
          { nome: 'tamanho', apresentacao: 'tamanho das regioes', unidade: 'm', tipo: 'float', min: 200 },
          { nome: 'transicao', apresentacao: 'largura da transicao', unidade: 'm', tipo: 'float', min: 1 },
        ],
        interruptores: [{ nome: 'ligado', rotulo: 'regioes de bioma (cada regiao com chao, arvores e grama proprios)' }],
      },
      {
        titulo: 'bioma: campo aberto', caminho: ['biomas', 'lista', '0'], aplicarAoSoltar: true, somenteRetro: true, campos: [
          { nome: 'chance', apresentacao: 'chance de aparecer', tipo: 'float', min: 0 },
          { nome: 'arvores', apresentacao: 'arvores', percentual: true, tipo: 'float', min: 0, max: 3 },
          { nome: 'pinheiros', apresentacao: 'pinheiros (o resto: copa larga)', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'grama', apresentacao: 'grama', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'moitas', apresentacao: 'moitas', percentual: true, tipo: 'float', min: 0, max: 4 },
        ],
      },
      {
        titulo: 'bioma: pinheiral', caminho: ['biomas', 'lista', '1'], aplicarAoSoltar: true, somenteRetro: true, campos: [
          { nome: 'chance', apresentacao: 'chance de aparecer', tipo: 'float', min: 0 },
          { nome: 'arvores', apresentacao: 'arvores', percentual: true, tipo: 'float', min: 0, max: 3 },
          { nome: 'pinheiros', apresentacao: 'pinheiros (o resto: copa larga)', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'grama', apresentacao: 'grama', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'moitas', apresentacao: 'moitas', percentual: true, tipo: 'float', min: 0, max: 4 },
        ],
      },
      {
        titulo: 'bioma: bosque de outono', caminho: ['biomas', 'lista', '2'], aplicarAoSoltar: true, somenteRetro: true, campos: [
          { nome: 'chance', apresentacao: 'chance de aparecer', tipo: 'float', min: 0 },
          { nome: 'arvores', apresentacao: 'arvores', percentual: true, tipo: 'float', min: 0, max: 3 },
          { nome: 'pinheiros', apresentacao: 'pinheiros (o resto: copa larga)', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'grama', apresentacao: 'grama', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'moitas', apresentacao: 'moitas', percentual: true, tipo: 'float', min: 0, max: 4 },
        ],
      },
      {
        titulo: 'bioma: deserto', caminho: ['biomas', 'lista', '3'], aplicarAoSoltar: true, somenteRetro: true, campos: [
          { nome: 'chance', apresentacao: 'chance de aparecer', tipo: 'float', min: 0 },
          { nome: 'arvores', apresentacao: 'arvores', percentual: true, tipo: 'float', min: 0, max: 3 },
          { nome: 'pinheiros', apresentacao: 'pinheiros (o resto: copa larga)', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'grama', apresentacao: 'grama', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'moitas', apresentacao: 'moitas', percentual: true, tipo: 'float', min: 0, max: 4 },
        ],
      },
      {
        titulo: 'bioma: cerrado', caminho: ['biomas', 'lista', '4'], aplicarAoSoltar: true, somenteRetro: true, campos: [
          { nome: 'chance', apresentacao: 'chance de aparecer', tipo: 'float', min: 0 },
          { nome: 'arvores', apresentacao: 'arvores', percentual: true, tipo: 'float', min: 0, max: 3 },
          { nome: 'pinheiros', apresentacao: 'pinheiros (o resto: copa larga)', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'grama', apresentacao: 'grama', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'moitas', apresentacao: 'moitas', percentual: true, tipo: 'float', min: 0, max: 4 },
        ],
      },
      {
        titulo: 'bioma: mata mista', caminho: ['biomas', 'lista', '5'], aplicarAoSoltar: true, somenteRetro: true, campos: [
          { nome: 'chance', apresentacao: 'chance de aparecer', tipo: 'float', min: 0 },
          { nome: 'arvores', apresentacao: 'arvores', percentual: true, tipo: 'float', min: 0, max: 3 },
          { nome: 'pinheiros', apresentacao: 'pinheiros (o resto: copa larga)', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'grama', apresentacao: 'grama', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'moitas', apresentacao: 'moitas', percentual: true, tipo: 'float', min: 0, max: 4 },
        ],
      },
      {
        titulo: 'bioma: pinheiral nevado', caminho: ['biomas', 'lista', '6'], aplicarAoSoltar: true, somenteRetro: true, campos: [
          { nome: 'chance', apresentacao: 'chance de aparecer', tipo: 'float', min: 0 },
          { nome: 'arvores', apresentacao: 'arvores', percentual: true, tipo: 'float', min: 0, max: 3 },
          { nome: 'pinheiros', apresentacao: 'pinheiros (o resto: copa larga)', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'grama', apresentacao: 'grama', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'moitas', apresentacao: 'moitas', percentual: true, tipo: 'float', min: 0, max: 4 },
          { nome: 'neveCopa', apresentacao: 'neve nas copas', percentual: true, tipo: 'float', min: 0, max: 1 },
        ],
      },
      {
        titulo: 'folhas do outono', caminho: ['terreno', 'folhas'], somenteRetro: true, campos: [
          { nome: 'quantidade', apresentacao: 'quantidade (por roda)', unidade: 'por s', tipo: 'float', min: 0 },
          { nome: 'velocidadeMinima', apresentacao: 'velocidade minima', unidade: 'km/h', tipo: 'float', min: 0 },
          { nome: 'tamanho', apresentacao: 'tamanho', unidade: 'm', tipo: 'float', min: 0.02 },
          { nome: 'corFoto', apresentacao: 'cor da foto (0% = cor do chao)', percentual: true, tipo: 'float', min: 0, max: 1 },
        ]
      },
      {
        titulo: 'neve e areia levantadas', caminho: ['terreno', 'neveAreia'], somenteRetro: true, campos: [
          { nome: 'quantidade', apresentacao: 'quantidade (por roda)', unidade: 'por s', tipo: 'float', min: 0 },
          { nome: 'velocidadeMinima', apresentacao: 'velocidade minima', unidade: 'km/h', tipo: 'float', min: 0 },
          { nome: 'drift', apresentacao: 'a mais no drift', percentual: true, tipo: 'float', min: 0 },
        ]
      },
      {
        titulo: 'grama levantada', caminho: ['terreno', 'gramaLevantada'], somenteRetro: true, campos: [
          { nome: 'quantidade', apresentacao: 'quantidade (por roda)', unidade: 'por s', tipo: 'float', min: 0 },
          { nome: 'velocidadeMinima', apresentacao: 'velocidade minima', unidade: 'km/h', tipo: 'float', min: 0 },
          { nome: 'tamanho', apresentacao: 'tamanho', unidade: 'm', tipo: 'float', min: 0.02 },
          { nome: 'corFoto', apresentacao: 'cor da foto (0% = cor da grama)', percentual: true, tipo: 'float', min: 0, max: 1 },
        ]
      },
      {
        titulo: 'marcas de pneu', caminho: ['terreno', 'marcasRetro'], somenteRetro: true, campos: [],
        interruptores: [{ nome: 'naPedra', rotulo: 'marcas tambem na pedra' }],
      },
      {
        titulo: 'superficie', caminho: ['terreno', 'superficie'], campos: [
          { nome: 'offsetprofundidadegrama', apresentacao: 'afundamento da grama', tipo: 'float' },
        ],
        interruptores: [{ nome: 'particulas', rotulo: 'particulas ligadas' }],
      },
    ]
  },
  {
    titulo: 'arvore config', secoes: [
      {
        titulo: 'arvore hibrida (perto)', caminho: ['arvore', 'hibrida'], somenteRetro: true, campos: [
          { nome: 'folhas', apresentacao: 'tufos de folhagem por arvore', tipo: 'uint', min: 1 },
          { nome: 'tamanhoFolha', apresentacao: 'tamanho dos tufos', percentual: true, tipo: 'float', min: 0 },
        ],
        interruptores: [{ nome: 'ligada', rotulo: 'tronco solido e tufos de folhagem' }],
      },
      {
        titulo: 'colisao com o tronco', caminho: ['arvore', 'colisao'], campos: [
          { nome: 'escalaRaio', apresentacao: 'tamanho do tronco na colisao', percentual: true, tipo: 'float', min: 0 },
          { nome: 'quique', apresentacao: 'quique na batida', percentual: true, tipo: 'float', min: 0, max: 1 },
        ],
        interruptores: [{ nome: 'ligada', rotulo: 'colisao com as arvores' }],
      },
      {
        titulo: 'arvores', caminho: ['arvore', 'arvores'], campos: [
          { nome: 'quantidade', apresentacao: 'quantidade', tipo: 'uint' },
          { nome: 'alturaTronco', apresentacao: 'altura do tronco', unidade: 'm', tipo: 'float' },
          { nome: 'alturaTroncoRand', apresentacao: 'variacao da altura', percentual: true, tipo: 'float' },
          { nome: 'raioTronco', apresentacao: 'raio do tronco', unidade: 'm', tipo: 'float' },
          { nome: 'raioTroncoRand', apresentacao: 'variacao do raio', percentual: true, tipo: 'float' },
          { nome: 'anguloRandMax', apresentacao: 'rotacao aleatoria maxima', unidade: 'graus', tipo: 'float' },
          { nome: 'inclinacaoRandMax', apresentacao: 'inclinacao aleatoria maxima', tipo: 'float' },
          { nome: 'afundamentoBase', apresentacao: 'afundamento da base', unidade: 'm', tipo: 'float' },
          { nome: 'segmentosTronco', apresentacao: 'lados das copas', tipo: 'uint', estilo: 'lowpoly' },
          { nome: 'distanciaEstrada', apresentacao: 'distancia da estrada', unidade: 'm', tipo: 'float' },
        ]
      },
      {
        titulo: 'regioes de mata', caminho: ['arvore', 'arvores'], campos: [
          { nome: 'tamanhoRegioes', apresentacao: 'tamanho das regioes', unidade: 'm', tipo: 'float', min: 50 },
          { nome: 'campoAberto', apresentacao: 'campo aberto', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'bordaRegioes', apresentacao: 'suavidade da borda', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'arvoresIsoladas', apresentacao: 'arvores isoladas no campo', unidade: 'grupos/km²', tipo: 'float', min: 0 },
        ]
      },
      {
        titulo: 'distancias de LOD', caminho: ['arvore', 'lod'], campos: [
          { nome: 'lod1', apresentacao: 'fim do LOD 0 (completa)', apresentacaoRetro: 'fim do LOD 0 (hibrida)', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'lod2', apresentacao: 'fim do LOD 1 (3 segmentos)', apresentacaoRetro: 'fim do LOD 1 (cartao)', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'lod3', apresentacao: 'fim do LOD 2 (cone)', apresentacaoRetro: 'fim do LOD 2 (cartao)', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'maxima', apresentacao: 'distancia maxima', unidade: 'm', tipo: 'float', min: 0 },
        ]
      },
    ]
  },
  {
    titulo: 'grama config', secoes: [
      {
        titulo: 'grama', caminho: ['grama', 'grama'], somenteLowPoly: true, campos: [
          { nome: 'quantidade', apresentacao: 'quantidade', tipo: 'uint' },
          { nome: 'altura', apresentacao: 'altura', unidade: 'm', tipo: 'float' },
          { nome: 'raio', apresentacao: 'raio', unidade: 'm', tipo: 'float' },
          { nome: 'segmentos', apresentacao: 'segmentos', tipo: 'uint' },
          { nome: 'distanciaEstrada', apresentacao: 'distancia da estrada', unidade: 'm', tipo: 'float' },
        ]
      },
      {
        titulo: 'moitas', caminho: ['grama', 'moitas'], somenteRetro: true, campos: [
          { nome: 'quantidade', apresentacao: 'quantidade', unidade: 'por km²', tipo: 'uint' },
          { nome: 'altura', apresentacao: 'altura', unidade: 'm', tipo: 'float', min: 0.1 },
          { nome: 'distanciaEstrada', apresentacao: 'distancia da estrada', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'alcance', apresentacao: 'alcance', unidade: 'm', tipo: 'float', min: 10 },
          { nome: 'corFoto', apresentacao: 'cor da foto (0% = tom da grama)', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'brilho', apresentacao: 'brilho em relacao a grama', percentual: true, tipo: 'float', min: 0, max: 2 },
          { nome: 'cartoes', apresentacao: 'cartoes (2 = cruz)', tipo: 'uint', min: 1, max: 8 },
          { nome: 'porGrupo', apresentacao: 'ate quantas por grupo', tipo: 'uint', min: 1, max: 20 },
        ]
      },
      {
        titulo: 'grama em camadas', caminho: ['grama', 'camadas'], somenteRetro: true, campos: [
          { nome: 'camadas', apresentacao: 'camadas (0 = desligada)', tipo: 'uint', min: 0 },
          { nome: 'altura', apresentacao: 'altura', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'espessuraFio', apresentacao: 'espessura do fio', unidade: 'm', tipo: 'float', min: 0.005 },
          { nome: 'densidade', apresentacao: 'densidade', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'alcance', apresentacao: 'alcance', unidade: 'm', tipo: 'float', min: 2 },
          { nome: 'brilho', apresentacao: 'brilho em relacao ao chao', percentual: true, tipo: 'float', min: 0, max: 2 },
          { nome: 'vento', apresentacao: 'vento', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'camadasLonge', apresentacao: 'camadas no fim do alcance', tipo: 'uint', min: 1 },
          { nome: 'distanciaCheia', apresentacao: 'todas as camadas ate', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'alturaMata', apresentacao: 'altura dentro da mata', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'larguraAparada', apresentacao: 'grama aparada na beira da pista', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'alturaAparada', apresentacao: 'altura da grama aparada', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'inclinacaoMax', apresentacao: 'encurta em encostas acima de', unidade: 'graus', tipo: 'float', min: 0, max: 89 },
          { nome: 'falhas', apresentacao: 'manchas de terra', percentual: true, tipo: 'float', min: 0, max: 0.95 },
          { nome: 'tamanhoFalhas', apresentacao: 'tamanho das manchas de terra', unidade: 'm', tipo: 'float', min: 0.5 },
          { nome: 'bordaFalhas', apresentacao: 'suavidade da borda das manchas', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'rastro', apresentacao: 'grama amassada levanta em (0 = sem rastro)', unidade: 's', tipo: 'float', min: 0 },
        ]
      },
      {
        titulo: 'grama alta', caminho: ['grama', 'gramaAlta'], somenteRetro: true, campos: [
          { nome: 'quantidade', apresentacao: 'quantidade', unidade: 'por km²', tipo: 'uint' },
          { nome: 'altura', apresentacao: 'altura', unidade: 'm', tipo: 'float', min: 0.05 },
          { nome: 'distanciaEstrada', apresentacao: 'distancia da estrada', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'alcance', apresentacao: 'alcance', unidade: 'm', tipo: 'float', min: 10 },
          { nome: 'corFoto', apresentacao: 'cor da foto (0% = tom da grama)', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'brilho', apresentacao: 'brilho em relacao a grama', percentual: true, tipo: 'float', min: 0, max: 2 },
          { nome: 'cartoes', apresentacao: 'cartoes (2 = cruz)', tipo: 'uint', min: 1, max: 8 },
          { nome: 'porGrupo', apresentacao: 'ate quantos por grupo', tipo: 'uint', min: 1, max: 20 },
        ]
      },
    ]
  },
  {
    titulo: 'estrada config', secoes: [
      {
        titulo: 'estrada', caminho: ['estrada', 'estrada'], aplicarAoSoltar: true, campos: [
          { nome: 'largura', apresentacao: 'largura', unidade: 'm', tipo: 'float' },
          { nome: 'anguloCurva', apresentacao: 'angulo da curva', unidade: 'graus', tipo: 'float', min: 0, max: 85 },
          { nome: 'comprimentoCurva', apresentacao: 'comprimento da curva', unidade: 'm', tipo: 'float' },
          { nome: 'seguirVales', apresentacao: 'seguir os vales (0 = desligado)', unidade: 'x', tipo: 'float', min: 0, max: 4 },
          { nome: 'larguraTransicao', apresentacao: 'largura da transicao', unidade: 'm', tipo: 'float' },
          { nome: 'linhaLargura', apresentacao: 'largura da linha', unidade: 'm', tipo: 'float' },
          { nome: 'linhaMargem', apresentacao: 'margem da linha lateral', unidade: 'm', tipo: 'float' },
          { nome: 'tracoComprimento', apresentacao: 'comprimento do traco', unidade: 'm', tipo: 'float' },
          { nome: 'tracoVao', apresentacao: 'vao entre tracos', unidade: 'm', tipo: 'float' },
        ],
        interruptores: [{ nome: 'marcacoes', rotulo: 'marcacoes da pista' }],
      },
      {
        titulo: 'beira da pista', caminho: ['estrada', 'beira'], somenteRetro: true, campos: [
          { nome: 'recorte', apresentacao: 'recorte da borda', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'larguraTerra', apresentacao: 'largura da faixa de terra', unidade: 'm', tipo: 'float', min: 0 },
          { nome: 'poeira', apresentacao: 'poeira no asfalto', unidade: 'm', tipo: 'float', min: 0 },
        ],
        interruptores: [{ nome: 'ligada', rotulo: 'beira irregular ligada' }],
      },
    ]
  },
  {
    titulo: 'ceu config', secoes: [
      {
        titulo: 'hora do dia', caminho: ['ceu', 'parametros'], campos: [
          { nome: 'hora', apresentacao: 'hora', unidade: 'h', tipo: 'float', min: 0, max: 24, ciclico: true },
          { nome: 'duracaoDia', apresentacao: 'duracao do dia', unidade: 's', tipo: 'float' },
          { nome: 'azimute', apresentacao: 'azimute do nascente', unidade: 'graus', tipo: 'float', min: 0, max: 360, ciclico: true },
          { nome: 'inclinacaoSol', apresentacao: 'inclinacao do sol', unidade: 'graus', tipo: 'float', min: 0, max: 70 },
        ],
        interruptores: [{ nome: 'cicloAtivo', rotulo: 'o tempo passa sozinho' }],
      },
      {
        titulo: 'sol e estrelas', caminho: ['ceu', 'parametros'], campos: [
          { nome: 'solTamanho', apresentacao: 'tamanho do sol', tipo: 'float', min: 0.005, max: 0.15 },
          { nome: 'solBrilho', apresentacao: 'brilho em volta do sol', tipo: 'float', min: 0, max: 3 },
        ],
        interruptores: [{ nome: 'estrelas', rotulo: 'estrelas a noite' }],
      },
      {
        titulo: 'nuvens', caminho: ['ceu', 'parametros'], campos: [
          { nome: 'nuvensQuantidade', apresentacao: 'quantidade', tipo: 'uint', min: 0 },
          { nome: 'nuvensAltura', apresentacao: 'altitude', unidade: 'm', tipo: 'float' },
          { nome: 'nuvensRaio', apresentacao: 'alcance em volta da camera', unidade: 'm', tipo: 'float', estilo: 'lowpoly' },
          { nome: 'nuvensEscala', apresentacao: 'tamanho', tipo: 'float' },
          { nome: 'nuvensBrilho', apresentacao: 'brilho', tipo: 'float', min: 0, max: 2, estilo: 'lowpoly' },
          { nome: 'nuvensVelocidade', apresentacao: 'velocidade do vento', unidade: 'm/s', tipo: 'float' },
          { nome: 'nuvensDirecao', apresentacao: 'direcao do vento', unidade: 'graus', tipo: 'float', min: 0, max: 360, ciclico: true },
        ],
        interruptores: [{ nome: 'nuvens', rotulo: 'mostrar nuvens' }],
      },
    ]
  },
  {
    // tudo que muda o visual do jogo (e não o carro): o estilo (low poly ou retro, tecla G) e os ajustes do estilo retro
    titulo: 'grafico config', secoes: [
      { titulo: 'estilo grafico (tecla G)', caminho: ['opcoes'], campos: [], seletorEstilo: true },
      {
        titulo: 'sombras', caminho: ['opcoes'], campos: [
          { nome: 'alcanceSombra', apresentacao: 'alcance', unidade: 'm', tipo: 'float', min: 20, max: 400 },
          { nome: 'qualidadeSombra', apresentacao: 'qualidade (1 a 4)', tipo: 'uint', min: 1, max: 4 },
        ]
      },
      {
        titulo: 'imagem', caminho: ['opcoes'], somenteRetro: true, campos: [
          { nome: 'alturaInternaPS2', apresentacao: 'altura interna', unidade: 'px', tipo: 'uint', min: 240, max: 1080 },
          { nome: 'escalaTexturaPS2', apresentacao: 'escala das texturas do chao', tipo: 'float', min: 0.25, max: 4 },
        ]
      },
      {
        titulo: 'neblina e horizonte', caminho: ['opcoes'], somenteRetro: true, campos: [
          { nome: 'neblinaInicioPS2', apresentacao: 'neblina: inicio', unidade: 'm', tipo: 'float', min: 0, max: 1000 },
          { nome: 'neblinaFimPS2', apresentacao: 'neblina: fim', unidade: 'm', tipo: 'float', min: 100, max: 2000 },
          { nome: 'tomHorizontePS2', apresentacao: 'horizonte azul-acinzentado', percentual: true, tipo: 'float', min: 0, max: 1 },
        ]
      },
      {
        titulo: 'chao', caminho: ['opcoes'], somenteRetro: true, campos: [
          { nome: 'contrasteGramaPS2', apresentacao: 'detalhe da grama', percentual: true, tipo: 'float', min: 0, max: 1.5 },
          { nome: 'corDetalheGramaPS2', apresentacao: 'cor do detalhe da grama', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'contrasteSuperficiesPS2', apresentacao: 'detalhe de pedra, neve, areia e terra', percentual: true, tipo: 'float', min: 0, max: 1.5 },
          { nome: 'influenciaCorTerrenoTerraPS2', apresentacao: 'cor do terreno na terra de outono (0% = foto original)', percentual: true, tipo: 'float', min: 0, max: 1 },
        ]
      },
    ]
  },
  {
    titulo: 'piloto config', secoes: [
      {
        titulo: 'parametros', caminho: ['pilotoAutomatico', 'parametros'], campos: [
          { nome: 'lookaheadBase', apresentacao: 'antecipacao base', unidade: 'm', tipo: 'float' },
          { nome: 'antecipacaoTempo', apresentacao: 'antecipacao por velocidade', unidade: 's', tipo: 'float' },
          { nome: 'lookaheadForaPista', apresentacao: 'antecipacao fora da pista', unidade: 'm', tipo: 'float' },
          { nome: 'kLead', apresentacao: 'ganho de antecipacao do volante', tipo: 'float' },
          { nome: 'kYaw', apresentacao: 'ganho de correcao do yaw', tipo: 'float' },
          { nome: 'fatorVelCurva', apresentacao: 'fator de velocidade na curva', percentual: true, tipo: 'float' },
          { nome: 'fatorFreio', apresentacao: 'fator de freio', percentual: true, tipo: 'float' },
          { nome: 'velMinCurvaKmh', apresentacao: 'velocidade minima na curva', unidade: 'km/h', tipo: 'float' },
          { nome: 'fatorLinha', apresentacao: 'fator da linha de corrida', percentual: true, tipo: 'float' },
          { nome: 'margemLinha', apresentacao: 'margem da linha de corrida', unidade: 'm', tipo: 'float' },
          { nome: 'raioRefLinha', apresentacao: 'raio de referencia da linha', unidade: 'm', tipo: 'float' },
        ]
      },
      {
        titulo: 'modo drift', caminho: ['pilotoAutomatico', 'drift'], campos: [
          { nome: 'angulo', apresentacao: 'angulo do drift', unidade: 'graus', tipo: 'float', min: 0, max: 80 },
          { nome: 'fatorVel', apresentacao: 'velocidade nas curvas', percentual: true, tipo: 'float', min: 0.1, max: 1.5 },
          { nome: 'aderencia', apresentacao: 'aderencia no drift (0% = freio de mao)', percentual: true, tipo: 'float', min: 0, max: 1 },
          { nome: 'antecipacao', apresentacao: 'antecipacao da entrada', unidade: 's', tipo: 'float', min: 0 },
          { nome: 'usoPista', apresentacao: 'largura usada pela linha otima', percentual: true, tipo: 'float', min: 0, max: 1 },
        ],
        interruptores: [
          { nome: 'ligado', rotulo: 'modo drift (faz as curvas de lado)' },
          { nome: 'linhaOtima', rotulo: 'linha otima (abre, toca a parte de dentro, abre)' },
        ],
      },
    ]
  },
];