// Arvore.ts — port de Arvore.h: geometria das árvores em 4 níveis de detalhe (LOD).
// Devolve apenas malhas (positions/colors/indices); o desenho instanciado é feito em Jogo.ts.

import { GAME_CONFIG } from '@/core/config';
import { radians } from '@/graphics/Mat4';
import type { Malha } from '@/graphics/Malha';

export enum NivelLOD { LOD_0_NORMAL = 0, LOD_1_TRES_SEGMENTOS = 1, LOD_2_CONE_UNICO = 2, LOD_3_BILLBOARD = 3 }

export interface GeometriasArvore {
    lod0: Malha[];      // tronco + 3 copas (segmentosTronco lados)
    lod1: Malha[];      // tronco + 3 copas (3 lados)
    lod2: Malha[];      // cone único de 4 lados
    lod3: Malha[];      // billboard cruzado
    alturaTotal: number;
    raioCopa: number;   // raio da copa mais larga (base); os cartões do estilo PS2 usam a proporção do atlas (1:2), não este raio
}

/** gerarConeDeslocado(): tronco ou copa cônica truncada com deslocamento vertical e rotação angular */
function gerarConeDeslocado(raioBase: number, raioTopo: number, altura: number, yOffset: number,
                            segmentos: number, cor: number[], rotacaoYDeg = 0): Malha {
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    const step = 2 * Math.PI / segmentos;
    const rotRad = radians(rotacaoYDeg);
    let n = 0;
    const v = (x: number, y: number, z: number) => { pos.push(x, y, z); col.push(cor[0], cor[1], cor[2]); return n++; };

    for (let i = 0; i < segmentos; ++i) {
        const a1 = i * step + rotRad, a2 = (i + 1) * step + rotRad;
        const c1 = Math.cos(a1), s1 = Math.sin(a1), c2 = Math.cos(a2), s2 = Math.sin(a2);

        const b1 = v(raioBase * c1, yOffset, raioBase * s1);
        const b2 = v(raioBase * c2, yOffset, raioBase * s2);
        const t2 = v(raioTopo * c2, yOffset + altura, raioTopo * s2);
        const t1 = v(raioTopo * c1, yOffset + altura, raioTopo * s1);
        idx.push(b1, b2, t2, b1, t2, t1);

        // tampa inferior
        const bc = v(0, yOffset, 0);
        const bb2 = v(raioBase * c2, yOffset, raioBase * s2);
        const bb1 = v(raioBase * c1, yOffset, raioBase * s1);
        idx.push(bc, bb2, bb1);
    }
    return { positions: new Float32Array(pos), colors: new Float32Array(col), indices: new Uint32Array(idx) };
}

function gerarBillboardCone(raioBase: number, altTotal: number, cor: number[]): Malha {
    const p = [
        -raioBase, 0, 0, raioBase, 0, 0, 0, altTotal, 0,
        0, 0, -raioBase, 0, 0, raioBase, 0, altTotal, 0,
    ];
    const c: number[] = [];
    for (let i = 0; i < 6; ++i) c.push(cor[0], cor[1], cor[2]);
    return { positions: new Float32Array(p), colors: new Float32Array(c), indices: new Uint32Array([0, 1, 2, 3, 4, 5]) };
}

/** lados do tronco (as duas árvores: a low poly e a híbrida do retro) */
export const LADOS_TRONCO = 5;

export function gerarGeometriasArvore(config = GAME_CONFIG): GeometriasArvore {
    const a = config.arvore.arvores;
    const alturaTronco = a.alturaTronco;       // m
    const raioTroncoBase = a.raioTronco;       // m (na base; o topo é 45% disso)
    const raioTroncoTopo = raioTroncoBase * 0.45;
    const segLOD0 = a.segmentosTronco;

    const raioCopa1 = raioTroncoBase * 4.5, alturaCopa1 = alturaTronco * 0.65;
    const raioCopa2 = raioCopa1 * 0.8, alturaCopa2 = alturaTronco * 0.6;
    const raioCopa3 = raioCopa1 * 0.6, alturaCopa3 = alturaTronco * 0.55;

    const yC1 = alturaTronco * 0.60;
    const yC2 = yC1 + alturaTronco * 0.35;
    const yC3 = yC2 + alturaTronco * 0.35;
    const alturaTotal = yC3 + alturaCopa3;

    const corMadeira = [0.68, 0.57, 0.48];
    const corFolhagem = [0.34, 0.7, 0.56];

    const montar = (seg: number): Malha[] => [
        gerarConeDeslocado(raioTroncoBase, raioTroncoTopo, alturaTronco, 0, LADOS_TRONCO, corMadeira, 0),   // tronco: pentágono
        gerarConeDeslocado(raioCopa1, 0, alturaCopa1, yC1, seg, corFolhagem, 0),
        gerarConeDeslocado(raioCopa2, 0, alturaCopa2, yC2, seg, corFolhagem, 22),
        gerarConeDeslocado(raioCopa3, 0, alturaCopa3, yC3, seg, corFolhagem, 45),
    ];

    return {
        lod0: montar(segLOD0),
        lod1: montar(3),
        lod2: [gerarConeDeslocado(raioCopa1, 0, alturaTotal, 0, 4, corFolhagem, 0)],
        lod3: [gerarBillboardCone(raioCopa1, alturaTotal, corFolhagem)],
        alturaTotal,
        raioCopa: raioCopa1,
    };
}

/**
 * Estilo PS2: a árvore é um CARTÃO com a textura de uma conífera (ver texturasPS2.ts), do tamanho da árvore de cones.
 *  - `cruz`: dois cartões em X (perto: de lado a árvore continua com volume)
 *  - `face`: um cartão só; o vertex shader o gira em torno do eixo vertical para ficar de frente para a câmera
 * A base fica em y = 0, como o tronco da árvore de cones, então a mesma matriz de instância serve para os dois estilos.
 */
export function gerarCartoesArvore(g: GeometriasArvore): { cruz: Malha; face: Malha } {
    // cartão na MESMA proporção da célula do atlas (1:2), para a imagem da árvore não esticar
    const h = g.alturaTotal, m = h / 4;
    const branco = (n: number) => new Float32Array(n * 3).fill(1);
    const quadXY = [-m, 0, 0, m, 0, 0, m, h, 0, -m, h, 0];
    const quadZY = [0, 0, -m, 0, 0, m, 0, h, m, 0, h, -m];
    const uv = [0, 0, 1, 0, 1, 1, 0, 1];
    return {
        face: { positions: Float32Array.from(quadXY), colors: branco(4), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]), uvs: Float32Array.from(uv) },
        cruz: {
            positions: Float32Array.from([...quadXY, ...quadZY]), colors: branco(8),
            indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]), uvs: Float32Array.from([...uv, ...uv]),
        },
    };
}

/** Geometria da árvore híbrida do estilo retro (ver vertexArvoreHibrida) */
export interface GeometriaHibrida {
    positions: Float32Array;   // tronco: (cos a, altura 0..1, sin a); tufo: canto do cartão (-0.5..0.5, -0.5..0.5, 0)
    folha: Float32Array;       // vec4 por vértice: raio 0..1 na copa, ângulo, altura 0..1 na copa, tamanho (0 no tronco)
    tipo: Float32Array;        // vec3 por vértice: 0 tronco / 1 tufo / 2 núcleo em cruz, claridade 0..1, inclinação do tufo (rad)
    indices: Uint32Array;
}

/**
 * Árvore "híbrida" (leaf cards): tronco sólido de LADOS faces e FOLHAS tufos de folhagem em direções fixas. A
 * geometria é genérica, em coordenadas normalizadas: o vertex shader a encaixa na foto de cada árvore do atlas
 * (altura, início e contorno da copa medidos por perfilAtlasArvores), com a ponta dos tufos no contorno da foto.
 * Uns 70% dos tufos saem inclinados para fora, como galhos (dá para ver de cima); o resto fica em pé e fecha a silhueta.
 */
export function gerarArvoreHibrida(folhas = 60, lados = LADOS_TRONCO): GeometriaHibrida {
    const pos: number[] = [], fol: number[] = [], tip: number[] = [], idx: number[] = [];
    // núcleo: os dois cartões em cruz do LOD 1 (x ou z de -1 a 1, y de 0 a 1)
    for (const plano of [0, 1]) {
        const v0 = pos.length / 3;
        for (const [a, y] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
            pos.push(plano === 0 ? a : 0, y, plano === 0 ? 0 : a);
            fol.push(0, 0, 0, 0);
            tip.push(2, 1, 0);
        }
        idx.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3);
    }
    // tronco: pentágono de faces chapadas (cada face tem os seus vértices; aFolha.y = ângulo do meio da face)
    const aneis = 8;
    const yAnel = (j: number) => Math.pow(j / (aneis - 1), 1.6);   // anéis mais juntos embaixo (o pé alarga)
    for (let j = 0; j < aneis - 1; ++j) for (let i = 0; i < lados; ++i) {
        const a0 = (i / lados) * Math.PI * 2, a1 = ((i + 1) / lados) * Math.PI * 2, meio = (a0 + a1) / 2;
        const v0 = pos.length / 3;
        for (const [a, y] of [[a0, yAnel(j)], [a1, yAnel(j)], [a1, yAnel(j + 1)], [a0, yAnel(j + 1)]]) {
            pos.push(Math.cos(a), y, Math.sin(a));
            fol.push(0, meio, 0, 0);
            tip.push(0, 0, 0);
        }
        idx.push(v0, v0 + 2, v0 + 1, v0, v0 + 3, v0 + 2);
    }
    let s = 12345;
    const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
    // galhos grossos saindo da bifurcação (só aparecem em copas largas e baixas; nos pinheiros o shader os encolhe):
    // aFolha = (número do galho, ângulo do meio da face, direção do galho, inclinação do galho)
    const GALHOS = 4, aneisG = 4;
    for (let g = 0; g < GALHOS; ++g) {
        const dir = (g / GALHOS) * Math.PI * 2 + (rnd() - 0.5) * 0.9;
        const incl = 0.55 + 0.4 * rnd();                               // ~32° a ~54° da vertical
        for (let j = 0; j < aneisG - 1; ++j) for (let i = 0; i < lados; ++i) {
            const a0 = (i / lados) * Math.PI * 2, a1 = ((i + 1) / lados) * Math.PI * 2, meio = (a0 + a1) / 2;
            const v0 = pos.length / 3;
            for (const [a, y] of [[a0, j / (aneisG - 1)], [a1, j / (aneisG - 1)], [a1, (j + 1) / (aneisG - 1)], [a0, (j + 1) / (aneisG - 1)]]) {
                pos.push(Math.cos(a), y, Math.sin(a));
                fol.push(g + 1, meio, dir, incl);
                tip.push(0, 0, 0);
            }
            idx.push(v0, v0 + 2, v0 + 1, v0, v0 + 3, v0 + 2);
        }
    }
    const ouro = Math.PI * (3 - Math.sqrt(5));
    for (let k = 0; k < folhas; ++k) {
        const t = Math.min(1, Math.max(0, (k + 0.5 + (rnd() - 0.5) * 0.9) / folhas));
        const deitado = rnd() < 0.7;
        const r = deitado ? 0.45 + 0.55 * Math.sqrt(rnd()) : Math.sqrt(0.1 + 0.9 * rnd());
        const ang = k * ouro + rnd() * 0.5;
        const tam = 0.8 + 0.45 * rnd();
        const incl = deitado ? 0.45 + 0.7 * rnd() : 0.25 * rnd();   // ~25° a ~66° para fora / quase em pé
        const claro = Math.min(1, 0.25 + 0.5 * r + 0.25 * t);
        const v0 = pos.length / 3;
        for (const [cx, cy] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) {
            pos.push(cx, cy, 0);
            fol.push(r, ang, t, tam);
            tip.push(1, claro, incl);
        }
        idx.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3);
    }
    return { positions: Float32Array.from(pos), folha: Float32Array.from(fol), tipo: Float32Array.from(tip), indices: Uint32Array.from(idx) };
}
