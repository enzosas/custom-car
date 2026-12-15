// CamadaCartoes.ts — uma camada de vegetação em cartões do estilo retro (moitas, grama alta): o sorteio por chunk
// (Moitas), o mesh instanciado, os buffers de instância e a foto. Cada camada tem a sua foto em public/texturas/ e a
// sua seção em config.grama; a cor de cada cartão é a da grama sob ele (ver fragmentMoita em shaders.ts).
import * as THREE from 'three';
import { GAME_CONFIG } from '@/core/config';
import { Moitas, gerarGeometriaMoita, type TipoCartoes } from './Moitas';
import { carregarTexturaMoita } from '@/graphics/texturasPS2';

function enviar(attr: THREE.BufferAttribute, usados: number) {
    if (usados <= 0) return;
    attr.clearUpdateRanges();
    attr.addUpdateRange(0, usados * attr.itemSize);
    attr.needsUpdate = true;
}

export class CamadaCartoes {
    readonly sistema: Moitas;
    readonly mesh: THREE.InstancedMesh;
    private attr!: THREE.InstancedBufferAttribute;
    private corAttr!: THREE.InstancedBufferAttribute;
    private lote = new Float32Array(0);
    private loteCor = new Float32Array(0);
    private temFoto = false;
    /** seleção guardada: refeita só quando a câmera anda alguns metros, o alcance muda ou chunks entram/saem */
    private ultimaSelecao = { x: NaN, z: NaN, alcance: -1, versao: -1, n: 0 };

    constructor(
        readonly tipo: TipoCartoes,
        /** arquivo em public/texturas/ */
        readonly arquivo: string,
        private readonly mat: THREE.ShaderMaterial,
        private aspecto: number,
        sal: number,
        private readonly config = GAME_CONFIG,
    ) {
        this.sistema = new Moitas(tipo, sal, config);
        this.mesh = new THREE.InstancedMesh(new THREE.BufferGeometry(), mat, 1);
        this.mesh.frustumCulled = false;
        this.mesh.count = 0;
        this.mesh.visible = false;
        this.reconstruirGeometria();
        this.garantirCapacidade(256);
    }

    private get cfg() { return this.config.grama[this.tipo]; }

    /** carrega a foto; sem o arquivo, a camada fica vazia */
    async carregarFoto() {
        const f = await carregarTexturaMoita(this.arquivo);
        if (!f) return;
        const u = this.mat.uniforms;
        u.uTexMoita.value = f.textura;
        (u.uTamMoita.value as THREE.Vector2).set(f.largura, f.altura);
        (u.uCorMediaMoita.value as THREE.Vector3).set(f.media[0], f.media[1], f.media[2]);
        this.aspecto = f.largura / f.altura;
        this.reconstruirGeometria();
        this.temFoto = true;
        console.log(`${this.tipo} carregada de texturas/${this.arquivo}`);
    }

    /** refaz os cartões (altura, número de cartões ou proporção da foto mudou) */
    reconstruirGeometria() {
        const g = gerarGeometriaMoita(this.cfg.altura, this.aspecto, this.cfg.cartoes);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(g.positions, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(g.normals, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(g.uvs, 2));
        geo.setIndex(new THREE.BufferAttribute(g.indices, 1));
        this.mesh.geometry.dispose();
        this.mesh.geometry = geo;
    }

    private garantirCapacidade(qtd: number) {
        if (this.attr && qtd <= this.lote.length / 16) return;
        const cap = Math.max(qtd, 256);
        this.lote = new Float32Array(cap * 16);
        this.attr = new THREE.InstancedBufferAttribute(this.lote, 16);
        this.attr.setUsage(THREE.DynamicDrawUsage);
        this.mesh.instanceMatrix = this.attr;
        this.ultimaSelecao.versao = -1;
        this.loteCor = new Float32Array(cap * 3);
        this.corAttr = new THREE.InstancedBufferAttribute(this.loteCor, 3);
        this.corAttr.setUsage(THREE.DynamicDrawUsage);
        this.mesh.instanceColor = this.corAttr;
    }

    /** escolhe os cartões perto da câmera (só no estilo retro e com a foto carregada) */
    atualizar(ref: { x: number; y: number; z: number }, estiloPS2: boolean) {
        const cfg = this.cfg;
        if (!estiloPS2 || !this.temFoto || cfg.quantidade <= 0) { this.mesh.count = 0; this.mesh.visible = false; return; }
        this.garantirCapacidade(Math.ceil(this.sistema.quantidade * 1.25) + 64);
        const alcance = Math.max(10, cfg.alcance);
        const s = this.ultimaSelecao;
        const dx = ref.x - s.x, dz = ref.z - s.z;
        if (s.versao !== this.sistema.versao || s.alcance !== alcance || !(dx * dx + dz * dz < 2.5 * 2.5)) {
            s.n = this.sistema.selecionar(ref, alcance, this.lote, this.loteCor);
            s.x = ref.x; s.z = ref.z; s.alcance = alcance; s.versao = this.sistema.versao;
            enviar(this.attr, s.n);
            enviar(this.corAttr, s.n);
        }
        const n = s.n;
        this.mesh.count = n;
        this.mesh.visible = n > 0;
        const u = this.mat.uniforms;
        u.uCorFotoMoita.value = Math.max(0, Math.min(1, cfg.corFoto));
        u.uBrilhoMoita.value = Math.max(0, cfg.brilho);
        u.uAlcanceMoita.value = alcance;
    }
}
