// Paleta.ts — cor do terreno e cobertura vegetal por altitude, inclinação e bioma.
//
// Tudo é calculado por VÉRTICE da grade do terreno e interpolado pela GPU (cor por vértice), então não custa nada
// na hora de desenhar. O bioma é um ruído de baixa frequência que desliza a cor do solo entre verde, oliva,
// dourado, outono, savana e deserto; a altitude e a inclinação levam o solo à rocha e à neve.
// A mesma função diz quanto de árvore e de grama cada ponto aceita (nada de árvore no deserto, na rocha ou na neve).
// Com as regiões de bioma do estilo retro (Biomas.ts), a cor do solo, as árvores, a grama e a superfície vêm do bioma
// do lugar em vez da faixa contínua; a rocha e a neve continuam vindo da altitude e da inclinação.

import type { ValoresBioma } from './Biomas';

export interface ParamPaleta {
    /** false = terreno de uma cor só, como antes (e vegetação em toda parte) */
    ativa: boolean;
    escalaBioma: number;
    altitudeRocha: number;
    altitudeNeve: number;
    inclinacaoRocha: number;
    variacaoCor: number;
}

/** cor única do terreno quando a paleta está desligada (a cor "verde" original do jogo) */
export const COR_GRAMA_PADRAO = [0.34, 0.7, 0.56];

/** resultado de avaliarPaleta (reaproveitado, para não alocar por vértice) */
export interface SaidaPaleta {
    r: number; g: number; b: number; arvore: number; grama: number;
    /** pesos 0..1 de "que superfície é esta" (somam no máximo 1; o resto é solo comum). Usados pelas partículas do carro */
    neve: number; rocha: number; deserto: number; outono: number;
}

const limitar = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const suave = (a: number, b: number, x: number) => { const t = limitar((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** cor do solo coberto de vegetação por bioma: [posição no ruído de bioma 0..1, r, g, b] */
// (o ruído de bioma se distribui assim: ~21% abaixo de 0.3, 30% entre 0.3 e 0.5, 28% entre 0.5 e 0.7, 21% acima)
const RAMPA_BIOMA = [
    [0.00, 0.34, 0.70, 0.56],   // verde (a cor original do jogo): fica puro até 0.30
    [0.30, 0.34, 0.70, 0.56],
    [0.42, 0.50, 0.72, 0.42],   // oliva
    [0.50, 0.70, 0.68, 0.38],   // campo dourado
    [0.60, 0.80, 0.52, 0.26],   // outono
    [0.72, 0.82, 0.66, 0.40],   // savana
    [0.84, 0.90, 0.77, 0.54],   // deserto
    [1.00, 0.90, 0.77, 0.54],
];
const ROCHA = [0.50, 0.49, 0.50];
const ROCHA_DESERTO = [0.74, 0.52, 0.36];      // arenito
const NEVE = [0.95, 0.97, 1.0];

// Estilo PS2: as MESMAS faixas de bioma (então o que nasce onde não muda), mas com cores de campo de verdade: verdes
// de gramado com um pouco de amarelo, capim seco, ocres e terras. Perde o azul do verde-turquesa e o laranja vivo do
// outono do estilo low poly. Os valores são a cor do vértice (a luz do dia e a textura entram por cima).
const RAMPA_BIOMA_PS2 = [
    [0.00, 0.42, 0.55, 0.22],   // verde de gramado: fica puro até 0.30
    [0.30, 0.42, 0.55, 0.22],
    [0.42, 0.50, 0.57, 0.25],   // oliva
    [0.50, 0.62, 0.59, 0.30],   // capim seco
    [0.60, 0.60, 0.47, 0.25],   // outono: ocre terroso
    [0.72, 0.68, 0.60, 0.38],   // savana
    [0.84, 0.80, 0.70, 0.52],   // deserto
    [1.00, 0.80, 0.70, 0.52],
];
const ROCHA_PS2 = [0.47, 0.46, 0.45];
const ROCHA_DESERTO_PS2 = [0.66, 0.50, 0.38];
const NEVE_PS2 = [0.93, 0.95, 0.98];
/** cor única do terreno com a paleta desligada, no estilo PS2 */
export const COR_GRAMA_PADRAO_PS2 = [0.42, 0.55, 0.22];

/**
 * @param bioma  0..1 (ruído de bioma, já com contraste)
 * @param alt    altitude relativa 0..1 (altura / altura máxima do relevo)
 * @param incl   inclinação (tangente: 0 = plano, 1 = 45°)
 * @param ruido  variação de cor em [-1, 1] (por vértice)
 * @param ps2    true = as cores do estilo PS2 (mesma lógica, outra rampa); só as cores mudam, nunca a vegetação
 * @param vb     valores da região de bioma (estilo retro): substituem a faixa contínua no solo, na vegetação e na superfície
 */
export function avaliarPaleta(p: ParamPaleta, bioma: number, alt: number, incl: number, ruido: number, s: SaidaPaleta, ps2 = false, vb?: ValoresBioma) {
    if (!p.ativa) {
        const cg = ps2 ? COR_GRAMA_PADRAO_PS2 : COR_GRAMA_PADRAO;
        s.r = cg[0]; s.g = cg[1]; s.b = cg[2];
        s.arvore = 1; s.grama = 1;
        s.neve = 0; s.rocha = 0; s.deserto = 0; s.outono = 0;
        return;
    }

    // solo por bioma
    const rampa = ps2 ? RAMPA_BIOMA_PS2 : RAMPA_BIOMA;
    let k = 1;
    while (k < rampa.length - 1 && rampa[k][0] < bioma) ++k;
    const a = rampa[k - 1], b = rampa[k];
    const u = limitar((bioma - a[0]) / (b[0] - a[0] || 1), 0, 1);
    let sr = a[1] + (b[1] - a[1]) * u, sg = a[2] + (b[2] - a[2]) * u, sb = a[3] + (b[3] - a[3]) * u;
    if (vb) { sr = vb.cor[0]; sg = vb.cor[1]; sb = vb.cor[2]; }

    // rocha: nas encostas íngremes e nas altitudes altas (arenito vermelho no deserto)
    const des = vb ? vb.deserto : suave(0.7, 0.9, bioma);
    const roc = ps2 ? ROCHA_PS2 : ROCHA, rocD = ps2 ? ROCHA_DESERTO_PS2 : ROCHA_DESERTO, nv = ps2 ? NEVE_PS2 : NEVE;
    const rr = roc[0] + (rocD[0] - roc[0]) * des;
    const rg = roc[1] + (rocD[1] - roc[1]) * des;
    const rb = roc[2] + (rocD[2] - roc[2]) * des;
    const rochaInc = suave(p.inclinacaoRocha, p.inclinacaoRocha + 0.35, incl);
    const rochaAlt = suave(p.altitudeRocha, p.altitudeRocha + 0.12, alt);
    const fRocha = Math.max(rochaInc, rochaAlt);

    // neve: no alto, e agarra menos nas encostas íngremes
    let fNeve = suave(p.altitudeNeve, p.altitudeNeve + 0.06, alt) * (1 - 0.6 * rochaInc);
    // bioma nevado: neve no chão em qualquer altitude (menos nas encostas íngremes, que ficam na rocha)
    if (vb && vb.neve > 0) fNeve = Math.max(fNeve, vb.neve * (1 - rochaInc));

    let r = sr + (rr - sr) * fRocha, g = sg + (rg - sg) * fRocha, bl = sb + (rb - sb) * fRocha;
    r += (nv[0] - r) * fNeve; g += (nv[1] - g) * fNeve; bl += (nv[2] - bl) * fNeve;

    // variação de brilho (a neve é mais lisa)
    const v = 1 + ruido * p.variacaoCor * (1 - 0.6 * fNeve);
    s.r = limitar(r * v, 0, 1); s.g = limitar(g * v, 0, 1); s.b = limitar(bl * v, 0, 1);

    // cobertura vegetal: o bioma tira as árvores do deserto e da savana seca; a altitude e a inclinação, de todos
    const fInc = 1 - suave(p.inclinacaoRocha * 0.7, p.inclinacaoRocha + 0.1, incl);
    const fAltArvore = 1 - suave(p.altitudeRocha - 0.05, p.altitudeRocha + 0.07, alt);
    const fAltGrama = 1 - suave(p.altitudeRocha, p.altitudeRocha + 0.12, alt);
    // as árvores somem antes de o chão virar areia (o peso `deserto` abaixo passa de 0,4 em 0,74 do bioma)
    s.arvore = (vb ? vb.arvores : (1 - 0.9 * suave(0.6, 0.84, bioma)) * (1 - suave(0.66, 0.74, bioma))) * fAltArvore * fInc;
    s.grama = (vb ? vb.grama : (1 - 0.85 * suave(0.68, 0.88, bioma))) * fAltGrama * fInc;

    // pesos de superfície: a neve e a rocha vêm direto dos fatores acima; deserto e outono são faixas do ruído de bioma
    // (a mesma região da rampa de cores), e só valem onde não há rocha nem neve por cima
    const cobertura = (1 - fRocha) * (1 - fNeve);
    s.neve = fNeve;
    s.rocha = fRocha * (1 - fNeve);
    s.deserto = (vb ? vb.deserto : suave(0.68, 0.80, bioma)) * cobertura;
    s.outono = (vb ? vb.outono : suave(0.50, 0.58, bioma) * (1 - suave(0.64, 0.72, bioma))) * cobertura;
}
