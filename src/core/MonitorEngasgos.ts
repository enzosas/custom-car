// MonitorEngasgos.ts — diagnóstico de engasgos (tecla F9 liga/desliga; o resultado sai no console do navegador, F12).
//
// Cada quadro é dividido em etapas (física, mundo, sombra, desenho...) e o tempo de cada uma é anotado. Quando um
// intervalo entre quadros sai bem maior que o normal, o console mostra o tempo de cada etapa do quadro ANTERIOR (o
// intervalo longo é causado pelo quadro que veio antes dele). Se o JavaScript daquele quadro foi curto, o atraso veio
// de fora dele: placa de vídeo, coleta de lixo do navegador ou outra aba/programa. A cada 10 s sai um resumo.

const JANELA = 120;   // quadros usados para calcular o intervalo "normal" (mediana)

export class MonitorEngasgos {
    ligado = false;
    /** o painel de desempenho (F8) também lê as etapas, mesmo com o diagnóstico do console desligado */
    coletar = false;
    /** etapas do último quadro fechado (nome, ms) */
    ultimasEtapas: [string, number][] = [];

    private ultimo = 0;
    private etapas: [string, number][] = [];
    private anterior: [string, number][] = [];
    private extrasAnterior = '';
    private dts: number[] = [];
    private resumo = { inicio: 0, quadros: 0, engasgos: 0, pior: 0 };

    alternar() {
        this.ligado = !this.ligado;
        this.dts = []; this.anterior = []; this.etapas = [];
        this.resumo = { inicio: performance.now(), quadros: 0, engasgos: 0, pior: 0 };
        console.info(`[engasgos] monitor ${this.ligado ? 'LIGADO (F9 desliga)' : 'desligado'}`);
    }

    /** início do quadro; `dtMs` é o intervalo desde o quadro anterior */
    inicio(dtMs: number) {
        if (!this.ligado && !this.coletar) return;
        this.ultimo = performance.now();
        this.etapas = [];
        if (this.ligado) this.avaliar(dtMs);
    }

    /** fecha a etapa que estava rodando desde a marca anterior */
    marca(nome: string) {
        if (!this.ligado && !this.coletar) return;
        const agora = performance.now();
        this.etapas.push([nome, agora - this.ultimo]);
        this.ultimo = agora;
    }

    /** fim do quadro; `extras` descreve o que de especial aconteceu (etapas de montagem do mundo, resolução...) */
    fim(extras: string) {
        if (!this.ligado && !this.coletar) return;
        this.marca('resto');
        this.ultimasEtapas = this.etapas;
        this.anterior = this.etapas;
        this.extrasAnterior = extras;
    }

    private avaliar(dtMs: number) {
        if (!(dtMs > 0) || dtMs > 1000) return;   // aba em segundo plano, depurador...
        const r = this.resumo;
        r.quadros++;
        if (this.dts.length >= 30) {
            const ord = [...this.dts].sort((a, b) => a - b);
            const normal = ord[Math.floor(ord.length / 2)];
            if (dtMs > Math.max(normal * 1.6, normal + 6)) {
                r.engasgos++; r.pior = Math.max(r.pior, dtMs);
                const js = this.anterior.reduce((s, [, t]) => s + t, 0);
                const detalhe = this.anterior.filter(([, t]) => t >= 0.3).map(([n, t]) => `${n} ${t.toFixed(1)}`).join(' | ');
                const origem = js < Math.max(4, normal * 0.5)
                    ? `JS do quadro anterior só ${js.toFixed(1)} ms: o atraso veio de fora (GPU, coleta de lixo ou navegador)`
                    : `JS do quadro anterior ${js.toFixed(1)} ms`;
                console.warn(`[engasgos] quadro de ${dtMs.toFixed(1)} ms (normal ${normal.toFixed(1)} ms). ${origem}\n  etapas (ms): ${detalhe || '-'}${this.extrasAnterior ? `\n  ${this.extrasAnterior}` : ''}`);
            }
        }
        this.dts.push(dtMs);
        if (this.dts.length > JANELA) this.dts.shift();

        const agora = performance.now(), dur = (agora - r.inicio) / 1000;
        if (dur >= 10) {
            console.info(`[engasgos] últimos ${dur.toFixed(0)} s: ${(r.quadros / dur).toFixed(0)} fps, ${r.engasgos} engasgo(s)${r.engasgos ? `, pior ${r.pior.toFixed(0)} ms` : ''}`);
            this.resumo = { inicio: agora, quadros: 0, engasgos: 0, pior: 0 };
        }
    }
}
