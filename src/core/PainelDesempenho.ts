// PainelDesempenho.ts — painel de desempenho na tela (tecla F8 liga/desliga).
//
// Mostra, a cada meio segundo: fps médio e o pior quadro, quantos engasgos houve, o tempo de CPU de cada etapa do quadro
// (física, mundo, sombra...), o tempo de GPU de cada passada (mapa de sombra e cena) e quantas chamadas de desenho e
// triângulos a cena teve. O tempo de GPU vem da extensão EXT_disjoint_timer_query_webgl2; alguns navegadores não a
// oferecem, e aí o painel avisa. Serve para saber, em cada máquina, se o gargalo é a placa de vídeo ou o processador.

import type * as THREE from 'three';

interface Consulta { q: WebGLQuery; nome: string; fase: number }
interface Acumulado { soma: number; n: number }

const INTERVALO_MS = 500;

// Teste de gargalo (F7): a mesma cena desenhada em três tamanhos de área. O custo dos vértices não depende de quantos
// pixels a imagem tem; o dos pixels é proporcional a eles. Comparando os tempos de placa de vídeo dá para separar os dois.
/** fração da largura e da altura da área de desenho em cada fase: cheia, metade (1/4 dos pixels) e quase nada */
const ESCALAS_TESTE = [1, 0.5, 0.02];
const QUADROS_ESPERA = 12;      // quadros no começo de cada fase que não entram na conta (a placa ainda termina a anterior)
const QUADROS_FASE = 50;        // quadros por fase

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

    /** teste de gargalo em andamento: fase atual, quadros na fase e os tempos de cada passada em cada fase */
    private teste: { fase: number; quadros: number; amostras: Map<string, number[]>[]; sobra: number } | null = null;
    private resultadoTeste: string[] = [];
    /** fração da largura e da altura em que a cena deve ser desenhada agora (1 fora do teste) */
    get escalaTeste(): number { return this.teste && this.teste.fase < ESCALAS_TESTE.length ? ESCALAS_TESTE[this.teste.fase] : 1; }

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
        // passadas do teste só contam depois dos quadros de espera da fase
        const t = this.teste;
        const fase = t && t.fase < ESCALAS_TESTE.length && t.quadros >= QUADROS_ESPERA ? t.fase : -1;
        this.aberta = { q, nome, fase };
    }

    fimPasse() {
        if (!this.aberta || !this.gl || !this.ext) return;
        this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
        this.pendentes.push(this.aberta);
        this.aberta = null;
    }

    /** fim do quadro: intervalo desde o anterior, etapas de CPU e o que a cena desenhou */
    /** chamar a cada quadro: recolhe os tempos de placa de vídeo que já ficaram prontos */
    recolher() {
        if (this.ligado || this.medindo || this.pendentes.length) this.lerConsultas();
        this.avancarTeste();
    }

    /** começa o teste de gargalo (liga o painel, se estiver escondido) */
    iniciarTeste() {
        if (!this.ext) { this.resultadoTeste = ['teste de gargalo: o navegador nao deixa medir a placa de video']; if (!this.ligado) this.alternar(); return; }
        if (!this.ligado) this.alternar();
        this.teste = { fase: 0, quadros: 0, amostras: ESCALAS_TESTE.map(() => new Map()), sobra: 0 };
        this.resultadoTeste = ['teste de gargalo: medindo (a imagem encolhe por uns segundos)...'];
    }

    private avancarTeste() {
        const t = this.teste;
        if (!t) return;
        if (t.fase < ESCALAS_TESTE.length) {
            if (++t.quadros >= QUADROS_FASE) { t.fase++; t.quadros = 0; }
            return;
        }
        // depois da última fase, espera as últimas consultas chegarem
        if (++t.sobra < 20) return;
        this.teste = null;
        this.resultadoTeste = resultadoGargalo(t.amostras);
    }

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
        if (this.resultadoTeste.length) linhas.push('', ...this.resultadoTeste);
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
            if (c.fase >= 0 && this.teste) {
                const m = this.teste.amostras[c.fase];
                const l = m.get(c.nome);
                if (l) l.push(ms); else m.set(c.nome, [ms]);
            }
            if (c.fase >= 0 || (this.teste && this.teste.fase < ESCALAS_TESTE.length)) continue;   // tempos do teste não entram na média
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

function mediana(v: number[] | undefined): number | null {
    if (!v || v.length < 5) return null;
    const o = [...v].sort((a, b) => a - b);
    return o[o.length >> 1];
}

/**
 * Separa o tempo de cada passada em vértices e pixels. Com a área quase zerada sobra o custo que não depende de pixels
 * (vértices e montagem dos triângulos); o resto do tempo com a área cheia é o dos pixels. A fase com 1/4 dos pixels
 * confere se o custo dos pixels é mesmo proporcional (se não for, a conta é aproximada).
 */
function resultadoGargalo(amostras: Map<string, number[]>[]): string[] {
    const linhas = ['teste de gargalo (placa de video, ms)'];
    const nomes = new Set<string>();
    for (const m of amostras) for (const k of m.keys()) nomes.add(k);
    let vTotal = 0, pTotal = 0;
    for (const nome of nomes) {
        const cheia = mediana(amostras[0].get(nome)), quarto = mediana(amostras[1].get(nome)), nada = mediana(amostras[2].get(nome));
        if (cheia === null || nada === null) { linhas.push(`  ${nome}: poucas amostras`); continue; }
        const vert = Math.min(nada, cheia), pix = Math.max(0, cheia - vert);
        vTotal += vert; pTotal += pix;
        const pct = cheia > 0 ? Math.round(100 * vert / cheia) : 0;
        linhas.push(`  ${nome.padEnd(8)}${cheia.toFixed(2).padStart(6)} = vertices ${vert.toFixed(2)} + pixels ${pix.toFixed(2)}  (${pct}% vertices)`);
        if (quarto !== null && pix > 0.3) {
            const esperado = vert + pix / 4;
            if (Math.abs(quarto - esperado) > Math.max(0.3, 0.25 * pix)) linhas.push(`    (1/4 dos pixels deu ${quarto.toFixed(2)}, esperado ${esperado.toFixed(2)}: conta aproximada)`);
        }
    }
    const total = vTotal + pTotal;
    if (total > 0) {
        const pct = Math.round(100 * vTotal / total);
        const qual = pct >= 60 ? 'vertices (geometria)' : pct <= 40 ? 'pixels (fragment)' : 'dividido entre vertices e pixels';
        linhas.push(`  gargalo da placa: ${qual}, ${pct}% vertices`);
    }
    return linhas;
}

function somar(m: Map<string, Acumulado>, nome: string, v: number) {
    const a = m.get(nome);
    if (a) { a.soma += v; a.n++; } else m.set(nome, { soma: v, n: 1 });
}
