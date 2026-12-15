// Moitas.ts — moitas do estilo retro: cartões em cruz com a foto public/texturas/moita.png, espalhadas em grupos
// sobre a grama. A cor de cada moita é a do terreno sob ela (como os tufos de grama), e o shader usa a foto só como
// detalhe em volta dessa cor: a moita fica no mesmo tom da grama do bioma (ver fragmentMoita em shaders.ts).

import { GAME_CONFIG, larguraPista } from '@/core/config';
import { amostrarGrade, type Terreno, type AtributosChunk } from './Terreno';
import type { Estrada } from './Estrada';
import { Mt19937, uniformReal } from '@/core/Random';
import { sementeChunk } from './Ruido';
import { Mat4, Y_AXIS, type V3, radians } from '@/graphics/Mat4';

/** camadas de cartões: cada uma tem a sua seção em config.grama */
export type TipoCartoes = 'moitas' | 'gramaAlta';

/**
 * `cartoes` cartões verticais cruzados em ângulos iguais (2 = cruz, 3 = estrela de 60°) com a base em y = 0,
 * largura = altura * aspecto. A normal de cada cartão vai no atributo `normal`: o shader apaga o cartão visto de quina.
 */
export function gerarGeometriaMoita(altura: number, aspecto: number, cartoes = 3) {
    const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
    const meia = altura * aspecto * 0.5;
    const n = Math.max(1, Math.min(8, Math.round(cartoes)));
    for (let k = 0; k < n; ++k) {
        const a = radians(k * 180 / n), c = Math.cos(a), s = Math.sin(a);
        const b = pos.length / 3;
        for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
            const x = (u * 2 - 1) * meia;
            pos.push(x * c, v * altura, x * s);
            nor.push(-s, 0, c);
            uv.push(u, v);
        }
        idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    return { positions: new Float32Array(pos), normals: new Float32Array(nor), uvs: new Float32Array(uv), indices: new Uint32Array(idx) };
}

interface DadosChunk {
    x: number; z: number;
    raio: number;
    n: number;
    posicoes: Float32Array;
    matrizes: Float32Array;
    cores: Float32Array;     // RGB do terreno sob cada moita
}

export class Moitas {
    quantidade = 0;
    private chunks = new Map<string, DadosChunk>();
    private seed = 1;

    constructor(private readonly tipo: TipoCartoes, private readonly sal: number, private config = GAME_CONFIG) { }

    definirSeed(seed: number) { this.seed = seed >>> 0; this.limpar(); }

    limpar() { this.chunks.clear(); this.quantidade = 0; this.versao++; }

    /** muda sempre que um chunk entra ou sai (a seleção guardada deixa de valer) */
    versao = 0;

    remover(chave: string) {
        const d = this.chunks.get(chave);
        if (!d) return;
        this.quantidade -= d.n;
        this.chunks.delete(chave);
        this.versao++;
    }

    /** grupos de 1 a `porGrupo` cartões; `quantidade` é o número de cartões por km² onde a paleta aceita vegetação */
    adicionarChunk(chave: string, cx: number, cz: number, tam: number, terreno: Terreno, estrada?: Estrada, at?: AtributosChunk) {
        this.remover(chave);
        const cfg = this.config.grama[this.tipo];
        const x0 = cx * tam, z0 = cz * tam;
        const rng = new Mt19937(sementeChunk(this.seed, cx, cz, this.sal));
        const porGrupo = Math.max(1, Math.round(cfg.porGrupo));
        const grupos = Math.round(Math.max(0, cfg.quantidade) * (tam * tam) / 1e6 / ((1 + porGrupo) / 2));
        const distMinima = larguraPista(this.config.estrada.estrada) * 0.5 + cfg.distanciaEstrada;
        const esp = at ? tam / at.celulas : 1;

        const pos: number[] = [], mats: number[] = [], cores: number[] = [];
        // regiões de bioma: cada bioma tem a sua quantidade de moitas (a grama alta segue só a grama da paleta)
        const biomas = this.tipo === 'moitas' && terreno.biomas.ativo ? terreno.biomas : null;
        const mistura = { a: 0, b: 0, t: 0 };
        const fatorMoitas = (x: number, z: number) => {
            if (!biomas) return 1;
            const m = biomas.em(x, z, mistura), l = biomas.lista;
            return (l[m.a]?.moitas ?? 1) * (1 - m.t) + (l[m.b]?.moitas ?? 1) * m.t;
        };
        let count = 0;
        for (let g = 0; g < grupos; ++g) {
            const gx = x0 + uniformReal(rng, 0, tam), gz = z0 + uniformReal(rng, 0, tam);
            const nGrupo = 1 + Math.floor(uniformReal(rng, 0, porGrupo));
            for (let k = 0; k < nGrupo; ++k) {
                const ang = uniformReal(rng, 0, 2 * Math.PI), r = k === 0 ? 0 : uniformReal(rng, 0.8, 2.2) * cfg.altura;
                const x = gx + Math.cos(ang) * r, z = gz + Math.sin(ang) * r;
                const esc = uniformReal(rng, 0.7, 1.3), rotY = uniformReal(rng, 0, 360), sorteio = uniformReal(rng, 0, 1);
                if (x < x0 || x >= x0 + tam || z < z0 || z >= z0 + tam) continue;   // cada chunk só planta dentro dele
                if (Math.abs(x) < 4 && Math.abs(z) < 4) continue;                    // largada do carro
                if (estrada && estrada.distanciaEixo(x, z) < distMinima) continue;
                if (at) {
                    // só onde a paleta põe vegetação (nada em areia, rocha e neve)
                    const veg = amostrarGrade(at.veg, 2, 1, at.celulas, esp, cx, cz, x, z);
                    if (veg < 0.3) continue;
                    if (sorteio > veg * fatorMoitas(x, z)) continue;
                    // a cor da paleta do estilo retro (as moitas só existem nele): a mesma que o chão desenha ali
                    cores.push(amostrarGrade(at.corPS2, 3, 0, at.celulas, esp, cx, cz, x, z),
                        amostrarGrade(at.corPS2, 3, 1, at.celulas, esp, cx, cz, x, z),
                        amostrarGrade(at.corPS2, 3, 2, at.celulas, esp, cx, cz, x, z));
                } else {
                    cores.push(0.34, 0.7, 0.3);
                }
                const y = terreno.obterAlturaMundo(x, z) - 0.1;   // afunda um pouco: a base não fica flutuando em encosta
                pos.push(x, y, z);
                const m = new Mat4().translate({ x, y, z }).rotate(radians(rotY), Y_AXIS).scale({ x: esc, y: esc, z: esc });
                mats.push(...m.m);
                count++;
            }
        }

        this.versao++;
        this.chunks.set(chave, {
            x: x0 + tam * 0.5, z: z0 + tam * 0.5, raio: tam * 0.7072, n: count,
            posicoes: new Float32Array(pos), matrizes: new Float32Array(mats), cores: new Float32Array(cores),
        });
        this.quantidade += count;
    }

    /** copia para `lote` as moitas a até `alcance` metros de `pontoRef`; devolve quantas */
    selecionar(pontoRef: V3, alcance: number, lote: Float32Array, loteCor: Float32Array): number {
        const raioSq = alcance * alcance;
        const cap = Math.floor(lote.length / 16);
        let n = 0;
        for (const d of this.chunks.values()) {
            const cdx = d.x - pontoRef.x, cdz = d.z - pontoRef.z, lim = alcance + d.raio;
            if (cdx * cdx + cdz * cdz > lim * lim) continue;
            const P = d.posicoes, M = d.matrizes, K = d.cores;
            for (let i = 0; i < d.n && n < cap; ++i) {
                const dx = P[i * 3] - pontoRef.x, dz = P[i * 3 + 2] - pontoRef.z;
                if (dx * dx + dz * dz > raioSq) continue;
                const o = n * 16, m = i * 16;
                for (let j = 0; j < 16; ++j) lote[o + j] = M[m + j];
                loteCor[n * 3] = K[i * 3]; loteCor[n * 3 + 1] = K[i * 3 + 1]; loteCor[n * 3 + 2] = K[i * 3 + 2];
                n++;
            }
        }
        return n;
    }
}
