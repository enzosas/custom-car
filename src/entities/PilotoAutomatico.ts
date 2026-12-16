// PilotoAutomatico.ts — port de PilotoAutomatico.h (pure pursuit + perfil de frenagem antecipada).
// A pista agora é infinita e aberta: o piloto trabalha numa janela de pontos à frente do carro, sem dar a volta.
//
// O algoritmo foi afinado na unidade ANTIGA do jogo (0,1 m) e "por frame a 60 Hz". Para não mudar o comportamento,
// ele continua rodando nessa base: posições, pista e parâmetros (em metros, km/h e m/s²) são convertidos na entrada
// por UNIDADE_ANTIGA. A saída (acelerador, volante) não tem unidade.

/** unidades antigas do jogo por metro */
const UNIDADE_ANTIGA = 10;

import { GAME_CONFIG, larguraPista } from '@/core/config';
import { clamp, normalizarAngulo as angulo, radians } from '@/graphics/Mat4';
import { FIS, gripDeAderencia, type Veiculo } from './Veiculo';
import { PASSO, type Estrada } from '@/world/Estrada';

type V2 = { x: number; y: number };
const xz = (v: { x: number; z: number }): V2 => ({ x: v.x, y: v.z });
const sub = (a: V2, b: V2): V2 => ({ x: a.x - b.x, y: a.y - b.y });
const addv = (a: V2, b: V2): V2 => ({ x: a.x + b.x, y: a.y + b.y });
const mulv = (a: V2, s: number): V2 => ({ x: a.x * s, y: a.y * s });
const dot2 = (a: V2, b: V2) => a.x * b.x + a.y * b.y;
const len2 = (a: V2) => Math.hypot(a.x, a.y);

/** ponto a `dist` unidades à frente de (seg, t) ao longo da janela; no fim da janela devolve o último ponto */
function pontoAFrente(curva: { x: number; z: number }[], seg: number, t: number, dist: number): V2 {
    const n = curva.length;
    let i = seg;
    const A = xz(curva[i]);
    let B = xz(curva[i + 1]);
    let p = addv(A, mulv(sub(B, A), t));
    let restante = dist;
    for (;;) {
        const v = sub(B, p);
        const d = len2(v);
        if (d >= restante) {
            if (d > 1e-5) return addv(p, mulv(v, restante / d));
            return p;
        }
        restante -= d;
        p = B;
        i++;
        if (i + 1 >= n) return p;
        B = xz(curva[i + 1]);
    }
}

function curvatura(curva: { x: number; z: number }[], i: number): number {
    const n = curva.length, k = 3;
    const a = sub(xz(curva[i]), xz(curva[Math.max(i - k, 0)]));
    const b = sub(xz(curva[Math.min(i + k, n - 1)]), xz(curva[i]));
    const la = len2(a), lb = len2(b);
    if (la < 1e-3 || lb < 1e-3) return 0;
    const c = clamp(dot2(a, b) / (la * lb), -1, 1);
    return Math.acos(c) / (0.5 * (la + lb));
}

export class PilotoAutomatico {
    private steerEstimado = 0;
    private yawAnterior = 0;
    private temYawAnterior = false;
    private temTempo = false;
    private ultimoTempo = 0;

    constructor(private config = GAME_CONFIG) {}

    atualizar(veiculo: Veiculo, estrada: Estrada): { throttle: number; steer: number; handbrake: boolean } {
        const saida = { throttle: 0, steer: 0, handbrake: false };
        if (!veiculo || !estrada) return saida;

        const fis = this.config.carro.fisica;
        const pConf = this.config.pilotoAutomatico.parametros;

        // delta de tempo real, limitado a 0.05 s e convertido para a base de 60 Hz
        let dt60 = 1;
        const agora = performance.now() / 1000;
        if (this.temTempo) {
            const dt = Math.min(Math.max(agora - this.ultimoTempo, 0.0001), 0.05);
            dt60 = dt * 60;
        }
        this.ultimoTempo = agora;
        this.temTempo = true;

        const cD = this.config.pilotoAutomatico.drift;
        const drift = !!cD?.ligado;

        // conversão para a base do algoritmo (ver o topo do arquivo)
        const K = UNIDADE_ANTIGA;
        const porFrame = (kmh: number) => kmh / 3.6 * K / 60;         // km/h -> unidades antigas por frame
        const velMax = porFrame(fis.velMaxKmh);
        const velGiroTotal = FIS.velGiroTotal * K / 60;               // m/s -> unidades antigas por frame
        const frenagem = fis.frenagem * K / 3600;                      // m/s² -> unidades antigas por frame²
        const velMinCurva = porFrame(pConf.velMinCurvaKmh);
        // no drift a velocidade responde mais devagar ao rumo (pouca aderência): o ponto mirado fica mais à frente
        const lookaheadPorVel = (pConf.antecipacaoTempo + (drift ? 0.35 : 0)) * 60;   // s -> frames
        const lookaheadBase = pConf.lookaheadBase * K, lookaheadForaPista = pConf.lookaheadForaPista * K;
        const margemLinha = pConf.margemLinha * K, raioRefLinha = pConf.raioRefLinha * K;

        const pos3 = veiculo.getPosicao(), vel3 = veiculo.getVelocidadeVetor();
        const pos: V2 = { x: pos3.x * K, y: pos3.z * K };
        const vel: V2 = { x: vel3.x * K / 60, y: vel3.z * K / 60 };    // m/s -> unidades antigas por frame
        const speed = len2(vel);
        const yaw = veiculo.getYawAngle();

        const omegaMax = Math.max(1e-4, radians(fis.giroGrausS) / 60);  // rad por frame
        let grip = Math.max(1e-4, gripDeAderencia(fis.aderenciaLateral));
        // modo drift: a aderência média planejada para o meio das curvas (entre a do freio de mão e a lateral)
        const gripFreio = Math.max(1e-4, gripDeAderencia(fis.aderenciaFreioMao));
        const gripDrift = drift ? gripFreio + (grip - gripFreio) * clamp(cD.aderencia, 0, 1) : grip;

        // estimativa do esterçamento real (a interpolação do volante cria atraso)
        if (this.temYawAnterior) {
            const dYaw = angulo(yaw - this.yawAnterior);
            const fatorVel = Math.min(Math.max(speed / velGiroTotal, 0.2), 1);
            let bruto = dYaw / (omegaMax * dt60 * fatorVel);
            bruto = Math.min(Math.max(bruto, -1), 1);
            this.steerEstimado += (bruto - this.steerEstimado) * 0.5;
        } else {
            this.steerEstimado = 0;
        }
        this.yawAnterior = yaw;
        this.temYawAnterior = true;

        // posição do carro na pista e o trecho à frente dele (a pista é infinita: só uma janela em volta do carro)
        const proj = estrada.projetar(pos3.x, pos3.z);
        if (!proj) return saida;
        const aFreioJan = Math.max(1e-4, frenagem * pConf.fatorFreio);
        const distFreio = (velMax * velMax) / (2 * aFreioJan) + 200;
        const alcance = Math.max(distFreio, lookaheadForaPista, lookaheadBase + speed * lookaheadPorVel) + 400;
        const jan = estrada.janela(proj.i - 4, proj.i + Math.ceil(alcance / (PASSO * K)) + 4);
        const curva = jan.pontos.map((p) => ({ x: p.x * K, z: p.z * K }));
        const n = curva.length;
        const seg = proj.i - jan.inicio;
        const tSeg = proj.t;
        if (n < 8 || seg < 0 || seg >= n - 1) return saida;

        const foraDaPista = !estrada.estaNoAsfalto(pos3.x, pos3.z);
        const meiaLargura = larguraPista(this.config.estrada.estrada) * 0.5 * K;

        // direção efetiva do movimento (mistura com o yaw em baixa velocidade)
        const w = clamp(speed / 1.5, 0, 1);
        let phiV = yaw;
        if (speed > 1e-4) phiV = yaw + w * angulo(Math.atan2(vel.x, vel.y) - yaw);

        // modo drift com linha ótima: o carro segue um traçado de curvatura mínima dentro da pista (abre na entrada,
        // toca o lado de dentro no meio da curva e abre de novo na saída) em vez do eixo; ver otimizarLinha no fim
        // no modo drift, fora do asfalto o carro não para de acelerar: volta para a pista numa entrada suave, mirando
        // bem à frente (quanto mais longe do eixo, mais à frente), com a velocidade limitada só pela curva da volta
        const recuperar = drift && foraDaPista;
        const usarLinha = drift && cD.linhaOtima !== false;
        // o carro anda no lado da pista do seu sentido (d < 0, o mesmo lado das marcações da Estrada): fora do modo
        // drift, na faixa desse lado mais perto do centro; no modo drift, centrado nesse lado, com a linha ótima
        // dentro dele. Com 1 faixa (mão única) usa a pista toda
        const eC = this.config.estrada.estrada;
        const nFaixas = Math.max(1, Math.round(eC.faixas)), lf = Math.max(0.5, eC.larguraFaixa) * K;
        const doisSentidos = nFaixas >= 2;
        const W = nFaixas * lf, nA = Math.ceil(nFaixas / 2), dDiv = -W / 2 + nA * lf;
        const centroLado = doisSentidos ? (-W / 2 + dDiv) / 2 : 0;
        const meiaLado = doisSentidos ? nA * lf / 2 : meiaLargura;
        const naFaixa = !drift && doisSentidos;
        const baseDrift = doisSentidos ? deslocarLateral(curva, centroLado) : curva;
        const folgaDrift = doisSentidos ? 0.9 * K : margemLinha + 0.6 * K;
        const linha = usarLinha
            ? this.otimizarLinha(baseDrift, jan.inicio, seg, Math.max(0, meiaLado - folgaDrift) * clamp(cD.usoPista ?? 0.75, 0, 1))
            : naFaixa ? deslocarLateral(curva, dDiv - lf / 2)
            : drift ? baseDrift : curva;

        const lookahead = recuperar
            ? Math.max(lookaheadForaPista, lookaheadBase + speed * lookaheadPorVel) + proj.d * K
            : foraDaPista ? lookaheadForaPista : (lookaheadBase + speed * lookaheadPorVel);
        let alvo = pontoAFrente(linha, seg, tSeg, lookahead);

        // deslocamento do alvo para o lado de dentro da curva (traçado)
        if (pConf.fatorLinha > 0 && !foraDaPista && !usarLinha && !naFaixa) {
            const d = 150;
            const pm = pontoAFrente(curva, seg, tSeg, Math.max(lookahead - d, 1));
            const pp = pontoAFrente(curva, seg, tSeg, lookahead + d);
            const a = sub(alvo, pm), b = sub(pp, alvo);
            if (len2(a) > 1e-3 && len2(b) > 1e-3) {
                const ang = Math.atan2(a.x * b.y - a.y * b.x, dot2(a, b));
                const ks = ang / d;
                const dd = sub(pp, pm);
                const ld = len2(dd) || 1;
                const tg = { x: dd.x / ld, y: dd.y / ld };
                const rv = { x: tg.y, y: -tg.x };
                const mag = pConf.fatorLinha * Math.max(meiaLargura - margemLinha, 0);
                const kRef = 1 / Math.max(raioRefLinha, 1);
                alvo = addv(alvo, mulv(rv, mag * clamp(-ks / kRef, -1, 1)));
            }
        }

        const paraAlvo = sub(alvo, pos);
        const L = len2(paraAlvo);
        if (L < 1e-3) return saida;

        const phiT = Math.atan2(paraAlvo.x, paraAlvo.y);
        const eV = angulo(phiT - phiV);
        const sn = Math.cos(eV) >= 0 ? Math.sin(eV) : (eV >= 0 ? 1 : -1);

        const dphi = 2 * sn * Math.max(speed, 1) / L;

        // modo drift (ver o comentário no fim do arquivo): perto das curvas, puxa o freio de mão quando a aderência
        // atual faria o carro virar "de frente" demais, e o ângulo de deslize sai da aderência que o carro tem AGORA
        if (drift) {
            const sPrev = Math.max(4 * K, speed * 60 * Math.max(0, cD.antecipacao));
            const iPrev = Math.min(n - 2, seg + Math.round(sPrev / (PASSO * K)));
            const kap = Math.max(Math.abs(curvaturaComSinal(curva, iPrev, 5)), Math.abs(curvaturaComSinal(curva, Math.min(n - 2, seg + 2), 5))) * K;
            const emCurva = smooth(1 / 700, 1 / 300, kap);
            this.forcaDrift += (emCurva - this.forcaDrift) * clamp(dt60 / 15, 0, 1);
            const betaQuer = radians(clamp(cD.angulo, 0, 80)) * this.forcaDrift;
            const atual = veiculo.fisica.currentGrip;
            let freio = false;
            if ((!foraDaPista || recuperar) && betaQuer > radians(8) && speed * 6 > 8 && Math.abs(dphi) > 1e-4) {
                const gQuer = 2 * Math.abs(dphi) / Math.max(0.2, Math.sin(2 * Math.min(betaQuer, Math.PI / 4)));
                freio = atual > gQuer * 1.03;
            }
            saida.handbrake = freio;
            grip = freio ? gripFreio : Math.max(1e-4, atual);
        }
        const x = clamp(2 * dphi / grip, -0.95, 0.95);
        const beta = 0.5 * Math.asin(x);

        const errDir = angulo(phiT - yaw);
        const errSlip = angulo(phiV + beta - yaw);
        const errYaw = errDir + (errSlip - errDir) * w;

        const psiRate = pConf.kYaw * errYaw + dphi * w;
        const sDes = clamp(psiRate / omegaMax, -1, 1);

        let u = sDes;
        if (speed > 0.3) u = sDes + pConf.kLead * (sDes - this.steerEstimado);
        saida.steer = clamp(u, -1, 1);

        // perfil de velocidade: freia antes das curvas
        const aFreio = Math.max(1e-4, frenagem * pConf.fatorFreio);
        const distMax = (velMax * velMax) / (2 * aFreio) + 200;

        let vAlvo = velMax;
        let acum = 0;
        for (let i = seg; i < n - 1 && acum <= distMax; ++i) {
            // com a linha ótima a curva fica mais aberta, mas o carro de lado não a segue com perfeição: a velocidade sai
            // de uma mistura das duas curvaturas (só pela linha ele chega rápido demais e escapa nos S)
            const kappa = usarLinha ? curvatura(curva, i) * 0.8 + curvatura(linha, i) * 0.2 : curvatura(curva, i);
            let vc = (drift ? cD.fatorVel * gripDrift : pConf.fatorVelCurva * grip) * 0.5 / Math.max(kappa, 1e-5);
            vc = Math.max(vc, velMinCurva);
            vAlvo = Math.min(vAlvo, Math.sqrt(vc * vc + 2 * aFreio * acum));
            acum += len2(sub(xz(linha[i + 1]), xz(linha[i])));
        }
        if (recuperar) {
            // a volta é uma curva de raio L / (2 sen eV): a velocidade é a que ela aguenta de lado
            const kVolta = Math.abs(dphi) / Math.max(speed, 1);
            vAlvo = Math.min(vAlvo, Math.max(velMinCurva, cD.fatorVel * gripDrift * 0.5 / Math.max(kVolta, 1e-5)));
        } else if (foraDaPista) vAlvo = Math.min(vAlvo, 3);

        // cristas: o chão é a grade do terreno (triângulos de 15 m), e a cada quina convexa a velocidade vertical do
        // chão muda de uma vez em v·Δ (Δ = queda da inclinação). Acima do limiar da física o carro decola. Perto de
        // curvas o piloto chega a cada quina abaixo dessa velocidade (com margem); nas retas ele pode voar
        if (pConf.evitarVoo !== false) {
            const vLims = this.limitesDecolagem(estrada, linha, jan.inicio, seg, n, K, fis.gravidade, curva, pConf);
            let acumR = 0;
            for (let i = seg; i < n - 1 && acumR <= distMax; ++i) {
                const vr = vLims[i - seg];
                if (vr < Infinity) vAlvo = Math.min(vAlvo, Math.sqrt(vr * vr + 2 * aFreio * Math.max(0, acumR - speed * 2)));
                acumR += len2(sub(xz(linha[i + 1]), xz(linha[i])));
            }
        }

        const err = vAlvo - speed;
        saida.throttle = err > -0.15 ? 1 : Math.max((err + 0.15) * 4, -1);
        return saida;
    }

    /** limite de decolagem por ponto da pista (índice global), em m/s; guardado enquanto a pista e o traçado valem */
    private limiteVoo = new Map<number, number>();
    private versaoVoo = -1;
    private chaveVoo = '';

    /**
     * Velocidade (unidades antigas por frame) em que o carro chega a cada ponto da janela sem decolar; Infinity onde
     * não há crista ou onde a pista é reta (lá pode voar). Os pontos já calculados ficam guardados.
     */
    private limitesDecolagem(estrada: Estrada, linha: { x: number; z: number }[], inicio: number, seg: number, n: number,
                             K: number, g: number, curva: { x: number; z: number }[],
                             pConf: { margemDecolagem?: number; raioRetaVoo?: number; puloToleradoCurva?: number; velMinVooKmh?: number }): number[] {
        const chave = `${pConf.velMinVooKmh}|${pConf.margemDecolagem}|${pConf.raioRetaVoo}|${pConf.puloToleradoCurva}|${this.config.pilotoAutomatico.drift.ligado}|${this.config.estrada.estrada.faixas}`;
        if (estrada.versao !== this.versaoVoo || chave !== this.chaveVoo) { this.limiteVoo.clear(); this.versaoVoo = estrada.versao; this.chaveVoo = chave; }
        for (const k of this.limiteVoo.keys()) if (k < inicio + seg - 8) this.limiteVoo.delete(k);

        // limiar da física (Veiculo.atualizarVertical): decola quando o chão "foge" mais que limiarDecolagem num quadro;
        // a gravidade de um quadro (a 60 Hz) ajuda a segurar. Pulinhos são tolerados: depois da quina o carro sobe
        // em relação ao chão com o que passou do limiar e fica no ar ~2·excesso/g, então um pulo de T segundos
        // admite g·T/2 a mais
        const limiar = FIS.limiarDecolagem + 0.5 * g / 60 + g * Math.max(0, pConf.puloToleradoCurva ?? 0.3) / 2;
        const margem = clamp(pConf.margemDecolagem ?? 0.8, 0.1, 1.5);
        const kReta = 1 / Math.max(1, pConf.raioRetaVoo ?? 400);     // 1/m: curvatura acima disso conta como curva
        const out: number[] = [];
        for (let i = seg; i < n - 1; ++i) {
            const gi = inicio + i;
            let v = this.limiteVoo.get(gi);
            if (v === undefined) {
                // curva perto (de 12 m antes até 60 m depois do ponto): onde o carro pousaria ainda virando
                let kMax = 0;
                for (let q = Math.max(1, i - 3); q <= Math.min(n - 2, i + 15); q += 2) kMax = Math.max(kMax, curvatura(curva, q) * K);
                v = Infinity;
                if (kMax > kReta) {
                    const ax = linha[i].x / K, az = linha[i].z / K, bx = linha[i + 1].x / K, bz = linha[i + 1].z / K;
                    const L = Math.hypot(bx - ax, bz - az);
                    if (L > 1e-3) {
                        const dx = (bx - ax) / L, dz = (bz - az) / L;
                        // quina entre as inclinações 2 m antes e 2 m depois, em 4 pontos do trecho (a 1 m: pega ao
                        // menos 3/4 de qualquer quina)
                        for (let t = 0; t < L; t += 1) {
                            const x = ax + dx * t, z = az + dz * t;
                            const y0 = estrada.alturaChao(x, z);
                            const ya = estrada.alturaChao(x - dx * 2, z - dz * 2), yd = estrada.alturaChao(x + dx * 2, z + dz * 2);
                            const quina = (2 * y0 - ya - yd) / 2;   // queda da inclinação (por metro de avanço)
                            if (quina > 1e-4) v = Math.min(v, margem * limiar / quina);
                        }
                    }
                }
                // piso: numa crista extrema (rampa íngreme) devagar demais o carro não sobe a rampa e escorrega de volta
                if (v < Infinity) v = Math.max(v, (pConf.velMinVooKmh ?? 50) / 3.6);
                this.limiteVoo.set(gi, v);
            }
            out.push(v === Infinity ? Infinity : v * K / 60);   // m/s -> unidades antigas por frame
        }
        return out;
    }

    /** modo drift: 0 na reta, 1 dentro das curvas (suavizado) */
    private forcaDrift = 0;

    /** deslocamento lateral da linha ótima em cada ponto da pista (índice global), guardado de um quadro para o outro */
    private desvioLinha = new Map<number, number>();

    /**
     * Linha ótima (curvatura mínima) na janela: cada ponto anda só na normal da pista, até `limite` do eixo, e é
     * puxado para onde a quarta diferença da linha zera (o mínimo da soma das curvaturas ao quadrado). Gauss-Seidel em
     * algumas escalas (passos de 8, 4, 2 e 1 ponto, com 4 m entre pontos), começando do resultado do quadro anterior, então converge em
     * poucos quadros e depois só acompanha a pista nova que entra na janela. Os pontos atrás do carro ficam parados.
     */
    private otimizarLinha(curva: { x: number; z: number }[], inicio: number, seg: number, limite: number): { x: number; z: number }[] {
        const n = curva.length;
        const nx = new Float64Array(n), nz = new Float64Array(n), e = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const a = curva[Math.max(i - 1, 0)], b = curva[Math.min(i + 1, n - 1)];
            const tx = b.x - a.x, tz = b.z - a.z, l = Math.hypot(tx, tz) || 1;
            nx[i] = -tz / l; nz[i] = tx / l;
            e[i] = clamp(this.desvioLinha.get(inicio + i) ?? 0, -limite, limite);
        }
        const lx = (i: number) => curva[i].x + e[i] * nx[i];
        const lz = (i: number) => curva[i].z + e[i] * nz[i];
        const primeiro = Math.max(seg, 0);
        for (const s of [8, 4, 2, 1]) {
            for (let it = 0; it < 2; it++) {
                for (let i = Math.max(primeiro + 1, 2 * s); i < n - 2 * s; i++) {
                    const tx = (4 * (lx(i - s) + lx(i + s)) - (lx(i - 2 * s) + lx(i + 2 * s))) / 6;
                    const tz = (4 * (lz(i - s) + lz(i + s)) - (lz(i - 2 * s) + lz(i + 2 * s))) / 6;
                    e[i] = clamp((tx - curva[i].x) * nx[i] + (tz - curva[i].z) * nz[i], -limite, limite);
                }
            }
        }
        const novo = new Map<number, number>();
        const linha = new Array<{ x: number; z: number }>(n);
        for (let i = 0; i < n; i++) {
            novo.set(inicio + i, e[i]);
            linha[i] = { x: lx(i), z: lz(i) };
        }
        this.desvioLinha = novo;
        return linha;
    }
}

// Modo drift. Na física do jogo o volante gira o carro direto e a aderência lateral puxa a velocidade para onde o carro
// aponta (o deslize cai como e^(-k t)). Com o carro apontando um ângulo beta para dentro da curva, a direção da
// velocidade gira a  w = (k/2) sen(2 beta). O piloto normal já usa isso para escolher beta; no modo drift, para fazer
// a curva com o beta grande da config, a aderência k tem que ser BAIXA: o piloto a regula com o freio de mão (que
// derruba k na hora; soltando, ela volta aos poucos), puxando sempre que a aderência atual passa da que daria o ângulo
// pedido (k = 2w / sen(2 beta)). A velocidade de cada curva é a que ela aguenta com a aderência média do drift.

const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** a curva deslocada `d` para o lado d da pista (mesma convenção da Estrada: d > 0 do lado (dz, -dx) do sentido de avanço) */
function deslocarLateral(c: { x: number; z: number }[], d: number): { x: number; z: number }[] {
    const n = c.length, out = new Array(n);
    for (let i = 0; i < n; ++i) {
        const a = c[Math.max(0, i - 1)], b = c[Math.min(n - 1, i + 1)];
        const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
        out[i] = { x: c[i].x + d * dz / l, z: c[i].z - d * dx / l };
    }
    return out;
}

/** curvatura com sinal (por unidade) no ponto i: positiva quando a pista vira para o lado em que atan2(x, z) cresce */
function curvaturaComSinal(curva: { x: number; z: number }[], i: number, k: number): number {
    const n = curva.length;
    const p0 = curva[Math.max(i - k, 0)], p1 = curva[i], p2 = curva[Math.min(i + k, n - 1)];
    const ax = p1.x - p0.x, az = p1.z - p0.z, bx = p2.x - p1.x, bz = p2.z - p1.z;
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    if (la < 1e-3 || lb < 1e-3) return 0;
    return Math.atan2(az * bx - ax * bz, ax * bx + az * bz) / (0.5 * (la + lb));
}
