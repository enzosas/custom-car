// PainelDesempenho.ts — painel de desempenho na tela (tecla F8 liga/desliga).
//
// Mostra, a cada meio segundo: fps médio e o pior quadro, quantos engasgos houve, o tempo de CPU de cada etapa do quadro
// (física, mundo, sombra...), o tempo de GPU de cada passada (mapa de sombra e cena) e quantas chamadas de desenho e
// triângulos a cena teve. O tempo de GPU vem da extensão EXT_disjoint_timer_query_webgl2; alguns navegadores não a
// oferecem, e aí o painel avisa. Serve para saber, em cada máquina, se o gargalo é a placa de vídeo ou o processador.

import type * as THREE from 'three';

interface Consulta { q: WebGLQuery; nome: string }
interface Acumulado { soma: number; n: number }

const INTERVALO_MS = 500;

export class PainelDesempenho {
    ligado = false;
    /** mede a placa de vídeo mesmo com o painel escondido (qualidade automática) */
    medindo = false;
    /** se o navegador deixa medir o tempo da placa de vídeo */
    get mede() { return !!this.ext; }
    /** tempo de placa de vídeo por quadro (média recente da soma das passadas), em ms */
    get gpuMs() { let s = 0; for (const v of this.mediaGpu.values()) s += v; return s; }
    /** linha extra do painel (ex.: nível de qualidade em uso) */
    linhaQualidade = '';
    private readonly mediaGpu = new Map<string, number>();

    private el: HTMLDivElement | null = null;
    private readonly gl: WebGL2RenderingContext | null;
    private readonly ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
    private readonly nomeGpu: string;
    private pendentes: Consulta[] = [];
    private livres: WebGLQuery[] = [];
    private aberta: Consulta | null = null;

    private gpu = new Map<string, Acumulado>();
    private cpu = new Map<string, Acumulado>();
    private dts: number[] = [];
    private mediana = 16.7;
    private engasgos = 0;
    private quadros = 0;
    private chamadas = 0;
    private triangulos = 0;
    private ultimoTexto = 0;

    constructor(renderer: THREE.WebGLRenderer) {
        const gl = renderer.getContext();
        this.gl = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? gl : null;
        this.ext = this.gl ? this.gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
        let nome = '';
        try {
            const dbg = gl.getExtension('WEBGL_debug_renderer_info');
            nome = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
        } catch { /* sem nome */ }
        this.nomeGpu = nome.replace(/^ANGLE \((.*)\)$/, '$1').replace(/ Direct3D.*$/, '').slice(0, 60);
    }

    alternar() {
        this.ligado = !this.ligado;
        if (this.ligado) {
            if (!this.el) {
                const el = document.createElement('div');
                el.style.cssText = 'position:fixed;left:8px;top:8px;z-index:200;pointer-events:none;white-space:pre;'
                    + 'font:12px/1.35 ui-monospace,Menlo,Consolas,monospace;color:#eaf2ea;background:rgba(10,14,12,0.72);'
                    + 'padding:8px 10px;border-radius:8px;';
                document.body.appendChild(el);
                this.el = el;
            }
            this.el.style.display = 'block';
            this.zerar();
        } else if (this.el) {
            this.el.style.display = 'none';
        }
    }

    /** começa a medir o tempo de GPU de uma passada (só uma aberta por vez) */
    inicioPasse(nome: string) {
        if ((!this.ligado && !this.medindo) || !this.gl || !this.ext || this.aberta) return;
        const q = this.livres.pop() ?? this.gl.createQuery();
        if (!q) return;
        this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
        this.aberta = { q, nome };
    }

    fimPasse() {
        if (!this.aberta || !this.gl || !this.ext) return;
        this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
        this.pendentes.push(this.aberta);
        this.aberta = null;
    }

    /** fim do quadro: intervalo desde o anterior, etapas de CPU e o que a cena desenhou */
    /** chamar a cada quadro: recolhe os tempos de placa de vídeo que já ficaram prontos */
    recolher() { if (this.ligado || this.medindo || this.pendentes.length) this.lerConsultas(); }

    quadro(dtMs: number, etapas: [string, number][], info: { calls: number; triangles: number }, extras: string[]) {
        if (!this.ligado) return;
        if (dtMs > 0 && dtMs < 1000) {
            this.quadros++;
            this.dts.push(dtMs);
            if (dtMs > Math.max(this.mediana * 1.6, this.mediana + 6)) this.engasgos++;
        }
        for (const [nome, ms] of etapas) somar(this.cpu, nome, ms);
        this.chamadas = info.calls; this.triangulos = info.triangles;

        const agora = performance.now();
        if (agora - this.ultimoTexto < INTERVALO_MS || !this.el) return;
        this.ultimoTexto = agora;

        const ord = [...this.dts].sort((a, b) => a - b);
        const n = ord.length;
        if (n > 0) this.mediana = ord[Math.floor(n / 2)];
        const media = n ? ord.reduce((s, v) => s + v, 0) / n : 0;
        const pior = n ? ord[n - 1] : 0;
        const linhas: string[] = [];
        linhas.push(`${media > 0 ? (1000 / media).toFixed(0) : '-'} fps   quadro ${media.toFixed(1)} ms   pior ${pior.toFixed(1)} ms`);
        linhas.push(`engasgos: ${this.engasgos}`);
        if (this.nomeGpu) linhas.push(`placa: ${this.nomeGpu}`);
        if (this.linhaQualidade) linhas.push(this.linhaQualidade);

        linhas.push('', 'CPU (ms por quadro)');
        let totalCpu = 0;
        for (const [nome, a] of this.cpu) {
            const m = a.soma / Math.max(1, a.n);
            totalCpu += m;
            if (m >= 0.05) linhas.push(`  ${nome.padEnd(14)}${m.toFixed(2).padStart(6)}`);
        }
        linhas.push(`  ${'total'.padEnd(14)}${totalCpu.toFixed(2).padStart(6)}`);

        linhas.push('', 'GPU (ms por quadro)');
        let totalGpu = 0;
        if (!this.ext) {
            linhas.push('  indisponivel neste navegador');
        } else if (this.gpu.size === 0) {
            linhas.push('  medindo...');
        } else {
            for (const [nome, a] of this.gpu) {
                const m = a.soma / Math.max(1, a.n);
                totalGpu += m;
                linhas.push(`  ${nome.padEnd(14)}${m.toFixed(2).padStart(6)}`);
            }
            linhas.push(`  ${'total'.padEnd(14)}${totalGpu.toFixed(2).padStart(6)}`);
        }

        linhas.push('', `cena: ${this.chamadas} desenhos, ${(this.triangulos / 1000).toFixed(0)} mil triangulos`);
        for (const e of extras) linhas.push(e);
        if (media > 0 && this.ext && this.gpu.size > 0) {
            const gargalo = totalGpu > totalCpu ? 'placa de video' : 'processador';
            linhas.push('', `gargalo provavel: ${gargalo}`);
        }
        this.el.textContent = linhas.join('\n');
        this.zerar(false);
    }

    private lerConsultas() {
        const gl = this.gl, ext = this.ext;
        if (!gl || !ext) return;
        const disjunto = gl.getParameter(ext.GPU_DISJOINT_EXT);
        while (this.pendentes.length > 0) {
            const c = this.pendentes[0];
            if (!gl.getQueryParameter(c.q, gl.QUERY_RESULT_AVAILABLE)) break;
            const ns = gl.getQueryParameter(c.q, gl.QUERY_RESULT) as number;
            this.pendentes.shift();
            this.livres.push(c.q);
            if (disjunto) continue;
            const ms = ns / 1e6;
            if (this.ligado) somar(this.gpu, c.nome, ms);
            const m = this.mediaGpu.get(c.nome);
            this.mediaGpu.set(c.nome, m === undefined ? ms : m * 0.85 + ms * 0.15);
        }
    }

    private zerar(tudo = true) {
        this.dts = []; this.engasgos = 0; this.quadros = 0;
        this.cpu.clear(); this.gpu.clear();
        if (tudo) this.ultimoTexto = performance.now();
    }

    dispose() {
        this.el?.remove();
        if (this.gl) for (const q of [...this.livres, ...this.pendentes.map((c) => c.q)]) this.gl.deleteQuery(q);
    }
}

function somar(m: Map<string, Acumulado>, nome: string, v: number) {
    const a = m.get(nome);
    if (a) { a.soma += v; a.n++; } else m.set(nome, { soma: v, n: 1 });
}
