// Biomas.ts — regiões de bioma do estilo retro.
//
// O mapa é dividido em células de `tamanho` metros; cada célula tem um ponto sorteado e um bioma sorteado da lista da
// config (pela `chance` de cada um). Cada lugar do mundo pertence ao ponto mais próximo (regiões de Voronoi), com as
// coordenadas entortadas por um ruído, para as divisas não saírem retas. Perto da divisa entre dois biomas diferentes
// os dois se misturam numa faixa de `transicao` metros; fora dela o bioma é puro.
//
// Cada bioma diz a cor do chão, quanto de árvore e de grama ele tem, quantas das árvores são pinheiros, a tinta da
// copa e a superfície do chão (grama, terra de outono ou areia). Para criar um bioma novo, é só somar uma entrada em
// GAME_CONFIG.biomas.lista (e, se quiser, a seção dele no painel, em painelCampos.ts).

import { GAME_CONFIG } from '@/core/config';
import { PerlinNoise2D } from './Ruido';

export type SuperficieBioma = 'grama' | 'outono' | 'deserto' | 'neve';

export interface BiomaDef {
    nome: string;
    /** peso no sorteio das regiões (0 = nunca aparece) */
    chance: number;
    /** cor do chão (cor do vértice do estilo retro; a luz e a textura entram por cima) */
    cor: number[];
    /** quanto de árvore: 1 = a mata normal, 0 = nenhuma, acima de 1 = mais fechada */
    arvores: number;
    /** fração das árvores que são pinheiros (o resto é a árvore de copa larga) */
    pinheiros: number;
    /** tinta da copa larga: [r, g, b, quanto]. Com `quanto` = 1 a copa vira o claro/escuro dela vezes a cor (folhas de
     *  outono). Os pinheiros não mudam de cor */
    tinta: number[];
    /** quanto de grama: 1 = cheia e alta, 0 = nada (a grama em camadas fica baixa e rala, como dentro da mata) */
    grama: number;
    superficie: SuperficieBioma;
    /** quantidade de moitas: 1 = o normal da config, 0 = nenhuma, acima de 1 = mais */
    moitas?: number;
    /** neve nas copas (todas as árvores, pinheiros também): 0 = nada, 1 = copa bem branca nas partes claras */
    neveCopa?: number;
}

/** bioma em um ponto: índices na lista e o peso do segundo (0 = só o primeiro; 0,5 = na divisa) */
export interface MisturaBioma { a: number; b: number; t: number }

/** valores do bioma já misturados num ponto */
export interface ValoresBioma {
    cor: [number, number, number];
    arvores: number; grama: number; pinheiros: number;
    moitas: number;
    /** pesos 0..1 da superfície do chão */
    outono: number; deserto: number; neve: number;
}

const suave = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** hash inteiro 3D -> [0, 1) */
function hash3(a: number, b: number, c: number): number {
    let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1440662683)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

export class MapaBiomas {
    private seed = 1;
    private perlin = new PerlinNoise2D(1);
    private px = new Float64Array(25);
    private pz = new Float64Array(25);
    private pb = new Int32Array(25);

    constructor(private config = GAME_CONFIG) { }

    definirSeed(seed: number) {
        this.seed = (seed >>> 0) || 1;
        this.perlin = new PerlinNoise2D(((this.seed ^ 0x2b10b1) >>> 0) || 1);
    }

    get lista(): BiomaDef[] { return (this.config.biomas?.lista ?? []) as BiomaDef[]; }

    /** as regiões valem só no estilo retro, com a paleta e os biomas ligados e algum bioma com chance */
    get ativo(): boolean {
        const b = this.config.biomas;
        return !!(this.config.opcoes.estiloPS2 && this.config.terreno.paleta.ativa && b?.ligado && this.lista.some((x) => x.chance > 0));
    }

    /** bioma sorteado para a célula (i, j) */
    private biomaCelula(i: number, j: number): number {
        const l = this.lista;
        let soma = 0;
        for (const b of l) soma += Math.max(0, b.chance);
        let u = hash3(i, j, this.seed) * soma;
        for (let k = 0; k < l.length; ++k) {
            u -= Math.max(0, l[k].chance);
            if (u < 0) return k;
        }
        return Math.max(0, l.length - 1);
    }

    /** qual bioma (e quanto do vizinho) há em (x, z) */
    em(x: number, z: number, out: MisturaBioma): MisturaBioma {
        const cfg = this.config.biomas;
        const T = Math.max(200, cfg.tamanho);
        // divisas onduladas: as coordenadas são entortadas por um ruído do tamanho de meia região
        const f = 2 / T, w = 0.35 * T;
        const xw = x + (this.perlin.noise(x * f + 31.7, z * f + 11.3) - 0.5) * 2 * w;
        const zw = z + (this.perlin.noise(x * f + 71.1, z * f + 53.9) - 0.5) * 2 * w;
        const ci = Math.floor(xw / T), cj = Math.floor(zw / T);

        // o ponto mais próximo (região) e, entre os de bioma diferente, o mais próximo da divisa
        let d1 = Infinity, a = 0, ax = 0, az = 0;
        const px = this.px, pz = this.pz, pb = this.pb;
        let n = 0;
        for (let dj = -2; dj <= 2; ++dj) for (let di = -2; di <= 2; ++di) {
            const i = ci + di, j = cj + dj;
            const qx = (i + 0.15 + 0.7 * hash3(i, j, this.seed + 101)) * T;
            const qz = (j + 0.15 + 0.7 * hash3(i, j, this.seed + 202)) * T;
            const b = this.biomaCelula(i, j);
            px[n] = qx; pz[n] = qz; pb[n] = b; n++;
            const d = (qx - xw) ** 2 + (qz - zw) ** 2;
            if (d < d1) { d1 = d; a = b; ax = qx; az = qz; }
        }
        let borda = Infinity, b = a;
        for (let k = 0; k < n; ++k) {
            if (pb[k] === a) continue;
            // distância do ponto à mediatriz entre o ponto da região e este
            const dx = px[k] - ax, dz = pz[k] - az, l = Math.hypot(dx, dz);
            if (l < 1e-6) continue;
            const db = ((px[k] - xw) ** 2 + (pz[k] - zw) ** 2 - d1) / (2 * l);
            if (db < borda) { borda = db; b = pb[k]; }
        }
        out.a = a; out.b = b;
        const meia = Math.max(1, cfg.transicao) * 0.5;
        out.t = b === a ? 0 : 0.5 * (1 - suave(0, meia, borda));
        return out;
    }

    /** valores do bioma misturados em (x, z) */
    valores(m: MisturaBioma, out: ValoresBioma): ValoresBioma {
        const l = this.lista, A = l[m.a], B = l[m.b] ?? A, t = m.t, s = 1 - t;
        for (let c = 0; c < 3; ++c) out.cor[c] = A.cor[c] * s + B.cor[c] * t;
        out.arvores = A.arvores * s + B.arvores * t;
        out.grama = A.grama * s + B.grama * t;
        out.pinheiros = A.pinheiros * s + B.pinheiros * t;
        out.outono = (A.superficie === 'outono' ? s : 0) + (B.superficie === 'outono' ? t : 0);
        out.deserto = (A.superficie === 'deserto' ? s : 0) + (B.superficie === 'deserto' ? t : 0);
        out.neve = (A.superficie === 'neve' ? s : 0) + (B.superficie === 'neve' ? t : 0);
        out.moitas = (A.moitas ?? 1) * s + (B.moitas ?? 1) * t;
        return out;
    }
}

export const novaMistura = (): MisturaBioma => ({ a: 0, b: 0, t: 0 });
export const novosValores = (): ValoresBioma => ({ cor: [0, 0, 0], arvores: 1, grama: 1, pinheiros: 0, moitas: 1, outono: 0, deserto: 0, neve: 0 });
