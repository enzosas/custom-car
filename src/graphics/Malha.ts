// Malha.ts - formato de malha usado em todo o projeto + conversão para THREE.BufferGeometry.
import * as THREE from 'three';

/** `superficie` (opcional, só no terreno): 1 em cada vértice de asfalto, 0 no resto; vira o atributo aAsfalto do estilo PS2 */
/** `uvs` (opcional, 2 por vértice): usados pelos cartões de árvore do estilo PS2 */
export type Malha = { positions: Float32Array; colors: Float32Array; indices: Uint32Array; superficie?: Float32Array; borda?: Float32Array; uvs?: Float32Array; colorsPS2?: Float32Array; sup?: Float32Array };

/**
 * Divide cada triângulo numa grade de triângulos menores (lados de no máximo `tamanho` metros, até 32 divisões por
 * lado). A forma e as cores não mudam; serve para o carro vermelho ter vértices onde os amassados possam deformar.
 * Só posição e cor (sem uv/atributos do terreno); os vértices não são compartilhados entre os triângulos originais.
 */
export function subdividirMalha(m: Malha, tamanho: number): Malha {
    const P = m.positions, C = m.colors, I = m.indices;
    const pos: number[] = [], cor: number[] = [], idx: number[] = [];
    const v = (k: number, o: number, arr: Float32Array) => arr[k * 3 + o];
    for (let t = 0; t < I.length; t += 3) {
        const a = I[t], b = I[t + 1], c = I[t + 2];
        const comp = (i: number, j: number) => Math.hypot(v(i, 0, P) - v(j, 0, P), v(i, 1, P) - v(j, 1, P), v(i, 2, P) - v(j, 2, P));
        const N = Math.max(1, Math.min(32, Math.ceil(Math.max(comp(a, b), comp(b, c), comp(c, a)) / Math.max(0.01, tamanho))));
        const base = pos.length / 3;
        // vértices da grade: P(i, j) = a + (b - a) i/N + (c - a) j/N, com i + j <= N
        const linha: number[] = [];
        for (let i = 0; i <= N; ++i) {
            linha.push(pos.length / 3 - base);
            for (let j = 0; j <= N - i; ++j) {
                const u = i / N, w = j / N, s = 1 - u - w;
                for (let o = 0; o < 3; ++o) {
                    pos.push(s * v(a, o, P) + u * v(b, o, P) + w * v(c, o, P));
                    cor.push(s * v(a, o, C) + u * v(b, o, C) + w * v(c, o, C));
                }
            }
        }
        const id = (i: number, j: number) => base + linha[i] + j;
        for (let i = 0; i < N; ++i) {
            for (let j = 0; j < N - i; ++j) {
                idx.push(id(i, j), id(i + 1, j), id(i, j + 1));
                if (j < N - i - 1) idx.push(id(i + 1, j), id(i + 1, j + 1), id(i, j + 1));
            }
        }
    }
    return { positions: new Float32Array(pos), colors: new Float32Array(cor), indices: new Uint32Array(idx) };
}

export function geometriaDe(m: Malha): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    g.setAttribute('color', new THREE.BufferAttribute(m.colors, 3));
    if (m.uvs) g.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
    g.setIndex(new THREE.BufferAttribute(m.indices, 1));
    return g;
}
