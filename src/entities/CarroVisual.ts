// CarroVisual.ts - parte visual do carro (three.js): chassi, rodas, modelo .glb e suas matrizes.
// A física continua em Veiculo; aqui só se decide COMO o carro aparece na cena.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GAME_CONFIG } from '@/core/config';
import type { Veiculo } from './Veiculo';
import type { Mat4 } from '@/graphics/Mat4';
import { geometriaDe, subdividirMalha } from '@/graphics/Malha';
import { detectarRodas } from './detectarRodas';
import { Farois } from './Farois';
import { ligarSombraDoJogo, criarUniformsAmassados, criarMaterialChassi, MAX_AMASSADOS, type UniformsCompartilhados } from '@/graphics/materialPrincipal';

/** m: lado máximo dos triângulos do chassi vermelho (mais vértices para os amassados deformarem) */
const TAMANHO_SUBDIVISAO_CHASSI = 0.12;

const ROT_RODA_GLB = new THREE.Matrix4().makeRotationZ(-Math.PI / 2);
const OFFSET_BASE_MODELO_Y = -0.38;   // m

/** medidas das rodas lidas do .glb, em unidades do modelo (antes da escala que o ajusta ao carro) */
interface MedidasRodasModelo {
    bitola: number;          // distância entre as rodas esquerda/direita (centro a centro)
    entreEixos: number;      // distância entre o eixo dianteiro e o traseiro
    raio: number;
    larguraPneu: number;
    deslocZ: number;         // centro das rodas (em z) menos o centro da carroceria
    alturaCentro: number;    // altura do centro das rodas acima da base da carroceria
}

/** valores estimados para a config (metros), a partir das rodas do .glb */
export interface MedidasEstimadas {
    comprimentorodas: number;
    largurarodas: number;
    offsetchassi: number;
    alturachao: number;
    raio: number;
    larguraRoda: number;
}

/** libera geometrias, materiais e texturas de um modelo carregado (o que o GLTFLoader criou) */
function liberarModelo(raiz: THREE.Object3D) {
    raiz.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry?.dispose();
        const materiais = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of materiais) {
            if (!mat) continue;
            for (const valor of Object.values(mat)) {
                if (valor && (valor as THREE.Texture).isTexture) (valor as THREE.Texture).dispose();
            }
            mat.dispose();
        }
    });
}

/**
 * Os materiais PBR do .glb (MeshStandardMaterial) dependem da câmera (brilho/metal) e ignoram o specular/shininess
 * do jogo. Convertidos para Phong (Blinn-Phong, como o shader do jogo) o carro reage à mesma luz que o resto.
 * Perde-se metalness/roughness; cor, textura, normal map, emissivo e transparência são mantidos.
 * Ponha `false` para manter os materiais originais do arquivo.
 */
const CONVERTER_MATERIAIS_PARA_PHONG = true;

function paraPhong(orig: THREE.Material): THREE.Material {
    const o = orig as THREE.MeshStandardMaterial;
    if (!o.isMeshStandardMaterial) return orig;   // inclui MeshPhysicalMaterial
    const m = new THREE.MeshPhongMaterial({
        name: o.name, color: o.color, map: o.map, vertexColors: o.vertexColors,
        side: o.side, transparent: o.transparent, opacity: o.opacity, depthWrite: o.depthWrite,
        alphaMap: o.alphaMap, alphaTest: o.alphaTest,
        emissive: o.emissive, emissiveMap: o.emissiveMap, emissiveIntensity: o.emissiveIntensity,
        normalMap: o.normalMap, aoMap: o.aoMap, aoMapIntensity: o.aoMapIntensity,
    });
    m.normalScale.copy(o.normalScale);
    return m;
}

/**
 * Convenção de cor do jogo: valores crus, sem decodificar sRGB para linear. O GLTFLoader entrega cor, emissivo e
 * texturas já decodificados (linear); aqui voltamos ao valor original, para o carro responder à luz exatamente como o
 * terreno e a pista (ver Renderer: a saída também não codifica em sRGB).
 */
function usarCoresCruas(m: THREE.Material) {
    const s = m as THREE.MeshPhongMaterial;
    s.color?.convertLinearToSRGB();
    s.emissive?.convertLinearToSRGB();
    for (const t of [s.map, s.emissiveMap]) {
        if (!t) continue;
        t.colorSpace = THREE.NoColorSpace;   // sem decodificação ao amostrar a textura
        t.needsUpdate = true;
    }
}

export class CarroVisual {
    private readonly chassi = new THREE.Group();
    private readonly chassiProcedural: THREE.Mesh;
    private readonly rodasProcedurais: THREE.Mesh[] = [];

    // modo .glb: cada roda do modelo é extraída para um wrapper que segue a física
    private readonly rodasGLBGroup = new THREE.Group();
    private rodasGLB: (THREE.Group | null)[] = [null, null, null, null];
    private raiosOriginaisGLB: number[] = [1, 1, 1, 1];
    private largurasOriginaisGLB: number[] = [0, 0, 0, 0];
    private medidasRodasModelo: MedidasRodasModelo | null = null;

    private modeloAtual: THREE.Object3D | null = null;
    private bboxOriginal = new THREE.Box3();
    private modeloGLBCache: THREE.Group | null = null;
    private descartado = false;
    private rodasVisiveis: boolean;
    private wireframe = false;
    private readonly materiaisPhong = new Set<THREE.MeshPhongMaterial>();

    // temporários reutilizados a cada frame (evita alocar no loop)
    private readonly tmpEscala = new THREE.Vector3();
    private readonly tmpV = new THREE.Vector3();

    /** amassados do .glb, no referencial do chassi (x = direita, z = frente): centro na borda, direção para dentro */
    private amassados: { x: number; z: number; dx: number; dz: number; prof: number; raio: number }[] = [];
    private readonly uAmassados = criarUniformsAmassados();          // .glb: no mundo
    private readonly uAmassadosChassi = criarUniformsAmassados();    // carro vermelho: no espaço do chassi
    private readonly matChassi: THREE.ShaderMaterial;
    private reparosVistos = 0;
    readonly farois: Farois;
    private readonly caixaTmp = new THREE.Box3();
    /** cópias dos materiais das rodas do .glb (sem amassados), liberadas quando as rodas saem */
    private readonly materiaisRoda: THREE.Material[] = [];

    constructor(
        scene: THREE.Scene,
        private readonly veiculo: Veiculo,
        material: THREE.Material,
        private readonly uniforms: UniformsCompartilhados,
        private readonly config = GAME_CONFIG,
    ) {
        this.rodasVisiveis = config.opcoes.rodasVisiveis;

        this.chassi.matrixAutoUpdate = false;
        this.chassi.frustumCulled = false;
        scene.add(this.chassi);

        this.rodasGLBGroup.matrixAutoUpdate = false;
        scene.add(this.rodasGLBGroup);

        this.matChassi = criarMaterialChassi(uniforms, this.uAmassadosChassi);
        this.chassiProcedural = new THREE.Mesh(this.geometriaChassi(), this.matChassi);
        this.chassiProcedural.frustumCulled = false;
        this.chassiProcedural.matrixAutoUpdate = true;
        this.chassi.add(this.chassiProcedural);
        this.farois = new Farois(uniforms, config);

        const geoRoda = geometriaDe(veiculo.gerarMalhaRoda());
        for (let i = 0; i < 4; ++i) {
            const m = new THREE.Mesh(geoRoda, material);
            m.frustumCulled = false;
            m.matrixAutoUpdate = false;
            this.rodasProcedurais.push(m);
            scene.add(m);
        }
        this.atualizarVisibilidadeRodas();
    }

    // ---------- carregamento do modelo .glb ----------

    /** carrega o modelo padrão (opcional: se não existir, o carro procedural continua) */
    carregarModeloPadrao(url = './carro.glb') {
        new GLTFLoader().load(url, (gltf) => {
            if (this.descartado) return;
            this.prepararModelo(gltf.scene);
            this.modeloGLBCache = gltf.scene;
        }, undefined, () => { console.log('carro.glb não encontrado em /public.'); });
    }

    /** lê um .glb enviado pelo usuário e o guarda como modelo atual (lança erro se falhar) */
    async importarArquivo(arquivo: File) {
        const buffer = await arquivo.arrayBuffer();
        const gltf = await new GLTFLoader().parseAsync(buffer, '');
        if (this.descartado) return;
        this.prepararModelo(gltf.scene);
        const anterior = this.modeloGLBCache;
        this.modeloGLBCache = gltf.scene;
        if (anterior) liberarModelo(anterior);
    }

    // ---------- troca entre carro procedural e modelo .glb ----------

    /** mostra o modelo guardado (se houver); sem modelo, o chassi fica vazio */
    aplicarModeloEmCache() {
        this.limparChassi();
        if (this.modeloGLBCache) this.aplicarModelo(this.modeloGLBCache.clone());
    }

    /** volta para o carro procedural */
    mostrarProcedural() {
        this.limparChassi();
        this.modeloAtual = null;
        this.limparRodasGLB();
        this.atualizarVisibilidadeRodas();

        this.chassiProcedural.geometry.dispose();
        this.chassiProcedural.geometry = this.geometriaChassi();
        this.chassi.add(this.chassiProcedural);
        this.amassados = [];
    }

    /** liga/desliga o wireframe também nos materiais do modelo .glb (os procedurais seguem o material do jogo) */
    setWireframe(ativo: boolean) {
        this.wireframe = ativo;
        this.matChassi.wireframe = ativo;
        this.aplicarWireframe();
    }

    /** mostra/esconde as rodas (as procedurais ou as do modelo .glb, conforme o modo atual) */
    setRodasVisiveis(visiveis: boolean) {
        this.rodasVisiveis = visiveis;
        this.atualizarVisibilidadeRodas();
    }

    /** reconstrói a geometria das rodas (após mudar raio, largura ou segmentos) */
    reconstruirRodas() {
        const geoRoda = geometriaDe(this.veiculo.gerarMalhaRoda());
        this.rodasProcedurais[0]?.geometry.dispose();
        this.rodasProcedurais.forEach((m) => { m.geometry = geoRoda; });
    }

    /** o painel mudou dimensões/rodas: reajusta o modelo (ou recria o chassi procedural) e as rodas */
    atualizarDimensoes() {
        if (this.modeloAtual) {
            this.ajustarModeloAoCarro();
        } else {
            this.chassiProcedural.geometry.dispose();
            this.chassiProcedural.geometry = this.geometriaChassi();
        }
        this.reconstruirRodas();
    }

    // ---------- frame ----------

    /** copia a pose da física (chassi e 4 rodas) para os objetos da cena */
    atualizar() {
        const luz = this.config.luz.parametros;
        for (const m of this.materiaisPhong) {
            m.shininess = luz.shininess;
            m.specular.setScalar(luz.intensidadeEspecular);
        }

        this.aplicarMatriz(this.chassi, this.veiculo.matrizChassi());
        this.atualizarAmassados();

        this.veiculo.matrizesRodas().forEach((m, i) => {
            const wrapper = this.rodasGLB[i];
            if (wrapper) {
                const fator = this.config.carro.rodas.raio / Math.max(0.001, this.raiosOriginaisGLB[i]);
                wrapper.matrix.fromArray(m.m).multiply(ROT_RODA_GLB).scale(this.tmpEscala.set(fator, fator, fator));
                wrapper.matrixWorldNeedsUpdate = true;
            } else {
                this.aplicarMatriz(this.rodasProcedurais[i], m);
            }
        });
    }

    /** caixa do carro visível (o .glb ou o chassi vermelho) no espaço do chassi */
    private caixaLocal(out: THREE.Box3): THREE.Box3 {
        if (this.modeloAtual && !this.bboxOriginal.isEmpty()) {
            this.modeloAtual.updateMatrix();
            return out.copy(this.bboxOriginal).applyMatrix4(this.modeloAtual.matrix);
        }
        const g = this.chassiProcedural.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        return out.copy(g.boundingBox!);
    }

    /** faróis (ver Farois.ts); chamar depois de atualizar() */
    atualizarFarois(camera: THREE.Vector3, escuro: number, ativo: boolean) {
        this.farois.atualizar(this.chassi.matrix, this.caixaLocal(this.caixaTmp), camera, escuro, ativo);
    }

    dispose() {
        this.descartado = true;
        this.matChassi.dispose();
        if (this.modeloGLBCache) liberarModelo(this.modeloGLBCache);
        this.modeloGLBCache = null;
    }

    // ---------- amassados ----------

    /** malha do chassi vermelho, subdividida para os amassados */
    private geometriaChassi() {
        return geometriaDe(subdividirMalha(this.veiculo.gerarMalhaChassi(), TAMANHO_SUBDIVISAO_CHASSI));
    }

    /** consome as batidas da física, guarda os amassados e passa para o shader na pose atual do chassi */
    private atualizarAmassados() {
        const cfg = this.config.amassados, imp = this.veiculo.impactos;
        if (this.veiculo.reparos !== this.reparosVistos) { this.reparosVistos = this.veiculo.reparos; this.amassados = []; }
        const ativo = cfg.ligado;
        if (!ativo) this.amassados = [];
        if (ativo) {
            const offZ = this.config.carro.dimensoes.offsetchassi ?? 0;
            const vMin = Math.max(0, cfg.velocidadeMinima) / 3.6;
            for (const b of imp) {
                if (b.vel <= vMin) continue;
                const v = b.vel - vMin;
                const prof = Math.max(0, cfg.forca) * 0.012 * v;
                if (prof < 0.005) continue;
                const raio = Math.min(1.2, 0.4 + 0.025 * b.vel);
                const x = b.x, z = b.z - offZ;
                // batida perto de um amassado que já existe afunda o mesmo amassado
                const perto = this.amassados.find((a) => Math.hypot(a.x - x, a.z - z) < 0.35 * Math.max(a.raio, raio));
                if (perto) { perto.prof += prof; perto.raio = Math.max(perto.raio, raio); continue; }
                if (this.amassados.length >= MAX_AMASSADOS) {
                    // sem espaço: o mais raso dá lugar ao novo
                    let k = 0;
                    for (let i = 1; i < this.amassados.length; ++i) if (this.amassados[i].prof < this.amassados[k].prof) k = i;
                    this.amassados.splice(k, 1);
                }
                this.amassados.push({ x, z, dx: -b.nx, dz: -b.nz, prof, raio });
            }
        }
        imp.length = 0;

        // carro vermelho: os amassados já estão no espaço do chassi
        const uc = this.uAmassadosChassi;
        uc.uAmassN.value = this.modeloAtual ? 0 : this.amassados.length;
        uc.uAmassMax.value = Math.max(0, cfg.profundidadeMax);
        this.amassados.forEach((a, i) => {
            uc.uAmassPos.value[i].set(a.x, 0, a.z, a.prof);
            uc.uAmassDir.value[i].set(a.dx, 0, a.dz, a.raio);
        });

        const u = this.uAmassados;
        u.uAmassN.value = this.modeloAtual ? this.amassados.length : 0;
        u.uAmassMax.value = Math.max(0, cfg.profundidadeMax);
        if (!this.modeloAtual || !this.amassados.length) return;
        const m = this.chassi.matrix;
        u.uAmassUp.value.set(0, 1, 0).transformDirection(m);
        this.amassados.forEach((a, i) => {
            this.tmpV.set(a.x, 0, a.z).applyMatrix4(m);
            u.uAmassPos.value[i].set(this.tmpV.x, this.tmpV.y, this.tmpV.z, a.prof);
            this.tmpV.set(a.dx, 0, a.dz).transformDirection(m);
            u.uAmassDir.value[i].set(this.tmpV.x, this.tmpV.y, this.tmpV.z, a.raio);
        });
    }

    // ---------- internos ----------

    private aplicarMatriz(obj: THREE.Object3D | undefined, m: Mat4) {
        if (!obj) return;
        obj.matrix.fromArray(m.m);
        obj.matrixWorldNeedsUpdate = true;
    }

    private atualizarVisibilidadeRodas() {
        const usandoRodasGLB = this.rodasGLB.some((r) => r);
        this.rodasProcedurais.forEach((m) => { m.visible = this.rodasVisiveis && !usandoRodasGLB; });
        this.rodasGLBGroup.visible = this.rodasVisiveis;
    }

    private limparChassi() {
        while (this.chassi.children.length > 0) this.chassi.remove(this.chassi.children[0]);
    }

    private limparRodasGLB() {
        while (this.rodasGLBGroup.children.length > 0) this.rodasGLBGroup.remove(this.rodasGLBGroup.children[0]);
        for (const m of this.materiaisRoda) { this.materiaisPhong.delete(m as THREE.MeshPhongMaterial); m.dispose(); }
        this.materiaisRoda.length = 0;
        this.rodasGLB = [null, null, null, null];
        this.raiosOriginaisGLB = [1, 1, 1, 1];
        this.largurasOriginaisGLB = [0, 0, 0, 0];
        this.medidasRodasModelo = null;
    }

    private aplicarModelo(modelo: THREE.Object3D) {
        this.limparChassi();
        this.limparRodasGLB();
        this.amassados = [];

        modelo.position.set(0, 0, 0);
        modelo.rotation.set(0, 0, 0);
        modelo.scale.set(1, 1, 1);
        modelo.updateMatrixWorld(true);

        // rodas: primeiro pelos nomes wheelFL/FR/RL/RR; sem eles, a detecção automática (outros nomes, ou forma e posição)
        let rodas: (THREE.Object3D | null)[] = ['wheelfl', 'wheelfr', 'wheelrl', 'wheelrr'].map((nome) => this.encontrarPorNome(modelo, nome));
        if (rodas.every((r) => r)) {
            console.log('rodas do .glb: pelos nomes wheelFL/FR/RL/RR');
        } else {
            const detectadas = detectarRodas(modelo);
            if (detectadas) {
                rodas = detectadas.rodas;
                console.log(`rodas do .glb: ${detectadas.metodo}`);
            } else {
                console.warn('rodas do .glb: não encontradas (nem pelos nomes, nem pela forma); o carro usa as rodas do jogo');
            }
        }
        let centros: THREE.Vector3[] | null = null;
        if (rodas.every((r) => r)) {
            // 1. onde cada roda está no modelo: decide em qual roda da física ela entra (o nome só serve para achá-la)
            centros = (rodas as THREE.Object3D[]).map((r) => new THREE.Box3().setFromObject(r).getCenter(new THREE.Vector3()));
            const slots = this.slotsPorPosicao(centros);
            // 2. extrair as rodas ANTES de medir o carro
            (rodas as THREE.Object3D[]).forEach((r, i) => this.extrairRoda(r, slots[i]));
            // 3. só agora medimos a caixa do carro (sem as rodas)
            modelo.updateMatrixWorld(true);
            centros = slots.map((_, slot) => centros![slots.indexOf(slot)]);   // reordena por slot da física
        }

        this.atualizarVisibilidadeRodas();  // com rodas extraídas do .glb, as procedurais ficam escondidas

        this.bboxOriginal = new THREE.Box3().setFromObject(modelo);
        if (centros) this.medirRodas(centros);
        this.modeloAtual = modelo;
        this.ajustarModeloAoCarro();

        modelo.matrixAutoUpdate = true;
        this.chassi.add(modelo);
        this.aplicarWireframe();
    }

    /** ajustes para qualquer modelo carregado: sem luzes embutidas, sem culling e materiais no padrão do jogo */
    private prepararModelo(modelo: THREE.Object3D) {
        this.materiaisPhong.clear();

        // luzes do arquivo (KHR_lights_punctual) viram "sóis" extras que andam junto com o carro
        const luzes: THREE.Object3D[] = [];
        modelo.traverse((o) => { if ((o as THREE.Light).isLight) luzes.push(o); });
        luzes.forEach((l) => l.removeFromParent());

        const convertidos = new Map<THREE.Material, THREE.Material>();
        const converter = (mat: THREE.Material) => {
            if (!CONVERTER_MATERIAIS_PARA_PHONG) return mat;
            let novo = convertidos.get(mat);
            if (!novo) {
                novo = paraPhong(mat);
                convertidos.set(mat, novo);
                if (novo !== mat) mat.dispose();
            }
            return novo;
        };

        const cruas = new WeakSet<THREE.Material>();   // um material pode estar em vários meshes: converte uma vez só
        modelo.traverse((child) => {
            const mesh = child as THREE.Mesh;
            if (!mesh.isMesh) return;
            mesh.frustumCulled = false;
            mesh.material = Array.isArray(mesh.material) ? mesh.material.map(converter) : converter(mesh.material);
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const m of mats) {
                if ((m as THREE.MeshPhongMaterial).isMeshPhongMaterial) this.materiaisPhong.add(m as THREE.MeshPhongMaterial);
                if (!cruas.has(m)) { cruas.add(m); usarCoresCruas(m); ligarSombraDoJogo(m, this.uniforms, this.uAmassados); }
            }
        });
    }

    private aplicarWireframe() {
        for (const raiz of [this.modeloAtual, this.rodasGLBGroup]) {
            raiz?.traverse((o) => {
                const mesh = o as THREE.Mesh;
                if (!mesh.isMesh) return;
                const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
                for (const m of mats) (m as THREE.MeshPhongMaterial).wireframe = this.wireframe;
            });
        }
    }

    private encontrarPorNome(modelo: THREE.Object3D, nomeBuscado: string): THREE.Object3D | null {
        const normalizar = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
        const busca = normalizar(nomeBuscado);
        let encontrada: THREE.Object3D | null = null;
        modelo.traverse((child) => {
            if (!encontrada && normalizar(child.name).includes(busca)) encontrada = child;
        });
        return encontrada;
    }

    /**
     * tira a roda do modelo, centraliza seu pivô e a coloca num wrapper controlado pela física.
     * A orientação e a escala que a roda tinha DENTRO do modelo são preservadas (inclusive escala negativa/espelhada):
     * em muitos .glb as rodas de um lado são a mesma malha girada 180° ou espelhada, e zerar a rotação deixava
     * o lado de fora (aro) de algumas rodas virado para dentro do carro.
     */
    private extrairRoda(r: THREE.Object3D, indice: number) {
        // transformação da roda em relação à raiz do modelo (a raiz está na identidade, então matrixWorld serve)
        const pos = new THREE.Vector3();
        const quat = new THREE.Quaternion();
        const escala = new THREE.Vector3();
        r.matrixWorld.decompose(pos, quat, escala);

        const wrapper = new THREE.Group();
        wrapper.matrixAutoUpdate = false;
        wrapper.add(r);   // remove do modelo

        // mantém rotação/escala originais, só descarta a posição
        r.position.set(0, 0, 0);
        r.quaternion.copy(quat);
        r.scale.copy(escala);
        wrapper.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(r);
        const size = new THREE.Vector3();
        box.getSize(size);
        this.raiosOriginaisGLB[indice] = Math.max(size.x, size.y, size.z) / 2;
        this.largurasOriginaisGLB[indice] = size.x;   // eixo da roda = X do carro

        // centraliza o pivô no centro da caixa (no espaço do wrapper), sem mexer na geometria compartilhada
        const centro = new THREE.Vector3();
        box.getCenter(centro);
        r.position.copy(centro).negate();
        r.updateMatrixWorld(true);

        // a roda não amassa: os materiais dela (que podem ser os mesmos da carroceria) viram cópias só com a sombra
        r.traverse((o) => {
            const mesh = o as THREE.Mesh;
            if (!mesh.isMesh) return;
            const copiar = (mat: THREE.Material) => {
                const c = mat.clone();
                this.materiaisRoda.push(c);
                ligarSombraDoJogo(c, this.uniforms);
                if ((c as THREE.MeshPhongMaterial).isMeshPhongMaterial) this.materiaisPhong.add(c as THREE.MeshPhongMaterial);
                return c;
            };
            mesh.material = Array.isArray(mesh.material) ? mesh.material.map(copiar) : copiar(mesh.material);
        });

        this.rodasGLBGroup.add(wrapper);
        this.rodasGLB[indice] = wrapper;
    }

    /**
     * Slot da física de cada roda do modelo, pela POSIÇÃO e não pelo nome.
     * A física usa 0 = (-x, frente), 1 = (+x, frente), 2 = (-x, trás), 3 = (+x, trás), com a frente em +z.
     * No glTF o carro olha para +z e a esquerda dele fica em +x, ou seja, o lado oposto ao que os nomes
     * (wheelFL...) sugeriam para a física: casar pelo nome punha cada roda do lado errado, com o aro para dentro.
     */
    private slotsPorPosicao(centros: THREE.Vector3[]): number[] {
        const mx = centros.reduce((a, c) => a + c.x, 0) / centros.length;
        const mz = centros.reduce((a, c) => a + c.z, 0) / centros.length;
        const slots = centros.map((c) => (c.z >= mz ? 0 : 2) + (c.x >= mx ? 1 : 0));
        // posições ambíguas (duas rodas no mesmo slot): mantém a ordem dos nomes
        return new Set(slots).size === 4 ? slots : [0, 1, 2, 3];
    }

    /** guarda as medidas das rodas no espaço do modelo (centros já ordenados por slot da física) */
    private medirRodas(c: THREE.Vector3[]) {
        const bbox = this.bboxOriginal;
        if (bbox.isEmpty()) return;
        const centroCarro = bbox.getCenter(new THREE.Vector3());
        const media = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
        this.medidasRodasModelo = {
            bitola: media([Math.abs(c[1].x - c[0].x), Math.abs(c[3].x - c[2].x)]),
            entreEixos: media([Math.abs(c[0].z - c[2].z), Math.abs(c[1].z - c[3].z)]),
            raio: media(this.raiosOriginaisGLB),
            larguraPneu: media(this.largurasOriginaisGLB),
            deslocZ: media(c.map((v) => v.z)) - centroCarro.z,
            alturaCentro: media(c.map((v) => v.y)) - bbox.min.y,
        };
    }

    /**
     * Estima, a partir das rodas do .glb atual, os valores da config que alinham as rodas da física com as do modelo
     * (na escala atual, que vem de dimensoes.comprimento). null se o modelo não tem as 4 rodas.
     */
    medidasEstimadas(): MedidasEstimadas | null {
        const m = this.medidasRodasModelo;
        if (!m || !this.modeloAtual || this.bboxOriginal.isEmpty()) return null;
        const size = this.bboxOriginal.getSize(new THREE.Vector3());
        const dimMaior = Math.max(size.z, size.x);
        const esc = dimMaior > 0 ? this.config.carro.dimensoes.comprimento / dimMaior : 1;
        const r3 = (v: number) => Math.round(v * 1000) / 1000;   // milímetros
        return {
            comprimentorodas: r3(m.entreEixos * esc),
            largurarodas: r3(m.bitola * esc),
            // a carroceria fica em offsetchassi (z) em relação ao centro das rodas da física
            offsetchassi: r3(-m.deslocZ * esc),
            // em ajustarModeloAoCarro, o centro das rodas do modelo cai em y = 0 (centro das rodas da física) quando:
            alturachao: r3(Math.max(0.005, -OFFSET_BASE_MODELO_Y - m.alturaCentro * esc)),
            raio: r3(m.raio * esc),
            larguraRoda: r3(Math.max(0.01, m.larguraPneu * esc)),
        };
    }

    /** escala o modelo para o comprimento configurado e o centraliza sobre o chassi */
    private ajustarModeloAoCarro() {
        if (!this.modeloAtual || this.bboxOriginal.isEmpty()) return;
        const size = new THREE.Vector3();
        this.bboxOriginal.getSize(size);

        const dimMaior = Math.max(size.z, size.x);
        const escala = dimMaior > 0 ? this.config.carro.dimensoes.comprimento / dimMaior : 1;
        this.modeloAtual.scale.setScalar(escala);

        const centro = new THREE.Vector3();
        this.bboxOriginal.getCenter(centro);
        this.modeloAtual.position.set(
            -centro.x * escala,
            -this.bboxOriginal.min.y * escala + OFFSET_BASE_MODELO_Y + this.config.carro.dimensoes.alturachao,
            -centro.z * escala,
        );
    }
}