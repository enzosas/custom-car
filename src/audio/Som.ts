// Som.ts — sons do jogo, todos sintetizados com Web Audio (nenhum arquivo de áudio):
//  - motor: um laço de explosões gerado na hora (cada explosão é um estouro de ruído com a ressonância do escapamento,
//    com força e tempo um pouco irregulares, como um motor de 4 cilindros), tocado mais rápido ou mais devagar conforme
//    o giro. Dois laços: com carga (acelerando, mais forte e áspero) e aliviado; o giro sobe e cai com as marchas
//    (simuladas pela velocidade) e o filtro abre ao acelerar;
//  - pneus cantando: ruído em duas faixas largas que oscilam um pouco, no drift sobre o asfalto;
//  - rodando fora do asfalto: ruído grave (cascalho, terra);
//  - vento: ruído filtrado que cresce com a velocidade;
//  - batidas: um estouro de ruído com um baque grave, pela força da batida;
//  - grilos: à noite, um laço gerado na hora com dois grilos em alturas diferentes.
// O navegador só deixa tocar som depois de um clique ou tecla: o contexto nasce no primeiro gesto do jogador.
import { GAME_CONFIG } from '@/core/config';

/** marchas simuladas: fração da velocidade máxima em que cada marcha termina */
const MARCHAS = [0.16, 0.32, 0.5, 0.7, 1.0];
/** Hz: explosões por segundo gravadas no laço do motor (o playbackRate leva ao giro do momento) */
const EXPLOSOES_LACO = 60;
/** Hz: explosões por segundo em marcha lenta e no limite */
const FREQ_LENTA = 30, FREQ_MAXIMA = 135;
/** s: constante de tempo das mudanças de volume e de altura (sem estalos) */
const SUAVE = 0.05;

export interface EstadoSom {
    velocidade: number;        // m/s, para a frente (negativa em ré)
    velocidadeMax: number;     // m/s
    acelerador: number;        // -1..1
    drift: number;             // 0..1: o quanto os pneus estão escorregando
    noAsfalto: boolean;
    noAr: boolean;
    batida: number;            // m/s: a batida mais forte desde o último frame (0 = nenhuma)
    noite: number;             // 0 = dia, 1 = noite fechada
}

function bufferRuido(ctx: AudioContext, segundos: number): AudioBuffer {
    const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * segundos), ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; ++i) d[i] = Math.random() * 2 - 1;
    return b;
}

/**
 * Laço de 1 s do motor com EXPLOSOES_LACO explosões. Cada explosão: um estouro de ruído que decai em poucos ms mais a
 * ressonância grave do escapamento (duas senoides amortecidas), com força e tempo variando um pouco e o padrão de um
 * motor de 4 cilindros (um cilindro mais fraco, outro mais forte). Com carga o estouro é mais forte e mais áspero.
 */
export function bufferMotor(ctx: AudioContext, carga: boolean): AudioBuffer {
    const sr = ctx.sampleRate, n = sr;            // 1 s
    const b = ctx.createBuffer(1, n, sr);
    const d = b.getChannelData(0);
    const padrao = [1.0, 0.82, 0.95, 0.74];
    const dur = Math.floor(sr * 0.03);
    const ruidoAmp = carga ? 0.22 : 0.08, tauRuido = carga ? 0.003 : 0.002, tauRes = carga ? 0.014 : 0.011;
    const f1 = 95 + 10 * Math.random(), f2 = 230 + 20 * Math.random();
    for (let k = 0; k < EXPLOSOES_LACO; ++k) {
        const ini = Math.floor((k / EXPLOSOES_LACO + (Math.random() - 0.5) * 0.0015) * sr);
        const amp = padrao[k % 4] * (0.85 + 0.3 * Math.random());
        const fase = Math.random() * 6.28;
        for (let i = 0; i < dur; ++i) {
            const t = i / sr;
            const v = ruidoAmp * (Math.random() * 2 - 1) * Math.exp(-t / tauRuido)
                + Math.exp(-t / tauRes) * (Math.sin(2 * Math.PI * f1 * t + fase) + 0.5 * Math.sin(2 * Math.PI * f2 * t));
            d[(ini + i + n) % n] += amp * v;       // o laço fecha sem emenda
        }
    }
    // passa-baixa de um polo (tira o chiado digital) e normaliza
    let y = 0, max = 1e-6;
    const a = Math.exp(-2 * Math.PI * (carga ? 900 : 700) / sr);
    for (let pass = 0; pass < 2; ++pass) for (let i = 0; i < n; ++i) { y = (1 - a) * d[i] + a * y; if (pass === 1) d[i] = y; }
    for (let i = 0; i < n; ++i) max = Math.max(max, Math.abs(d[i]));
    for (let i = 0; i < n; ++i) d[i] /= max;
    return b;
}

/** laço de 4 s com dois grilos: grupos de 3 cricris curtos em alturas diferentes, com pausas irregulares */
function bufferGrilos(ctx: AudioContext): AudioBuffer {
    const sr = ctx.sampleRate, n = Math.floor(sr * 4);
    const b = ctx.createBuffer(1, n, sr);
    const d = b.getChannelData(0);
    const grilos = [{ f: 4400, t0: 0.05, periodo: 0.62, amp: 0.5 }, { f: 5100, t0: 0.31, periodo: 0.83, amp: 0.3 }];
    for (const g of grilos) {
        for (let t = g.t0; t < 3.9; t += g.periodo * (0.85 + 0.3 * Math.random())) {
            if (Math.random() < 0.2) continue;                     // às vezes o grilo fica quieto
            for (let k = 0; k < 3; ++k) {
                const ini = Math.floor((t + k * 0.045) * sr), dur = Math.floor(0.022 * sr);
                for (let i = 0; i < dur && ini + i < n; ++i) {
                    const env = Math.sin(Math.PI * i / dur);
                    d[ini + i] += g.amp * env * Math.sin(2 * Math.PI * g.f * i / sr);
                }
            }
        }
    }
    return b;
}

export class Som {
    private ctx: AudioContext | null = null;
    private mestre!: GainNode;
    private motorFontes: AudioBufferSourceNode[] = [];
    private motorCarga!: GainNode;
    private motorAlivio!: GainNode;
    private pneuFiltros: BiquadFilterNode[] = [];
    private motorFiltro!: BiquadFilterNode;
    private motorGanho!: GainNode;
    private pneuGanho!: GainNode;
    private terraGanho!: GainNode;
    private ventoGanho!: GainNode;
    private ventoFiltro!: BiquadFilterNode;
    private grilosGanho!: GainNode;
    private ruido!: AudioBuffer;
    private giro = 0.2;           // 0..1, suavizado
    private readonly iniciarNoGesto = () => this.iniciar();
    /** guia escondida (ou janela minimizada): o jogo para de atualizar, então o som pausa junto */
    private readonly aoMudarVisibilidade = () => {
        if (!this.ctx) return;
        if (document.hidden) void this.ctx.suspend();
        else void this.ctx.resume();
    };

    constructor(private readonly config = GAME_CONFIG) {
        window.addEventListener('pointerdown', this.iniciarNoGesto);
        window.addEventListener('keydown', this.iniciarNoGesto);
        document.addEventListener('visibilitychange', this.aoMudarVisibilidade);
    }

    private iniciar() {
        if (this.ctx) { if (this.ctx.state === 'suspended' && !document.hidden) void this.ctx.resume(); return; }
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return;
        const ctx = this.ctx = new Ctx();
        this.ruido = bufferRuido(ctx, 2);
        this.mestre = ctx.createGain();
        this.mestre.gain.value = 0;
        this.mestre.connect(ctx.destination);

        const ruidoEmLaco = () => {
            const s = ctx.createBufferSource();
            s.buffer = this.ruido; s.loop = true;
            s.start(0, Math.random() * 2);
            return s;
        };

        // motor: dois laços de explosões (com carga e aliviado), sempre no mesmo giro
        this.motorFiltro = ctx.createBiquadFilter(); this.motorFiltro.type = 'lowpass'; this.motorFiltro.Q.value = 0.5;
        this.motorGanho = ctx.createGain(); this.motorGanho.gain.value = 0;
        this.motorCarga = ctx.createGain(); this.motorCarga.gain.value = 0;
        this.motorAlivio = ctx.createGain(); this.motorAlivio.gain.value = 1;
        for (const [carga, destino] of [[true, this.motorCarga], [false, this.motorAlivio]] as const) {
            const f = ctx.createBufferSource();
            f.buffer = bufferMotor(ctx, carga); f.loop = true;
            f.connect(destino).connect(this.motorFiltro);
            f.start();
            this.motorFontes.push(f);
        }
        this.motorFiltro.connect(this.motorGanho).connect(this.mestre);

        // pneus cantando: duas faixas largas de ruído (a altura oscila um pouco em atualizar)
        this.pneuGanho = ctx.createGain(); this.pneuGanho.gain.value = 0;
        for (const [f, q] of [[950, 3], [1600, 4]]) {
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q;
            ruidoEmLaco().connect(bp).connect(this.pneuGanho);
            this.pneuFiltros.push(bp);
        }
        this.pneuGanho.connect(this.mestre);

        // fora do asfalto: ruído grave
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320;
        this.terraGanho = ctx.createGain(); this.terraGanho.gain.value = 0;
        ruidoEmLaco().connect(lp).connect(this.terraGanho).connect(this.mestre);

        // vento
        this.ventoFiltro = ctx.createBiquadFilter(); this.ventoFiltro.type = 'bandpass'; this.ventoFiltro.Q.value = 0.6;
        this.ventoGanho = ctx.createGain(); this.ventoGanho.gain.value = 0;
        ruidoEmLaco().connect(this.ventoFiltro).connect(this.ventoGanho).connect(this.mestre);

        // grilos
        const grilos = ctx.createBufferSource(); grilos.buffer = bufferGrilos(ctx); grilos.loop = true;
        this.grilosGanho = ctx.createGain(); this.grilosGanho.gain.value = 0;
        grilos.connect(this.grilosGanho).connect(this.mestre);
        grilos.start();
    }

    private alvo(p: AudioParam, v: number, tempo = SUAVE) {
        p.setTargetAtTime(v, this.ctx!.currentTime, tempo);
    }

    /** estouro de ruído com baque grave, pela força da batida (m/s) */
    private batida(vel: number) {
        // batida de carro: um baque grave e longo (a lataria e o chassi), um estrondo abafado por cima e, nas batidas
        // fortes, pedaços chacoalhando logo depois. O ataque tem alguns milissegundos: sem o estalo seco de um tapa
        const ctx = this.ctx!, t = ctx.currentTime;
        const forca = Math.min(1, vel / 15);
        const env = (g: GainNode, pico: number, ataque: number, fim: number) => {
            g.gain.setValueAtTime(0.0001, t);
            g.gain.linearRampToValueAtTime(pico, t + ataque);
            g.gain.exponentialRampToValueAtTime(0.0001, t + fim);
        };
        // baque: seno que desce de 70 para 28 Hz
        const o = ctx.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(28, t + 0.5);
        const go = ctx.createGain(); env(go, 1.4 * forca, 0.008, 0.6 + 0.3 * forca);
        o.connect(go).connect(this.mestre);
        o.start(t); o.stop(t + 1);
        // estrondo abafado: ruído grave, com o filtro fechando
        const s1 = ctx.createBufferSource(); s1.buffer = this.ruido;
        const f1 = ctx.createBiquadFilter(); f1.type = 'lowpass'; f1.Q.value = 0.8;
        f1.frequency.setValueAtTime(500 + 900 * forca, t); f1.frequency.exponentialRampToValueAtTime(120, t + 0.6);
        const g1 = ctx.createGain(); env(g1, 1.0 * forca, 0.006, 0.5 + 0.4 * forca);
        s1.connect(f1).connect(g1).connect(this.mestre);
        s1.start(t, Math.random() * 1.0, 1.0);
        // lataria: um "clank" metálico curto e médio (faixa estreita, não o agudo do tapa)
        const s2 = ctx.createBufferSource(); s2.buffer = this.ruido;
        const f2 = ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = 420 + 200 * Math.random(); f2.Q.value = 6;
        const g2 = ctx.createGain(); env(g2, 1.2 * forca, 0.004, 0.25 + 0.2 * forca);
        s2.connect(f2).connect(g2).connect(this.mestre);
        s2.start(t, Math.random() * 1.0, 0.5);
        // pedaços chacoalhando (só nas batidas fortes)
        if (forca > 0.4) {
            for (let k = 0; k < 5; ++k) {
                const tk = t + 0.08 + k * (0.05 + 0.04 * Math.random());
                const s3 = ctx.createBufferSource(); s3.buffer = this.ruido;
                const f3 = ctx.createBiquadFilter(); f3.type = 'bandpass'; f3.frequency.value = 1200 + 1800 * Math.random(); f3.Q.value = 4;
                const g3 = ctx.createGain();
                g3.gain.setValueAtTime(0.0001, tk);
                g3.gain.linearRampToValueAtTime(0.12 * forca * (1 - k / 6), tk + 0.003);
                g3.gain.exponentialRampToValueAtTime(0.0001, tk + 0.06);
                s3.connect(f3).connect(g3).connect(this.mestre);
                s3.start(tk, Math.random() * 1.5, 0.1);
            }
        }
    }

    atualizar(dt: number, e: EstadoSom) {
        const ctx = this.ctx;
        if (!ctx) return;
        const c = this.config.som;
        this.alvo(this.mestre.gain, c.ligado ? Math.max(0, c.volume) : 0, 0.1);
        if (!c.ligado) return;

        // giro: dentro de cada marcha vai de 0.35 a 1; parado, a marcha lenta sobe com o acelerador
        const r = Math.min(1, Math.abs(e.velocidade) / Math.max(1, e.velocidadeMax));
        let giroAlvo: number;
        if (r < 0.03) giroAlvo = 0.15 + 0.45 * Math.max(0, e.acelerador);
        else {
            let lo = 0, i = 0;
            while (i < MARCHAS.length - 1 && r > MARCHAS[i]) { lo = MARCHAS[i]; ++i; }
            giroAlvo = 0.35 + 0.65 * (r - lo) / (MARCHAS[i] - lo);
        }
        if (e.noAr) giroAlvo = Math.min(1, giroAlvo + 0.25 * Math.max(0, e.acelerador));    // roda livre no ar
        this.giro += (giroAlvo - this.giro) * Math.min(1, dt * 10);
        const freq = FREQ_LENTA + (FREQ_MAXIMA - FREQ_LENTA) * this.giro;
        for (const f of this.motorFontes) this.alvo(f.playbackRate, freq / EXPLOSOES_LACO);
        // na velocidade máxima o motor só mantém a velocidade: menos carga (mais suave)
        const naMaxima = Math.min(1, Math.max(0, (r - 0.85) / 0.15));
        const carga = Math.max(0, e.acelerador) * (1 - 0.6 * naMaxima);
        this.alvo(this.motorCarga.gain, carga, 0.08);
        this.alvo(this.motorAlivio.gain, 1 - 0.7 * carga, 0.08);
        // o laço já fica mais agudo quando toca mais rápido: o filtro quase não abre com o giro, para não chiar no alto
        this.alvo(this.motorFiltro.frequency, 500 + 250 * this.giro + 500 * carga);
        this.alvo(this.motorGanho.gain, c.motor * (0.32 + 0.1 * carga) * (1 - 0.25 * this.giro));
        const t = ctx.currentTime;
        this.pneuFiltros.forEach((f, i) => this.alvo(f.frequency, (i ? 1600 : 950) * (1 + 0.08 * Math.sin(t * (5 + 3 * i)) + 0.1 * Math.min(1, e.drift)), 0.03));

        const v = Math.abs(e.velocidade);
        const noChao = !e.noAr;
        this.alvo(this.pneuGanho.gain, c.pneus * (noChao && e.noAsfalto ? 0.35 * Math.min(1, e.drift) * Math.min(1, v / 8) : 0));
        this.alvo(this.terraGanho.gain, c.pneus * (noChao && !e.noAsfalto ? 0.5 * Math.min(1, v / 25) : 0));
        this.alvo(this.ventoFiltro.frequency, 250 + 12 * v);
        this.alvo(this.ventoGanho.gain, c.ambiente * 0.06 * Math.min(1, (v / 55) ** 2));
        this.alvo(this.grilosGanho.gain, c.ambiente * 0.05 * e.noite * (1 - 0.7 * Math.min(1, v / 30)), 0.5);

        if (e.batida > 2) this.batida(e.batida);
    }

    dispose() {
        window.removeEventListener('pointerdown', this.iniciarNoGesto);
        window.removeEventListener('keydown', this.iniciarNoGesto);
        document.removeEventListener('visibilitychange', this.aoMudarVisibilidade);
        void this.ctx?.close();
        this.ctx = null;
    }
}
