// Qualidade.ts — predefinições de qualidade gráfica e o modo automático.
//
// Cada nível escreve alguns campos do config que pesam na placa de vídeo: a resolução e a área da sombra, as camadas e o
// alcance da grama em camadas, e até onde a grama alta e as moitas são desenhadas. São campos lidos a cada quadro, então
// trocar de nível não refaz terreno nem vegetação.
//
// No modo automático o jogo começa em "alta" e mede, em janelas de ~2 s, quanto tempo o quadro custa (o maior entre o
// tempo do JavaScript e o da placa de vídeo, quando o navegador deixa medir). Se não segura 60 fps, desce um nível;
// se sobra bastante folga por um tempo, sobe. Depois de descer de um nível, demora para tentar ele de novo.

import type { GAME_CONFIG } from './config';

type Config = typeof GAME_CONFIG;

export const ROTULOS_QUALIDADE = ['auto', 'baixa', 'media', 'alta', 'ultra'] as const;

interface Predefinicao {
    qualidadeSombra: number;     // 1 = 1024, 2 = 2048, 3 = 4096
    alcanceSombra: number;       // m
    camadas: number;             // grama em camadas
    alcanceGrama: number;        // m
    alcanceGramaAlta: number;    // m
    alcanceMoitas: number;       // m
}

const PREDEFINICOES: Record<number, Predefinicao> = {
    1: { qualidadeSombra: 1, alcanceSombra: 150, camadas: 8, alcanceGrama: 80, alcanceGramaAlta: 60, alcanceMoitas: 120 },
    2: { qualidadeSombra: 2, alcanceSombra: 220, camadas: 16, alcanceGrama: 150, alcanceGramaAlta: 100, alcanceMoitas: 200 },
    3: { qualidadeSombra: 2, alcanceSombra: 300, camadas: 24, alcanceGrama: 250, alcanceGramaAlta: 150, alcanceMoitas: 300 },
    4: { qualidadeSombra: 3, alcanceSombra: 300, camadas: 32, alcanceGrama: 250, alcanceGramaAlta: 150, alcanceMoitas: 300 },
};

/** escreve os campos do nível (1 a 4) em `cfg` (e em `espelho`, a cópia usada para saber o que o painel mudou) */
export function aplicarNivelQualidade(nivel: number, cfg: Config, espelho?: Config) {
    const p = PREDEFINICOES[Math.max(1, Math.min(4, Math.round(nivel)))];
    for (const c of espelho ? [cfg, espelho] : [cfg]) {
        c.opcoes.qualidadeSombra = p.qualidadeSombra;
        c.opcoes.alcanceSombra = p.alcanceSombra;
        c.grama.camadas.camadas = p.camadas;
        c.grama.camadas.alcance = p.alcanceGrama;
        c.grama.gramaAlta.alcance = p.alcanceGramaAlta;
        c.grama.moitas.alcance = p.alcanceMoitas;
    }
}

const ALVO_MS = 1000 / 60;
const JANELA_S = 2;              // s de medidas por avaliação
const ESPERA_APOS_MUDAR_S = 3;   // s ignorados depois de trocar (a placa leva um tempo para refletir)
const FOLGA_PARA_SUBIR_S = 6;    // s seguidos com folga antes de subir
const BLOQUEIO_S = 45;           // s sem voltar a um nível que não aguentou

export class ControleQualidade {
    /** nível em uso no modo automático (1 a 4) */
    nivel = 3;

    private cargas: number[] = [];
    private quadros: number[] = [];
    private inicioJanela = -1;
    private ignorarAte = 0;
    private folgaDesde = -1;
    private readonly bloqueadoAte = new Map<number, number>();

    reiniciar(agoraS: number, nivel = 3) {
        this.nivel = nivel;
        this.cargas = []; this.quadros = [];
        this.inicioJanela = -1; this.folgaDesde = -1;
        this.ignorarAte = agoraS + ESPERA_APOS_MUDAR_S;
        this.bloqueadoAte.clear();
    }

    /**
     * Um quadro: `cargaMs` é o custo dele (JS ou placa, o maior), `quadroMs` o intervalo real desde o anterior. Devolve o
     * novo nível quando é hora de trocar, ou null. `pesado` = quadro com reconstrução de terreno ou vegetação (não conta).
     */
    atualizar(agoraS: number, cargaMs: number, quadroMs: number, pesado: boolean): number | null {
        if (pesado || agoraS < this.ignorarAte || !(quadroMs > 0) || quadroMs > 250) return null;
        if (this.inicioJanela < 0) this.inicioJanela = agoraS;
        this.cargas.push(cargaMs); this.quadros.push(quadroMs);
        if (agoraS - this.inicioJanela < JANELA_S) return null;

        const carga = percentil(this.cargas, 0.75);
        const quadro = percentil(this.quadros, 0.5);
        this.cargas = []; this.quadros = []; this.inicioJanela = agoraS;

        // pesado demais: os quadros passam de 60 fps, ou o custo já encosta no limite
        if (this.nivel > 1 && (quadro > ALVO_MS * 1.08 || carga > ALVO_MS * 0.92)) {
            this.bloqueadoAte.set(this.nivel, agoraS + BLOQUEIO_S);
            return this.trocar(this.nivel - 1, agoraS);
        }
        // folga: o custo cabe com sobra num quadro de 60 fps
        if (this.nivel < 4 && carga < ALVO_MS * 0.55 && quadro <= ALVO_MS * 1.05) {
            if (this.folgaDesde < 0) this.folgaDesde = agoraS;
            const livre = (this.bloqueadoAte.get(this.nivel + 1) ?? 0) <= agoraS;
            if (livre && agoraS - this.folgaDesde >= FOLGA_PARA_SUBIR_S) return this.trocar(this.nivel + 1, agoraS);
        } else {
            this.folgaDesde = -1;
        }
        return null;
    }

    private trocar(n: number, agoraS: number) {
        this.nivel = n;
        this.folgaDesde = -1;
        this.ignorarAte = agoraS + ESPERA_APOS_MUDAR_S;
        return n;
    }
}

function percentil(v: number[], p: number) {
    const o = [...v].sort((a, b) => a - b);
    return o[Math.min(o.length - 1, Math.floor(o.length * p))] ?? 0;
}
