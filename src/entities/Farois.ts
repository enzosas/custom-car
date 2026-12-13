// Farois.ts — faróis do carro (estilo retro).
// A luz dos faróis entra nos shaders do mundo (luzFarois em shaders.ts): aqui só se calcula, a cada frame, onde estão
// os dois faróis (relativo à câmera, em dupla precisão, como o resto do jogo), para onde apontam e quanto acendem.
import * as THREE from 'three';
import { GAME_CONFIG } from '@/core/config';
import type { UniformsCompartilhados } from '@/graphics/materialPrincipal';

/** quanto o feixe aponta para baixo (rad): farol baixo */
const INCLINACAO_FEIXE = 0.06;
/** meia abertura vertical do feixe (tangente) */
const ABERTURA_VERTICAL = 0.17;
/** m: o ponto de onde sai a luz fica um pouco à frente da lataria (o próprio carro não se ilumina) */
const AVANCO_LUZ = 0.2;

export class Farois {
    /** null = segue o automático; true/false = o jogador ligou ou desligou com a tecla L */
    private forcado: boolean | null = null;
    private acesoAgora = false;
    private readonly tmp = new THREE.Vector3();
    private readonly eixoX = new THREE.Vector3();
    private readonly eixoY = new THREE.Vector3();
    private readonly eixoZ = new THREE.Vector3();

    constructor(private readonly u: UniformsCompartilhados, private readonly config = GAME_CONFIG) {}

    /** tecla L: inverte o estado atual (e para de seguir o automático) */
    alternar() { this.forcado = !this.acesoAgora; }

    get aceso() { return this.acesoAgora; }

    /**
     * @param chassi matriz do chassi no mundo (x = lado, y = cima, z = frente)
     * @param caixa caixa do carro no espaço do chassi
     * @param camera posição da câmera (os shaders recebem tudo relativo a ela)
     * @param escuro 0 = dia claro, 1 = noite
     * @param ativo false no estilo low poly (sem faróis)
     */
    atualizar(chassi: THREE.Matrix4, caixa: THREE.Box3, camera: THREE.Vector3, escuro: number, ativo: boolean) {
        const f = this.config.farois;
        const automatico = f.automatico && escuro > 0.5;
        // o automático volta a valer quando concorda com o que o jogador escolheu (o dia virou ou a noite chegou)
        if (this.forcado !== null && this.forcado === automatico) this.forcado = null;
        const aceso = ativo && (this.forcado ?? automatico);
        this.acesoAgora = aceso;

        const p = this.u.uFarolParam.value as THREE.Vector4;
        if (!aceso || caixa.isEmpty()) { p.x = 0; return; }

        // os dois faróis: nos cantos da frente da caixa do carro, à altura do para-choque
        const lx = caixa.max.x - caixa.min.x, ly = caixa.max.y - caixa.min.y;
        const cx = (caixa.max.x + caixa.min.x) / 2;
        const pos = this.u.uFarolPos.value as THREE.Vector3[];
        for (let i = 0; i < 2; ++i) {
            this.tmp.set(cx + (i === 0 ? -0.33 : 0.33) * lx, caixa.min.y + 0.42 * ly, caixa.max.z + AVANCO_LUZ).applyMatrix4(chassi);
            pos[i].set(this.tmp.x - camera.x, this.tmp.y - camera.y, this.tmp.z - camera.z);
        }
        // direção do chassi, um pouco para baixo
        chassi.extractBasis(this.eixoX, this.eixoY, this.eixoZ);
        this.eixoX.normalize(); this.eixoY.normalize(); this.eixoZ.normalize();
        (this.u.uFarolFrente.value as THREE.Vector3).copy(this.eixoZ).addScaledVector(this.eixoY, -INCLINACAO_FEIXE).normalize();
        (this.u.uFarolDireita.value as THREE.Vector3).copy(this.eixoX);
        const abertura = Math.min(80, Math.max(1, f.abertura)) * Math.PI / 180;
        p.set(Math.max(0, f.intensidade) * (0.15 + 0.85 * escuro), Math.max(1, f.alcance), Math.tan(abertura), ABERTURA_VERTICAL);
    }
}
