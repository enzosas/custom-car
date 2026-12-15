// GramaCamadas.ts — grama em camadas ("shell grass", estilo retro): os chunks de terreno perto da câmera são desenhados
// de novo várias vezes, cada cópia um pouco mais alta. Cada camada só mostra os pontos onde há um fio de grama alto o
// bastante (ver fragmentGramaCamadas em shaders.ts); empilhadas, as camadas formam um gramado contínuo que nasce do
// próprio chão, com a cor da paleta do terreno. Uma camada = uma instância do mesh do chunk (a altura vai na matriz).
//
// Além dos fios, a altura da grama depende de:
//  - um mapa em volta da câmera (textura, 2 canais): quanto de mata há no lugar (grama baixa e rala dentro da mata) e
//    a distância até a pista (grama aparada no acostamento). Calculado na CPU e atualizado aos poucos, só nas linhas e
//    colunas que entram no mapa quando a câmera anda (a textura é toroidal: o mundo se repete nela);
//  - o rastro do carro (outra textura toroidal, fina, em volta do carro): a grama deita onde o carro passa e levanta
//    devagar;
//  - a inclinação do chão e manchas de terra sem grama, calculadas no próprio shader.
// As camadas são desenhadas numa ordem em que qualquer prefixo fica espalhado na altura; longe da câmera só um prefixo
// é desenhado (menos camadas), perto todas.
import * as THREE from 'three';
import { GAME_CONFIG } from '@/core/config';
import type { UniformsCompartilhados } from '@/graphics/materialPrincipal';
import { vertexGramaCamadas, fragmentGramaCamadas } from '@/graphics/shaders';
import { carregarTexturaTerra } from '@/graphics/texturasPS2';

/** chunks com camadas ao mesmo tempo (os mais próximos da câmera) */
const MAX_CHUNKS = 6;

/** lado (em texels) do mapa de mata/pista e do mapa do rastro */
const N_MAPA = 192;
const N_RASTRO = 256;
/** tamanho de um texel do rastro (m): 256 × 0,25 = 64 m em volta do carro */
const PASSO_RASTRO = 0.25;

const fr = (v: number) => v - Math.floor(v);
const mod = (a: number, n: number) => ((a % n) + n) % n;

/**
 * Grade toroidal: o texel (i, j) guarda a célula do mundo (cx, cz) com i = cx mod n, j = cz mod n. Quando a janela
 * anda, só as colunas e linhas que entram são recalculadas (`preencher`); o shader acha o texel pela fração
 * cam/tamanho, sem precisar de nenhuma cópia.
 */
class GradeToroidal {
    ox = NaN; oz = NaN;        // célula do canto mínimo da janela
    constructor(readonly n: number, public passo: number) { }

    get tamanho() { return this.n * this.passo; }

    invalidar() { this.ox = NaN; this.oz = NaN; }

    /** centraliza a janela em (x, z); devolve se mudou algo */
    mover(x: number, z: number, preencher: (i: number, j: number, cx: number, cz: number) => void): boolean {
        const n = this.n;
        const nx = Math.floor(x / this.passo) - (n >> 1), nz = Math.floor(z / this.passo) - (n >> 1);
        if (nx === this.ox && nz === this.oz) return false;
        const tudo = !(Math.abs(nx - this.ox) < n && Math.abs(nz - this.oz) < n);    // NaN também cai aqui
        const linha = (cz: number) => { const j = mod(cz, n); for (let cx = nx; cx < nx + n; ++cx) preencher(mod(cx, n), j, cx, cz); };
        const coluna = (cx: number, z0: number, z1: number) => { const i = mod(cx, n); for (let cz = z0; cz < z1; ++cz) preencher(i, mod(cz, n), cx, cz); };
        if (tudo) {
            for (let cz = nz; cz < nz + n; ++cz) linha(cz);
        } else {
            // linhas novas (z), depois as colunas novas (x) só nas linhas que já existiam
            const z0 = Math.max(nz, this.oz), z1 = Math.min(nz + n, this.oz + n);     // linhas que continuam
            for (let cz = nz; cz < z0; ++cz) linha(cz);
            for (let cz = z1; cz < nz + n; ++cz) linha(cz);
            for (let cx = nx; cx < Math.min(this.ox, nx + n); ++cx) coluna(cx, z0, z1);
            for (let cx = Math.max(this.ox + n, nx); cx < nx + n; ++cx) coluna(cx, z0, z1);
        }
        this.ox = nx; this.oz = nz;
        return true;
    }
}

/** de onde a grama tira a mata, a pista e o carro (sem depender do WorldBuilder inteiro) */
export interface FontesGrama {
    /** 0 no campo aberto, 1 na mata */
    fatorMata(x: number, z: number): number;
    /** distância ao eixo da pista (Infinity se longe) */
    distanciaEixo(x: number, z: number): number;
    meiaLarguraPista: number;
    /** muda quando a seed, as regiões ou a pista mudam (refaz o mapa) */
    versao: string;
    /** carro: posição, rumo (yaw, rad), tamanho no chão e se está no chão */
    carro: { x: number; z: number; yaw: number; largura: number; comprimento: number; noChao: boolean };
}

export class GramaCamadas {
    readonly grupo = new THREE.Group();
    readonly material: THREE.ShaderMaterial;
    private readonly meshes: THREE.InstancedMesh[] = [];
    /** o que foi desenhado no último quadro (painel de desempenho, F8) */
    readonly estatistica = { chunks: 0, camadas: 0 };
    private readonly matriz = new THREE.Matrix4();
    /** cópia sem índices de cada chunk perto, com o centro e o raio de cada triângulo (ver geometriaDe) */
    private readonly derivadas = new Map<THREE.BufferGeometry, { geo: THREE.BufferGeometry; assinatura: unknown[]; usado: number }>();
    private quadro = 0;
    private camadasAtuais = -1;
    /** quantas camadas cabem nos meshes atuais (cresce quando pedem mais; sem teto) */
    private capacidade = 0;
    private alturaAtual = -1;

    // mapa de mata (R) e acostamento (G)
    private readonly mapa = new GradeToroidal(N_MAPA, 2);
    private readonly dadosMapa = new Uint8Array(N_MAPA * N_MAPA * 4);
    private readonly texMapa: THREE.DataTexture;
    private versaoMapa = '';

    // rastro do carro
    private readonly rastro = new GradeToroidal(N_RASTRO, PASSO_RASTRO);
    private readonly valorRastro = new Float32Array(N_RASTRO * N_RASTRO);
    private readonly dadosRastro = new Uint8Array(N_RASTRO * N_RASTRO);
    private readonly texRastro: THREE.DataTexture;
    private rastroAtivo = false;
    private tempoAnterior = NaN;

    /** quantis do ruído das falhas (o corte de cada fração pedida) */
    private readonly quantisFalhas: Float64Array;

    constructor(u: UniformsCompartilhados, private readonly config = GAME_CONFIG) {
        this.texMapa = new THREE.DataTexture(this.dadosMapa, N_MAPA, N_MAPA, THREE.RGBAFormat, THREE.UnsignedByteType);
        this.texRastro = new THREE.DataTexture(this.dadosRastro, N_RASTRO, N_RASTRO, THREE.RedFormat, THREE.UnsignedByteType);
        for (const t of [this.texMapa, this.texRastro]) {
            t.wrapS = t.wrapT = THREE.RepeatWrapping;
            t.magFilter = t.minFilter = THREE.LinearFilter;
            t.generateMipmaps = false;
            t.needsUpdate = true;
        }
        this.dadosMapa.fill(255);
        this.quantisFalhas = GramaCamadas.medirQuantisFalhas();

        this.material = new THREE.ShaderMaterial({
            vertexShader: vertexGramaCamadas,
            fragmentShader: fragmentGramaCamadas,
            side: THREE.DoubleSide,
            uniforms: {
                ...u,
                uAlturaCamadas: { value: 0.3 },
                uNumCamadas: { value: 1 },
                uCamadasLonge: { value: 8 },
                uDistanciaCheia: { value: 30 },
                uEspessuraFio: { value: 0.08 },
                uDensidadeFios: { value: 0.7 },
                uAlcanceCamadas: { value: 35 },
                uBrilhoCamadas: { value: 1 },
                uVentoCamadas: { value: 0.04 },
                uTempo: { value: 0 },
                uTexMapaGrama: { value: this.texMapa },
                uOrigemMapa: { value: new THREE.Vector2() },
                uTamMapa: { value: this.mapa.tamanho },
                uAlturaMata: { value: 0.35 },
                uAlturaAparada: { value: 0.15 },
                uCosEncosta: { value: new THREE.Vector2(0.87, 0.71) },
                uAlturaEncosta: { value: 0.2 },
                uCorteFalhas: { value: 2 },
                uTamFalhas: { value: 6 },
                uBordaFalhas: { value: 0.07 },
                uTexRastro: { value: this.texRastro },
                uOrigemRastro: { value: new THREE.Vector2() },
                uTamRastro: { value: this.rastro.tamanho },
                uCarroRel: { value: new THREE.Vector2() },
                uRastroOn: { value: 0 },
                uTexTerra: { value: null as THREE.Texture | null },   // public/texturas/terra_grama.jpg (as manchas sem grama)
                uCorMediaTerra: { value: new THREE.Vector3(0.4, 0.3, 0.2) },
                uFotoTerra: { value: 0 },
                uMeiaPista: { value: 4.0 },                           // trocados pelos do terreno (Jogo)
                uBordaPista: { value: new THREE.Vector4(0, 0, 0, 0) },
            },
        });
        this.garantirCapacidade(32);
    }

    /** recria os meshes quando pedem mais camadas do que cabem neles */
    private garantirCapacidade(camadas: number) {
        if (camadas <= this.capacidade) return;
        this.capacidade = Math.max(camadas, this.capacidade * 2);
        for (const m of this.meshes) { this.grupo.remove(m); m.dispose(); }
        this.meshes.length = 0;
        for (let i = 0; i < MAX_CHUNKS; ++i) {
            const m = new THREE.InstancedMesh(new THREE.BufferGeometry(), this.material, this.capacidade);
            m.frustumCulled = false;
            m.count = 0;
            m.visible = false;
            m.renderOrder = 1;          // depois do chão: a profundidade dele já descarta o que está escondido
            m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            this.meshes.push(m);
            this.grupo.add(m);
        }
        this.camadasAtuais = -1;        // as matrizes das camadas precisam ser escritas de novo
    }

    /**
     * O shader soma dois ruídos de valor; a distribuição dessa soma não é uniforme, então o corte que deixa uma
     * fração `f` do chão sem grama sai de uma amostra (qualquer hash uniforme dá a mesma distribuição).
     */
    private static medirQuantisFalhas(): Float64Array {
        let s = 0x9e3779b9;
        const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
        const cache = new Map<string, number>();
        const h = (x: number, y: number) => { const k = x + ',' + y; let v = cache.get(k); if (v === undefined) { v = rnd(); cache.set(k, v); } return v; };
        const ruido = (x: number, y: number) => {
            const ix = Math.floor(x), iy = Math.floor(y);
            let fx = x - ix, fy = y - iy;
            fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
            const a = h(ix, iy), b = h(ix + 1, iy), c = h(ix, iy + 1), d = h(ix + 1, iy + 1);
            return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
        };
        const v = new Float64Array(8192);
        for (let k = 0; k < v.length; ++k) {
            const x = rnd() * 200, y = rnd() * 200;
            v[k] = 0.65 * ruido(x, y) + 0.35 * ruido(x * 2.3 + 17, y * 2.3 + 17);
        }
        return v.sort();
    }

    /** foto das manchas de terra (public/texturas/terra_grama.jpg); sem ela, as manchas ficam com uma cor de terra */
    async carregarFoto() {
        const t = await carregarTexturaTerra('terra_grama.jpg');
        if (!t) return;
        const u = this.material.uniforms;
        u.uTexTerra.value = t.textura;
        (u.uCorMediaTerra.value as THREE.Vector3).set(t.media[0], t.media[1], t.media[2]);
        u.uFotoTerra.value = 1;
        console.log('foto das manchas de terra carregada de texturas/terra_grama.jpg');
    }

    /** esconde tudo (passe de sombra, low poly) */
    esconder() { for (const m of this.meshes) m.visible = false; }

    /**
     * Quantas camadas desenhar a esta distância (o shader usa a mesma conta). Os fios encolhem na tela com 1/distância, então
     * as camadas também: todas até `cheia`, metade no dobro dessa distância, um quarto no quádruplo, nunca menos que `longe`.
     */
    private camadasEm(d: number, n: number, longe: number, cheia: number): number {
        return Math.min(n, Math.max(longe, n * cheia / Math.max(d, 1e-3)));
    }

    /**
     * A geometria que a grama desenha num chunk: a mesma do chão, mas sem índices e com o centro e o raio de cada triângulo
     * em todos os seus vértices. Assim o shader decide no vértice, igual para os três, se o triângulo precisa daquela camada,
     * e as camadas que não aparecem nem viram pixels. Refeita quando o chão do chunk muda.
     */
    private geometriaDe(src: THREE.BufferGeometry): THREE.BufferGeometry {
        const nomes = ['position', 'colorPS2', 'aAsfalto', 'aBorda', 'aSup'];
        const attrs = nomes.map((n) => src.getAttribute(n) as THREE.BufferAttribute | undefined);
        const assinatura: unknown[] = [src.index, src.index?.version];
        for (const a of attrs) assinatura.push(a, a?.version);
        let d = this.derivadas.get(src);
        d && (d.usado = this.quadro);
        if (d && d.assinatura.length === assinatura.length && d.assinatura.every((v, i) => v === assinatura[i])) return d.geo;

        const pos = attrs[0];
        if (!pos) return src;
        const idx = src.index;
        const nv = idx ? idx.count : pos.count;
        const indice = (k: number) => (idx ? idx.getX(k) : k);
        const geo = new THREE.BufferGeometry();
        nomes.forEach((nome, j) => {
            const a = attrs[j];
            if (!a) return;
            const t = a.itemSize, sa = a.array as ArrayLike<number>, out = new Float32Array(nv * t);
            for (let k = 0; k < nv; ++k) { const o = indice(k) * t; for (let c = 0; c < t; ++c) out[k * t + c] = sa[o + c]; }
            geo.setAttribute(nome, new THREE.BufferAttribute(out, t));
        });
        const p = geo.getAttribute('position').array as Float32Array;
        const tri = new Float32Array(nv * 4);
        for (let k = 0; k + 2 < nv; k += 3) {
            const cx = (p[k * 3] + p[k * 3 + 3] + p[k * 3 + 6]) / 3;
            const cy = (p[k * 3 + 1] + p[k * 3 + 4] + p[k * 3 + 7]) / 3;
            const cz = (p[k * 3 + 2] + p[k * 3 + 5] + p[k * 3 + 8]) / 3;
            let r = 0;
            for (let v = 0; v < 3; ++v) r = Math.max(r, Math.hypot(p[(k + v) * 3] - cx, p[(k + v) * 3 + 1] - cy, p[(k + v) * 3 + 2] - cz));
            for (let v = 0; v < 3; ++v) tri.set([cx, cy, cz, r], (k + v) * 4);
        }
        geo.setAttribute('aTri', new THREE.BufferAttribute(tri, 4));
        if (d) d.geo.dispose();
        d = { geo, assinatura, usado: this.quadro };
        this.derivadas.set(src, d);
        return geo;
    }

    /** solta as cópias dos chunks que saíram do alcance faz um tempo */
    private limparDerivadas() {
        for (const [src, d] of this.derivadas) {
            if (this.quadro - d.usado > 120) { d.geo.dispose(); this.derivadas.delete(src); }
        }
    }

    /**
     * Ordem das camadas: começa pela de baixo (a terra das falhas fica nela) e pela de cima, e segue sempre pela mais
     * longe das já escolhidas. Qualquer prefixo dessa ordem fica espalhado na altura.
     */
    private static ordemCamadas(n: number): number[] {
        if (n <= 1) return [0];
        const ordem = [0, n - 1];
        const usada = new Array(n).fill(false); usada[0] = usada[n - 1] = true;
        while (ordem.length < n) {
            let melhor = -1, dist = -1;
            for (let k = 0; k < n; ++k) {
                if (usada[k]) continue;
                let d = Infinity;
                for (const o of ordem) d = Math.min(d, Math.abs(o - k));
                if (d > dist) { dist = d; melhor = k; }
            }
            usada[melhor] = true; ordem.push(melhor);
        }
        return ordem;
    }

    /** refaz o mapa de mata/acostamento em volta da câmera (só as linhas e colunas novas) */
    private atualizarMapa(cam: THREE.Vector3, fontes: FontesGrama, alcance: number) {
        const cfg = this.config.grama.camadas;
        // o mapa cobre pelo menos 2,2 × o alcance (a borda dele se repete do outro lado)
        const passo = Math.max(2, Math.ceil(alcance * 2.2 / N_MAPA * 4) / 4);
        const largura = Math.max(0, cfg.larguraAparada ?? 0);
        const versao = `${fontes.versao}|${passo}|${largura}|${fontes.meiaLarguraPista}`;
        if (versao !== this.versaoMapa || passo !== this.mapa.passo) {
            this.versaoMapa = versao;
            this.mapa.passo = passo;
            this.mapa.invalidar();
        }
        const hw = fontes.meiaLarguraPista, d = this.dadosMapa, n = N_MAPA;
        const mudou = this.mapa.mover(cam.x, cam.z, (i, j, cx, cz) => {
            const x = (cx + 0.5) * passo, z = (cz + 0.5) * passo;
            const k = (j * n + i) * 4;
            d[k] = Math.round(255 * Math.min(1, Math.max(0, fontes.fatorMata(x, z))));
            let beira = 1;
            if (largura > 0) {
                const de = fontes.distanciaEixo(x, z) - hw;
                if (Number.isFinite(de)) { const t = Math.min(1, Math.max(0, de / largura)); beira = t * t * (3 - 2 * t); }
            }
            d[k + 1] = Math.round(255 * beira);
        });
        if (mudou) this.texMapa.needsUpdate = true;
        const u = this.material.uniforms;
        const S = this.mapa.tamanho;
        (u.uOrigemMapa.value as THREE.Vector2).set(fr(cam.x / S), fr(cam.z / S));
        u.uTamMapa.value = S;
    }

    /** grama deitada onde o carro passa; levanta em `rastro` segundos */
    private atualizarRastro(cam: THREE.Vector3, fontes: FontesGrama, dt: number) {
        const tempo = this.config.grama.camadas.rastro ?? 0;
        const u = this.material.uniforms;
        const c = fontes.carro;
        if (!(tempo > 0)) {
            if (this.rastroAtivo) { this.valorRastro.fill(0); this.dadosRastro.fill(0); this.texRastro.needsUpdate = true; this.rastroAtivo = false; }
            u.uRastroOn.value = 0;
            return;
        }
        const n = N_RASTRO, v = this.valorRastro, b = this.dadosRastro;
        // células que saem da janela em volta do carro voltam a zero (senão reapareceriam 64 m adiante)
        if (this.rastro.mover(c.x, c.z, (i, j) => { const k = j * n + i; v[k] = 0; b[k] = 0; })) this.texRastro.needsUpdate = true;

        // levanta aos poucos
        if (this.rastroAtivo) {
            const passo = dt / tempo;
            let algum = false;
            for (let k = 0; k < v.length; ++k) {
                const x = v[k];
                if (x <= 0) continue;
                const y = Math.max(0, x - passo);
                v[k] = y; b[k] = Math.round(y * 255);
                if (y > 0) algum = true;
            }
            this.rastroAtivo = algum;
            this.texRastro.needsUpdate = true;
        }

        // marca o retângulo do carro (com uma folga) quando ele está no chão
        if (c.noChao) {
            const p = PASSO_RASTRO;
            const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);       // frente
            const rx = Math.cos(c.yaw), rz = -Math.sin(c.yaw);      // direita
            const meiaL = c.largura * 0.5 + 0.25, meiaC = c.comprimento * 0.5 + 0.3;
            const r = Math.hypot(meiaL, meiaC);
            const x0 = Math.floor((c.x - r) / p), x1 = Math.floor((c.x + r) / p);
            const z0 = Math.floor((c.z - r) / p), z1 = Math.floor((c.z + r) / p);
            for (let cz = z0; cz <= z1; ++cz) {
                for (let cx = x0; cx <= x1; ++cx) {
                    const dx = (cx + 0.5) * p - c.x, dz = (cz + 0.5) * p - c.z;
                    const lado = Math.abs(dx * rx + dz * rz), frente = Math.abs(dx * fx + dz * fz);
                    if (lado > meiaL || frente > meiaC) continue;
                    const k = mod(cz, n) * n + mod(cx, n);
                    if (v[k] < 1) { v[k] = 1; b[k] = 255; }
                }
            }
            this.rastroAtivo = true;
            this.texRastro.needsUpdate = true;
        }

        const S = this.rastro.tamanho;
        (u.uOrigemRastro.value as THREE.Vector2).set(fr(cam.x / S), fr(cam.z / S));
        (u.uCarroRel.value as THREE.Vector2).set(c.x - cam.x, c.z - cam.z);
        u.uTamRastro.value = S;
        u.uRastroOn.value = 1;
    }

    /**
     * Escolhe os chunks perto da câmera e põe neles as camadas. `chunks` são os meshes de terreno carregados
     * (posição = canto do chunk), `tam` o lado do chunk.
     */
    atualizar(chunks: Iterable<THREE.Mesh>, tam: number, cam: THREE.Vector3, tempo: number, estiloPS2: boolean, fontes: FontesGrama) {
        const cfg = this.config.grama.camadas;
        const camadas = Math.max(0, Math.round(cfg.camadas));
        const dt = Number.isFinite(this.tempoAnterior) ? Math.min(0.25, Math.max(0, tempo - this.tempoAnterior)) : 0;
        this.tempoAnterior = tempo;
        this.quadro++;
        const u = this.material.uniforms;
        // manchas de terra: desenhadas pelo chão (estes uniforms são os mesmos do terreno), valem mesmo sem camadas
        // falhas: corte do ruído que deixa a fração pedida sem grama (> 1 = nenhuma falha)
        const falhas = Math.max(0, Math.min(0.95, cfg.falhas ?? 0));
        const q = this.quantisFalhas;
        u.uCorteFalhas.value = falhas <= 0 ? 2 : q[Math.min(q.length - 1, Math.round((1 - falhas) * (q.length - 1)))];
        u.uTamFalhas.value = Math.max(0.5, cfg.tamanhoFalhas ?? 6);
        u.uBordaFalhas.value = 0.01 + 0.12 * Math.max(0, Math.min(1, cfg.bordaFalhas ?? 0.5));
        this.estatistica.chunks = 0; this.estatistica.camadas = 0;
        if (!estiloPS2 || camadas === 0 || cfg.altura <= 0) { this.esconder(); this.limparDerivadas(); return; }

        const alcance = Math.max(2, cfg.alcance);
        const longe = Math.max(1, Math.min(camadas, Math.round(cfg.camadasLonge ?? camadas)));
        const cheia = Math.max(0, cfg.distanciaCheia ?? alcance);
        u.uAlturaCamadas.value = cfg.altura;
        u.uNumCamadas.value = camadas;
        u.uCamadasLonge.value = longe;
        u.uDistanciaCheia.value = cheia;
        u.uEspessuraFio.value = Math.max(0.005, cfg.espessuraFio);
        u.uDensidadeFios.value = Math.max(0, Math.min(1, cfg.densidade));
        u.uAlcanceCamadas.value = alcance;
        u.uBrilhoCamadas.value = Math.max(0, cfg.brilho);
        u.uVentoCamadas.value = Math.max(0, cfg.vento);
        u.uTempo.value = tempo % 1000;
        u.uAlturaMata.value = Math.max(0, Math.min(1, cfg.alturaMata ?? 1));
        u.uAlturaAparada.value = Math.max(0, Math.min(1, cfg.alturaAparada ?? 1));
        // encosta: grama inteira até `inclinacaoMax`, curta a partir de 15° a mais
        const ang = Math.max(0, Math.min(89, cfg.inclinacaoMax ?? 90)) * Math.PI / 180;
        (u.uCosEncosta.value as THREE.Vector2).set(Math.cos(ang), Math.cos(Math.min(Math.PI / 2, ang + 15 * Math.PI / 180)));
        u.uAlturaEncosta.value = 0.2;

        this.garantirCapacidade(camadas);
        this.atualizarMapa(cam, fontes, alcance);
        this.atualizarRastro(cam, fontes, dt);

        // instância i = i-ésima camada da ordem (o shader usa gl_InstanceID para saber quantas desenhar a cada distância)
        if (camadas !== this.camadasAtuais || cfg.altura !== this.alturaAtual) {
            this.camadasAtuais = camadas; this.alturaAtual = cfg.altura;
            const ordem = GramaCamadas.ordemCamadas(camadas);
            for (const m of this.meshes) {
                ordem.forEach((k, i) => m.setMatrixAt(i, this.matriz.makeTranslation(0, cfg.altura * (k + 1) / camadas, 0)));
                m.instanceMatrix.needsUpdate = true;
            }
        }

        // chunks cujo quadrado chega a menos de `alcance` da câmera, do mais perto para o mais longe
        const perto: { mesh: THREE.Mesh; d: number }[] = [];
        for (const ch of chunks) {
            if (!ch.visible) continue;
            const x0 = ch.position.x, z0 = ch.position.z;
            const dx = Math.max(x0 - cam.x, 0, cam.x - (x0 + tam));
            const dz = Math.max(z0 - cam.z, 0, cam.z - (z0 + tam));
            const d = Math.hypot(dx, dz);
            if (d < alcance) perto.push({ mesh: ch, d });
        }
        perto.sort((a, b) => a.d - b.d);

        this.meshes.forEach((m, i) => {
            const p = perto[i];
            if (!p) { m.visible = false; m.count = 0; return; }
            m.geometry = this.geometriaDe(p.mesh.geometry);
            m.position.copy(p.mesh.position);
            // chunk inteiro longe da câmera: só as camadas que ainda aparecem no ponto mais perto dele
            m.count = Math.min(camadas, Math.ceil(this.camadasEm(p.d, camadas, longe, cheia)));
            m.visible = true;
            this.estatistica.chunks++; this.estatistica.camadas += m.count;
        });
        this.limparDerivadas();
    }

    dispose() {
        this.material.dispose(); this.texMapa.dispose(); this.texRastro.dispose();
        for (const d of this.derivadas.values()) d.geo.dispose();
        this.derivadas.clear();
    }
}
