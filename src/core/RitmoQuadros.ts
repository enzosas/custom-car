// RitmoQuadros.ts — mantém os quadros num ritmo constante em telas rápidas (120 Hz, 144 Hz...).
//
// Numa tela de 120 Hz, se a placa de vídeo leva uns 9-12 ms por quadro, uns saem em 8,3 ms e outros em 16,7 ou 25 ms.
// A média até parece boa (70-80 fps), mas o carro anda aos trancos: é o engasgo que o monitor (F9) mostrava. Um ritmo
// fixo de 60 fps (um quadro a cada 2 atualizações da tela) parece bem mais liso que 60-120 fps alternando.
//
// Funcionamento: mede o intervalo da tela (os intervalos mais curtos do requestAnimationFrame) e, se mais de 1 em cada
// 12 quadros perder a vez, passa a desenhar a cada 2 atualizações (depois 3...), sem nunca descer de ~55 fps: em telas
// de 60 Hz nada muda (lá quem ajuda é a resolução dinâmica). De tempos em tempos tenta voltar ao ritmo mais rápido;
// se não aguentar, espera o dobro antes de tentar de novo.

const MIN_FPS = 55;
const AMOSTRAS = 90;            // quadros por avaliação
const LIMITE_PERDIDOS = 1 / 12; // fração de quadros atrasados que faz desacelerar
const ESPERA_INICIAL = 15;      // s até tentar acelerar de novo (dobra a cada tentativa que falha)

export class RitmoQuadros {
    /** desenha a cada `passo` atualizações da tela (1 = toda atualização) */
    passo = 1;
    /** intervalo estimado da tela, em ms */
    intervaloTela = 1000 / 60;

    private ultimoDesenho = -Infinity;
    private ultimoRaf = -Infinity;
    private intervalos: number[] = [];
    private desenhados = 0;
    private perdidos = 0;
    private tempoNoPasso = 0;
    private espera = ESPERA_INICIAL;
    private acelerouEm = -Infinity;

    /**
     * Chamar no início de cada callback do requestAnimationFrame. Devolve false quando este quadro deve ser pulado
     * (o anterior ainda está "valendo" no ritmo escolhido).
     */
    deveDesenhar(agoraMs: number): boolean {
        const dRaf = agoraMs - this.ultimoRaf;
        this.ultimoRaf = agoraMs;
        if (dRaf > 0 && dRaf < 100) {
            this.intervalos.push(dRaf);
            if (this.intervalos.length > 240) this.intervalos.shift();
        }
        if (this.passo === 1) return true;
        // tolerância de meia atualização: os carimbos de tempo variam um pouco
        return agoraMs - this.ultimoDesenho >= (this.passo - 0.5) * this.intervaloTela;
    }

    /** chamar quando o quadro foi desenhado; `dtMs` é o intervalo desde o último quadro desenhado */
    desenhou(agoraMs: number, dtMs: number) {
        this.ultimoDesenho = agoraMs;
        if (!(dtMs > 0) || dtMs > 250) return;   // aba em segundo plano, pausa...
        this.desenhados++;
        this.tempoNoPasso += dtMs / 1000;
        if (dtMs > (this.passo + 0.5) * this.intervaloTela) this.perdidos++;
        if (this.desenhados < AMOSTRAS) return;

        this.estimarTela();
        const taxa = this.perdidos / this.desenhados;
        this.desenhados = 0; this.perdidos = 0;
        const fpsCom = (p: number) => 1000 / (p * this.intervaloTela);

        if (taxa > LIMITE_PERDIDOS && fpsCom(this.passo + 1) >= MIN_FPS) {
            // acabou de tentar acelerar e não aguentou: a próxima tentativa demora o dobro
            if (agoraMs - this.acelerouEm < 3000) this.espera = Math.min(this.espera * 2, 120);
            this.mudar(this.passo + 1);
        } else if (this.passo > 1 && taxa === 0 && this.tempoNoPasso >= this.espera) {
            this.mudar(this.passo - 1);
            this.acelerouEm = agoraMs;
        } else if (this.passo > 1 && fpsCom(this.passo) < MIN_FPS) {
            this.mudar(this.passo - 1);   // a tela ficou mais lenta (janela levada para outro monitor)
        }
    }

    /** intervalo pretendido entre quadros desenhados, em ms */
    alvoMs() { return this.passo * this.intervaloTela; }

    /** se ainda dá para desenhar a cada mais atualizações sem descer de MIN_FPS (só em telas rápidas) */
    podeDesacelerar() { return 1000 / ((this.passo + 1) * this.intervaloTela) >= MIN_FPS; }

    private mudar(p: number) {
        this.passo = Math.max(1, p);
        this.tempoNoPasso = 0;
    }

    /** o intervalo da tela é o dos quadros mais rápidos (percentil 10): os outros só perderam a vez */
    private estimarTela() {
        if (this.intervalos.length < 30) return;
        const ord = [...this.intervalos].sort((a, b) => a - b);
        this.intervaloTela = Math.max(4, ord[Math.floor(ord.length * 0.1)]);
    }
}
