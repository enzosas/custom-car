// ShadowMap.ts — mapa de sombras direcional (ortográfico, caixa de 2 * RAIO_SOMBRA metros em volta do alvo).
//
//  - resolução padrão 2048x2048 com caixa de 120 m (mesma nitidez do original 4096 com caixa de 240 m,
//    mas 4x menos pixels para desenhar e para amostrar);
//  - "texel snapping": a caixa da luz anda em passos de exatamente 1 texel, então a sombra não tremula quando o
//    carro se move;
//  - tudo é RELATIVO À ORIGEM DA SOMBRA (o alvo, arredondado para float32). Longe de (0,0,0) as matrizes com posições
//    absolutas perdem precisão em float32 e a sombra/iluminação pisca. As contas com números grandes são feitas
//    aqui, em dupla precisão, e só valores pequenos chegam ao shader.
import * as THREE from 'three';
import type { UniformsCompartilhados } from './materialPrincipal';
import { criarMaterialProfundidade, criarMaterialProfundidadeArvore } from './materialPrincipal';

/** lado do mapa em texels. 2048 é um bom equilíbrio; use 1024 em aparelhos fracos ou 4096 para a qualidade máxima. */
export const TAMANHO_SOMBRA = 2048;

/**
 * meia largura da caixa ortográfica (a caixa cobre 2 * RAIO_SOMBRA metros).
 * Resolução da sombra = 2 * RAIO_SOMBRA / TAMANHO_SOMBRA metros por texel (60 e 2048 => ~6 cm, igual ao
 * 120 m e 4096 do original). Menor raio = sombra mais nítida, porém com menos alcance. O shader faz o fade da
 * sombra nas bordas da caixa, então não precisa mexer lá ao trocar este valor.
 */
export const RAIO_SOMBRA = 60;    // m: valor inicial; o painel muda com opcoes.alcanceSombra

/** camada do three dos cartões de árvore do estilo PS2: a passada de sombra os separa do resto (material de profundidade com alpha test) */
export const CAMADA_ARVORE_PS2 = 1;
/** árvore híbrida do estilo retro (LOD 0): só a câmera principal a vê; no mapa de sombras entram os cartões em cruz */
export const CAMADA_ARVORE_HIBRIDA = 2;
const DISTANCIA_LUZ = 180;        // m

export class ShadowMap {
    largura: number;
    altura: number;
    alvo: THREE.WebGLRenderTarget;
    /** meia largura atual da caixa (opcoes.alcanceSombra); começa em RAIO_SOMBRA */
    private raio = RAIO_SOMBRA;
    readonly materialProfundidade: THREE.ShaderMaterial;
    /** cartões de árvore do estilo PS2 (alpha test): desenhados numa segunda passada, só os meshes da camada CAMADA_ARVORE_PS2 */
    readonly materialProfundidadeArvore: THREE.ShaderMaterial;

    /** luz * vista relativa à origem: transforma (posição - origem) em coordenadas do mapa */
    readonly lightSpaceRel = new THREE.Matrix4();
    /** centro do mapa, arredondado para float32: o shader de profundidade subtrai exatamente este valor */
    readonly origem = new THREE.Vector3();

    private readonly proj = new THREE.Matrix4();
    private readonly view = new THREE.Matrix4();
    private readonly snap = new THREE.Matrix4();
    private readonly tmpT = new THREE.Matrix4();
    private readonly dir = new THREE.Vector3();
    private readonly lightPos = new THREE.Vector3();
    private readonly zero = new THREE.Vector3();
    private readonly cima = new THREE.Vector3(0, 1, 0);
    /** tamanho de um texel em metros */
    private texelMundo: number;

    constructor(private uniforms: UniformsCompartilhados, w = TAMANHO_SOMBRA, h = w) {
        this.largura = w; this.altura = h;
        this.alvo = this.criarAlvo(w, h);
        this.materialProfundidade = criarMaterialProfundidade(uniforms);
        this.materialProfundidadeArvore = criarMaterialProfundidadeArvore(uniforms);

        this.proj.makeOrthographic(-this.raio, this.raio, this.raio, -this.raio, 0.1, 400);
        this.texelMundo = (2 * this.raio) / w;
    }

    /**
     * Alcance (meia largura da caixa, em metros) e lado do mapa em texels. Barato quando nada muda: pode ser
     * chamado todo frame. Mais alcance com a mesma resolução = sombra menos nítida; o lado é arredondado para potência de 2.
     */
    configurar(alcance: number, lado: number) {
        const raio = Math.min(800, Math.max(10, alcance));
        const tam = Math.pow(2, Math.round(Math.log2(Math.min(8192, Math.max(512, lado)))));
        if (tam !== this.largura) {
            this.alvo.depthTexture?.dispose();
            this.alvo.dispose();
            this.largura = this.altura = tam;
            this.alvo = this.criarAlvo(tam, tam);
        }
        if (raio !== this.raio || tam !== this.largura || this.texelMundo !== (2 * raio) / tam) {
            this.raio = raio;
            this.proj.makeOrthographic(-raio, raio, raio, -raio, 0.1, 400);
            this.texelMundo = (2 * raio) / tam;
        }
    }

    private criarAlvo(w: number, h: number): THREE.WebGLRenderTarget {
        const depth = new THREE.DepthTexture(w, h);
        depth.format = THREE.DepthFormat;
        depth.type = THREE.UnsignedShortType;   // 16 bits: metade do tráfego de memória; passo de ~6 mm em 400 m, bem abaixo do bias
        depth.minFilter = THREE.NearestFilter;   // WebGL2 não filtra textura de profundidade sem compare
        depth.magFilter = THREE.NearestFilter;
        depth.wrapS = THREE.ClampToEdgeWrapping;
        depth.wrapT = THREE.ClampToEdgeWrapping;

        const alvo = new THREE.WebGLRenderTarget(w, h, {
            format: THREE.RedFormat,             // anexo de cor mínimo (só a profundidade interessa)
            type: THREE.UnsignedByteType,
            depthBuffer: true,
            depthTexture: depth,
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            generateMipmaps: false,
        });
        this.uniforms.uShadowMap.value = depth;
        this.uniforms.uShadowTexel.value.set(1 / w, 1 / h);
        return alvo;
    }

    /**
     * Prepara o desenho do mapa em torno de `targetPos` (chamar só quando for redesenhar o mapa).
     * A origem é o alvo em float32; o snapping alinha a grade de texels ao MUNDO (e não ao alvo), de modo que as
     * sombras fiquem paradas enquanto o carro anda.
     */
    atualizarMatriz(lightDir: THREE.Vector3, targetPos: THREE.Vector3) {
        const O = this.origem.set(Math.fround(targetPos.x), Math.fround(targetPos.y), Math.fround(targetPos.z));
        this.dir.copy(lightDir).normalize();

        // eixos x e y da luz (só rotação) e coordenadas ABSOLUTAS da origem nesses eixos, em dupla precisão
        this.view.lookAt(this.dir, this.zero, this.cima);
        const e = this.view.elements;
        const cx = e[0] * O.x + e[1] * O.y + e[2] * O.z;
        const cy = e[4] * O.x + e[5] * O.y + e[6] * O.z;
        const t = this.texelMundo;
        const sx = cx - Math.round(cx / t) * t;      // deslocamento (|s| <= t/2) que alinha a grade ao mundo
        const sy = cy - Math.round(cy / t) * t;

        // vista relativa à origem: a luz fica em dir * DISTANCIA_LUZ e olha para (0,0,0)
        this.lightPos.copy(this.dir).multiplyScalar(DISTANCIA_LUZ);
        this.view.lookAt(this.lightPos, this.zero, this.cima);
        this.view.setPosition(this.lightPos);
        this.view.invert();
        this.snap.makeTranslation(sx, sy, 0);
        this.view.premultiply(this.snap);

        this.lightSpaceRel.multiplyMatrices(this.proj, this.view);
        this.uniforms.uLightSpaceRel.value.copy(this.lightSpaceRel);
        this.uniforms.uOrigemSombra.value.copy(O);
    }

    /**
     * Passe principal: o shader só conhece posições relativas à câmera. Chamar todo frame (a câmera anda),
     * inclusive nos frames em que o mapa não foi redesenhado. cam - origem é uma subtração em dupla precisão.
     */
    atualizarParaCamera(cam: THREE.Vector3) {
        this.tmpT.makeTranslation(cam.x - this.origem.x, cam.y - this.origem.y, cam.z - this.origem.z);
        this.uniforms.uLightSpaceCam.value.multiplyMatrices(this.lightSpaceRel, this.tmpT);
    }

    dispose() { this.alvo.dispose(); this.alvo.depthTexture?.dispose(); this.materialProfundidade.dispose(); }
}