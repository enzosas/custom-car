// Floresta.ts — port de Floresta.h: distribuição das árvores (Perlin + rejeição pela pista) e seleção de LOD.

import { GAME_CONFIG, larguraPista } from '@/core/config';
import { amostrarGrade, type Terreno, type AtributosChunk } from './Terreno';
import type { Estrada } from './Estrada';
import { Mt19937, uniformReal } from '@/core/Random';
import { PerlinNoise2D, AREA_REF, sementeChunk, ruidoFractal } from './Ruido';
import { Mat4, X_AXIS, Y_AXIS, Z_AXIS, radians } from '@/graphics/Mat4';
import { NivelLOD } from './Arvore';

interface DadosChunk {
    x: number; z: number;      // centro do chunk
    raio: number;              // meia diagonal (para descartar o chunk inteiro de uma vez na seleção)
    n: number;
    posicoes: Float32Array;    // x,y,z de cada árvore
    matrizes: Float32Array;    // matriz 4x4 (coluna-maior) de cada árvore
    escalas: Float32Array;     // sRaio, sAltura de cada árvore (para o raio do tronco na colisão)
    /** estilo retro com regiões de bioma: 1 + variante do atlas + 4 × bioma de cada árvore (0 = sem bioma: a variante
     *  sai do hash da posição, como antes). Vai para o shader no elemento [0].w da matriz da instância (ver selecionar) */
    codigos: Float32Array | null;
}

/** no estilo retro, o tronco da foto ocupa ~2,5% da largura do cartão (que é metade da altura da árvore) */
const TRONCO_FOTO_RETRO = 0.025 * 0.5;

/** As árvores moram nos chunks do terreno: nascem quando o chunk é carregado e somem quando ele é descartado. */
export class Floresta {
    quantidade = 0;
    private chunks = new Map<string, DadosChunk>();
    private seed = 1;
    private perlin = new PerlinNoise2D(1337);
    /** ruído de escala grande das regiões (campo aberto x mata) e os seus valores ordenados, para achar o corte de cada fração */
    private perlinRegiao = new PerlinNoise2D(4242);
    private quantisRegiao: Float64Array | null = null;

    constructor(private config = GAME_CONFIG) { }

    /** a seed do mundo muda onde ficam as clareiras e o sorteio de cada chunk */
    definirSeed(seed: number) {
        this.seed = seed >>> 0;
        this.perlin = new PerlinNoise2D(((seed ^ 0x5bd1e995) >>> 0) || 1337);
        this.perlinRegiao = new PerlinNoise2D(((seed ^ 0x27d4eb2f) >>> 0) || 4242);
        this.quantisRegiao = null;
        this.limpar();
    }

    limpar() { this.chunks.clear(); this.quantidade = 0; this.versao++; }

    /** muda sempre que um chunk entra ou sai (a seleção guardada deixa de valer) */
    versao = 0;

    /**
     * Troncos a menos de `alcance` m de (x, z): chama cb(xTronco, zTronco, raio) para cada um. O tronco é um cilindro
     * vertical: no low poly com o raio do tronco desenhado; no retro com a largura do tronco na foto do cartão.
     */
    paraCadaTronco(x: number, z: number, alcance: number, cb: (tx: number, tz: number, raio: number) => void) {
        const a = this.config.arvore.arvores;
        const col = this.config.arvore.colisao;
        if (!col?.ligada) return;
        const retro = !!this.config.opcoes.estiloPS2;
        const escala = Math.max(0, col.escalaRaio ?? 1);
        for (const d of this.chunks.values()) {
            const cdx = d.x - x, cdz = d.z - z, lim = alcance + d.raio;
            if (cdx * cdx + cdz * cdz > lim * lim) continue;
            const P = d.posicoes, E = d.escalas;
            for (let i = 0; i < d.n; ++i) {
                const tx = P[i * 3], tz = P[i * 3 + 2];
                const dx = tx - x, dz = tz - z;
                if (Math.abs(dx) > alcance || Math.abs(dz) > alcance) continue;
                const raio = (retro ? a.alturaTronco * 1.85 * E[i * 2 + 1] * TRONCO_FOTO_RETRO : a.raioTronco * E[i * 2]) * escala;
                if (raio > 0) cb(tx, tz, raio);
            }
        }
    }

    /** seed atual (para quem guarda dados que dependem das regiões) */
    get seedAtual() { return this.seed; }

    /** 0 no campo aberto, 1 dentro da mata (as mesmas regiões que espalham as árvores) */
    fatorMata(x: number, z: number): number { return this.fatorRegiao(x, z); }

    remover(chave: string) {
        const d = this.chunks.get(chave);
        if (!d) return;
        this.quantidade -= d.n;
        this.chunks.delete(chave);
        this.versao++;
    }

    /** valor do ruído de regiões em (x, z), na escala de `tamanhoRegioes` */
    private ruidoRegiao(x: number, z: number, f: number): number {
        return ruidoFractal(this.perlinRegiao, x * f + 700, z * f + 700, 2, 0.5);
    }

    /**
     * Quanto de mata há em (x, z): 0 no campo aberto, 1 na mata, com a borda entre os dois. O corte do ruído é o
     * quantil `campoAberto` dos seus valores (medidos uma vez por seed), então a fração pedida vale de verdade.
     */
    private fatorRegiao(x: number, z: number): number {
        const p = this.config.arvore.arvores;
        const fracao = Math.min(1, Math.max(0, p.campoAberto ?? 0));
        if (fracao <= 0) return 1;
        if (fracao >= 1) return 0;
        if (!this.quantisRegiao) {
            // amostras espalhadas no espaço do ruído (independe do tamanho das regiões)
            const rng = new Mt19937(((this.seed ^ 0x51ed270b) >>> 0) || 1);
            const v = new Float64Array(4096);
            for (let k = 0; k < v.length; ++k) v[k] = this.ruidoRegiao(uniformReal(rng, -5000, 5000), uniformReal(rng, -5000, 5000), 0.01);
            this.quantisRegiao = v.sort();
        }
        const q = this.quantisRegiao, quantil = (u: number) => q[Math.min(q.length - 1, Math.max(0, Math.round(u * (q.length - 1))))];
        // a borda ocupa uma faixa de quantis em volta do corte: mais larga = a mata rareia aos poucos
        const meia = 0.01 + 0.2 * Math.min(1, Math.max(0, p.bordaRegioes ?? 0.5));
        const a = quantil(fracao - meia), b = quantil(fracao + meia);
        const r = this.ruidoRegiao(x, z, 1 / Math.max(50, p.tamanhoRegioes ?? 1500));
        if (r <= a) return 0;
        if (r >= b) return 1;
        const t = (r - a) / (b - a);
        return t * t * (3 - 2 * t);
    }

    /** limites de LOD da config, ao quadrado e sempre em ordem crescente (um valor menor que o anterior vira o anterior) */
    limitesLOD() {
        const l = this.config.arvore.lod;
        const d1 = Math.max(0, l.lod1), d2 = Math.max(d1, l.lod2), d3 = Math.max(d2, l.lod3), max = Math.max(0, l.maxima);
        return { l1: d1 * d1, l2: d2 * d2, l3: d3 * d3, max: max * max };
    }

    private calcularLOD(distSq: number, lim: { l1: number; l2: number; l3: number }): NivelLOD {
        if (distSq < lim.l1) return NivelLOD.LOD_0_NORMAL;
        if (distSq < lim.l2) return NivelLOD.LOD_1_TRES_SEGMENTOS;
        if (distSq < lim.l3) return NivelLOD.LOD_2_CONE_UNICO;
        return NivelLOD.LOD_3_BILLBOARD;
    }

    /**
     * Sorteia as árvores do chunk (cx, cz) de lado `tam`. Cada chunk tem o seu RNG, derivado da seed do mundo,
     * então o resultado não depende da ordem em que os chunks são carregados e é sempre o mesmo para um chunk.
     * A densidade é a mesma do mapa antigo: `quantidade` árvores por AREA_REF (12 tentativas por árvore, com a
     * aceitação do ruído de clareiras, que na média fica em ~6,5%).
     */
    adicionarChunk(chave: string, cx: number, cz: number, tam: number, terreno: Terreno, estrada?: Estrada, at?: AtributosChunk) {
        this.remover(chave);
        const pArvore = this.config.arvore.arvores;
        const x0 = cx * tam, z0 = cz * tam;
        const tentativas = Math.round(pArvore.quantidade * 12 * (tam * tam) / AREA_REF);
        const rng = new Mt19937(sementeChunk(this.seed, cx, cz, 0x7a11));

        const meiaLarguraPista = larguraPista(this.config.estrada.estrada) * 0.5;
        const distMinimaPista = meiaLarguraPista + pArvore.distanciaEstrada;

        const escalaRuido = 0.035;       // 1/m: tamanho das clareiras
        const limiarClareira = 0.42;
        const pos: number[] = [];
        const cods: number[] = [];
        const biomas = terreno.biomas.ativo ? terreno.biomas : null;
        const mistura = { a: 0, b: 0, t: 0 };
        const mats: number[] = [];
        const esc: number[] = [];
        let count = 0;

        /** cobertura vegetal da paleta no ponto (nada no deserto, na rocha e na neve) */
        const vegEm = (x: number, z: number) => (at ? amostrarGrade(at.veg, 2, 0, at.celulas, tam / at.celulas, cx, cz, x, z) : 1);
        const plantar = (x: number, z: number) => {
            const rotX = uniformReal(rng, -pArvore.inclinacaoRandMax, pArvore.inclinacaoRandMax);
            const rotY = uniformReal(rng, 0, pArvore.anguloRandMax);
            const rotZ = uniformReal(rng, -pArvore.inclinacaoRandMax, pArvore.inclinacaoRandMax);

            const sRaio = Math.max(0.2, 1 + uniformReal(rng, -pArvore.raioTroncoRand, pArvore.raioTroncoRand));
            const sAltura = Math.max(0.2, 1 + uniformReal(rng, -pArvore.alturaTroncoRand, pArvore.alturaTroncoRand));

            const yTerreno = terreno.obterAlturaMundo(x, z);
            const y = yTerreno - pArvore.afundamentoBase * sAltura;
            pos.push(x, y, z);
            esc.push(sRaio, sAltura);

            const m = new Mat4()
                .translate({ x, y, z })
                .rotate(radians(rotY), Y_AXIS)
                .rotate(radians(rotX), X_AXIS)
                .rotate(radians(rotZ), Z_AXIS)
                .scale({ x: sRaio, y: sAltura, z: sRaio });
            mats.push(...m.m);
            if (biomas) {
                // o bioma do lugar escolhe a árvore: pinheiro (variantes 0 a 2 do atlas) ou a de copa larga (3), e a tinta
                const mb = biomas.em(x, z, mistura);
                const idx = uniformReal(rng, 0, 1) < mb.t ? mb.b : mb.a;
                const def = biomas.lista[idx];
                const pinheiro = uniformReal(rng, 0, 1) < (def?.pinheiros ?? 1);
                const variante = pinheiro ? Math.min(2, Math.floor(uniformReal(rng, 0, 3))) : 3;
                cods.push(1 + variante + 4 * Math.min(idx, 7));
            }
            count++;
        };

        for (let t = 0; t < tentativas; ++t) {
            // sorteia em coordenadas locais ao chunk e soma a origem em dupla precisão
            const x = x0 + uniformReal(rng, 0, tam);
            const z = z0 + uniformReal(rng, 0, tam);

            if (Math.abs(x) < 3 && Math.abs(z) < 3) continue;

            // primeiro os testes baratos (o das clareiras rejeita ~93% dos sorteios); a consulta à pista fica por último
            const densidade = this.perlin.noise(x * escalaRuido, z * escalaRuido);
            if (densidade < limiarClareira) continue;

            const chanceAceite = (densidade - limiarClareira) / (1 - limiarClareira);
            // a paleta diz quanto de árvore o ponto aceita, e a região se é mata ou campo aberto; sem sorteio extra
            const fator = vegEm(x, z) * this.fatorRegiao(x, z);
            if (uniformReal(rng, 0, 1) > chanceAceite * chanceAceite * fator) continue;

            if (estrada && estrada.distanciaEixo(x, z) < distMinimaPista) continue;
            plantar(x, z);
        }

        // árvores isoladas no campo aberto: grupos de 1 a 3, mais raros conforme a mata vai chegando
        const grupos = Math.max(0, pArvore.arvoresIsoladas ?? 0) * (tam * tam) / 1e6;
        const rngIsoladas = new Mt19937(sementeChunk(this.seed, cx, cz, 0x150a));
        const nGrupos = Math.floor(grupos) + (uniformReal(rngIsoladas, 0, 1) < grupos - Math.floor(grupos) ? 1 : 0);
        for (let g = 0; g < nGrupos; ++g) {
            const gx = x0 + uniformReal(rngIsoladas, 0, tam), gz = z0 + uniformReal(rngIsoladas, 0, tam);
            const n = 1 + Math.floor(uniformReal(rngIsoladas, 0, 3));
            const campo = 1 - this.fatorRegiao(gx, gz);
            if (uniformReal(rngIsoladas, 0, 1) > campo) continue;
            for (let k = 0; k < n; ++k) {
                const ang = uniformReal(rngIsoladas, 0, Math.PI * 2), r = k === 0 ? 0 : uniformReal(rngIsoladas, 3, 7);
                const x = gx + Math.cos(ang) * r, z = gz + Math.sin(ang) * r;
                // o grupo fica dentro do chunk (o vizinho não sabe dele), longe da pista e só onde a paleta aceita árvore
                if (x < x0 || x >= x0 + tam || z < z0 || z >= z0 + tam) continue;
                // a paleta deixa um resto de árvore na savana e na beira do deserto (~10%), que a mata quase não aproveita;
                // ao quadrado, o grupo isolado também some ali
                const veg = vegEm(x, z);
                if (veg < 0.3 || uniformReal(rngIsoladas, 0, 1) > veg * veg) continue;
                if (estrada && estrada.distanciaEixo(x, z) < distMinimaPista) continue;
                if (Math.abs(x) < 3 && Math.abs(z) < 3) continue;
                plantar(x, z);
            }
        }

        this.versao++;
        this.chunks.set(chave, {
            x: x0 + tam * 0.5, z: z0 + tam * 0.5, raio: tam * 0.7072, n: count,
            posicoes: new Float32Array(pos), matrizes: new Float32Array(mats), escalas: new Float32Array(esc),
            codigos: biomas ? new Float32Array(cods) : null,
        });
        this.quantidade += count;
    }

    /**
     * Distribui as árvores visíveis nos 4 lotes de LOD.
     * `lotes[k]` é um Float32Array de capacidade >= quantidade*16; devolve a contagem de cada lote.
     */
    selecionar(pontoRef: { x: number; y: number; z: number }, isShadowPass: boolean, lotes: Float32Array[]): number[] {
        const contagem = [0, 0, 0, 0];
        // árvores que entram no mapa de sombra: até um pouco além da diagonal da caixa da sombra
        const raioSombra = Math.max(135, (this.config.opcoes.alcanceSombra ?? 60) * 1.5);
        const raioSombraSq = raioSombra * raioSombra;
        const limites = this.limitesLOD();
        const raioVisaoSq = limites.max;
        const alcance = Math.sqrt(isShadowPass ? raioSombraSq : raioVisaoSq);
        for (const d of this.chunks.values()) {
            // chunk inteiro fora do alcance: nem olha as árvores dele
            const cdx = d.x - pontoRef.x, cdz = d.z - pontoRef.z, lim = alcance + d.raio;
            if (cdx * cdx + cdz * cdz > lim * lim) continue;

            const P = d.posicoes, M = d.matrizes, C = this.config.opcoes.estiloPS2 ? d.codigos : null;
            for (let i = 0; i < d.n; ++i) {
                const dx = P[i * 3] - pontoRef.x, dy = P[i * 3 + 1] - pontoRef.y, dz = P[i * 3 + 2] - pontoRef.z;
                const distSq = dx * dx + dy * dy + dz * dz;
                if (isShadowPass && distSq > raioSombraSq) continue;
                if (!isShadowPass && distSq > raioVisaoSq) continue;
                const k = this.calcularLOD(distSq, limites);
                const lote = lotes[k], o = contagem[k] * 16, m = i * 16;   // cópia à mão: subarray criaria um objeto por árvore
                for (let j = 0; j < 16; ++j) lote[o + j] = M[m + j];
                if (C) lote[o + 3] = C[i];
                contagem[k]++;
            }
        }
        return contagem;
    }
}