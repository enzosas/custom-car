import * as THREE from 'three';
import { GAME_CONFIG } from '@/core/config';
import { Terreno, type AtributosChunk } from './Terreno';
import { Estrada, PASSO, BORDA_LONGE } from './Estrada';
import { Floresta } from './Floresta';
import { Grama, gerarGeometriaTufo } from './Grama';
import { CamadaCartoes } from './CamadaCartoes';
import { gerarGeometriasArvore, gerarCartoesArvore, gerarArvoreHibrida } from './Arvore';
import { geometriaDe } from '@/graphics/Malha';
import { CAMADA_ARVORE_PS2, CAMADA_ARVORE_HIBRIDA } from '@/graphics/ShadowMap';
import { definirEstiloMaterial } from '@/graphics/materialPrincipal';
import { texturasChao, texturaArvores, perfilAtlasArvores, folhagemAtlasArvores, carregarTexturaArvores, definirTexturaArvores, carregarTexturaGrama, definirTexturaGrama, carregarTexturaAsfalto, definirTexturaAsfalto, texturaSuperficies, carregarTexturaSuperficies, carregarTexturaTerra, definirTexturaSuperficies, TILE_CHAO } from '@/graphics/texturasPS2';

/**
 * Com o carro andando, a montagem do mundo faz UMA etapa por frame: as faixas de um chunk perto do carro, ou o terreno
 * de um chunk novo, ou as árvores de um, ou a grama de um. Cada etapa custa uns 1-6 ms; antes iam até 3 chunks inteiros
 * (terreno + vegetação) no mesmo frame, 10-20 ms, a cada fronteira de chunk, e isso aparecia como engasgo. Os chunks novos
 * nascem a ~1,5 km do carro, dentro da neblina, então a vegetação chegar uns frames depois não se vê; atravessar uma
 * fronteira pede umas 30 etapas, meio segundo, e a próxima fronteira está a ~480 m. A carga inicial e as mudanças do
 * painel (orçamento infinito) montam tudo de uma vez.
 */
const ETAPAS_POR_FRAME = 1;

/** parte da montagem de um chunk que fica para os frames seguintes */
interface VegetacaoPendente { chave: string; cx: number; cz: number; at: AtributosChunk; tipo: 'arvores' | 'grama' }

/** marcações da pista só nos chunks bem perto do carro (distância² em chunks): longe elas têm menos de 1 pixel e só cintilam */
const MARCACAO_D2_CRIA = 2;
const MARCACAO_D2_REMOVE = 5;

/**
 * `pooled`: o mesh vem do pool (malha comum de grade); senão é uma malha própria do chunk, com a pista dentro.
 * `marcas`: as faixas da pista (só em chunks com pista e perto do carro).
 */
interface ChunkAtivo { mesh: THREE.Mesh; pooled: boolean; cx: number; cz: number; marcas: THREE.Mesh | null; at: AtributosChunk }

export class WorldBuilder {
    public terreno = new Terreno();
    public estrada = new Estrada(this.terreno);
    public floresta = new Floresta();
    public grama = new Grama();
    /** vegetação em cartões do estilo retro (moitas e grama alta): só aparecem no retro e depois que a foto carrega */
    public cartoes!: CamadaCartoes[];

    /** todos os meshes de chunk ficam aqui dentro */
    public readonly terrenoGrupo = new THREE.Group();
    public gramaMesh!: THREE.InstancedMesh;

    public florestaMeshes: THREE.InstancedMesh[][] = [[], [], [], []];
    /** estilo PS2: um mesh de cartões por LOD (0 = dois cartões em X; 1 a 3 = um cartão de frente para a câmera). Usam os mesmos buffers de instância do low poly */
    public florestaMeshesPS2: THREE.InstancedMesh[][] = [[], [], [], []];
    /** estilo retro, LOD 0: tronco sólido + cartões de folhagem (no lugar dos cartões em cruz, só no quadro principal) */
    public arvoreHibrida: THREE.InstancedMesh | null = null;
    private folhasHibrida = -1;
    public florestaLotes: Float32Array[] = [];
    private florestaAttrs: THREE.InstancedBufferAttribute[] = [];
    // o passe de sombra tem buffers próprios: reescrever no mesmo frame o buffer que a GPU acabou de usar no mapa de
    // sombra obriga o driver a esperar (ou copiar) antes de desenhar a tela, o que aparece como engasgo
    private florestaLotesSombra: Float32Array[] = [];
    private florestaAttrsSombra: THREE.InstancedBufferAttribute[] = [];
    private florestaCap = 0;

    private gramaAttr!: THREE.InstancedBufferAttribute;
    private gramaCorAttr!: THREE.InstancedBufferAttribute;
    public gramaLote = new Float32Array(0);
    public gramaLoteCor = new Float32Array(0);      // RGB de cada tufo selecionado
    private gramaCap = 0;

    /** semente do mundo (o ruído do relevo depende dela; mais tarde a pista também) */
    public seedPista = 0;

    // --- terreno em chunks ---
    private chunks = new Map<string, ChunkAtivo>();
    private livres: THREE.Mesh[] = [];          // meshes reaproveitados (nunca recriados: evita dispose de buffers compartilhados)
    private indiceAttr: THREE.BufferAttribute | null = null;   // compartilhado por todos os chunks (a cor é de cada mesh: a paleta varia por chunk)
    private scratchPos = new Float32Array(0);              // vértices do chunk em construção
    private gradeCelulas = 0;
    private gradeTamanho = 0;
    private ultCx = NaN;
    private ultCz = NaN;
    private faltaConstruir = true;
    private vegetacaoFila: VegetacaoPendente[] = [];
    /** quantas etapas de montagem o último atualizarChunks fez (monitor de engasgos) */
    public ultimaEtapa = 0;
    /** o que foi montado no último atualizarChunks, com o tempo de cada parte (monitor de engasgos) */
    public ultimaEtapaDesc = '';
    private marcasPendentes = false;          // há chunks perto do carro ainda sem faixas (criadas aos poucos)

    /** estilo visual ativo (false = low poly, true = PS2); quem decide é o Jogo, via definirEstilo */
    public estiloPS2 = false;

    /** Os materiais são compartilhados com o Jogo (quem os cria também os descarta). */
    constructor(
        private matMarcacao: THREE.ShaderMaterial,
        private matTerreno: THREE.ShaderMaterial,
        private matArvore: THREE.ShaderMaterial,
        private matArvoreCruz: THREE.ShaderMaterial,
        private matArvoreFace: THREE.ShaderMaterial,
        private matGrama: THREE.ShaderMaterial,
        private matMoita: THREE.ShaderMaterial,
        private matGramaAlta: THREE.ShaderMaterial,
        private matArvoreHibrida: THREE.ShaderMaterial,
        private config = GAME_CONFIG,
    ) {
        this.terreno.estrada = this.estrada;   // o terreno é derivado da pista
    }

    /** troca o estilo do mundo: os materiais mudam de variante e continuam sendo os mesmos objetos */
    definirEstilo(ps2: boolean) {
        this.estiloPS2 = ps2;
        if (ps2) {
            const t = texturasChao();      // geradas na primeira vez
            this.matTerreno.uniforms.uTexGrama.value = t.grama;
            this.matTerreno.uniforms.uTexAsfalto.value = t.asfalto;
            this.matTerreno.uniforms.uTexSup.value = texturaSuperficies();
            if (!this.matTerreno.uniforms.uTexTerra.value) this.matTerreno.uniforms.uTexTerra.value = texturaSuperficies();   // só um sampler válido; vale só com uFotoTerra = 1
            this.aplicarAtlasArvores(texturaArvores());
        }
        this.terreno.paletaPS2 = ps2;          // as cores que as partículas do carro leem do chão acompanham o estilo
        definirEstiloMaterial(this.matTerreno, ps2, ['TEXTURA_CHAO', 'PALETA_PS2']);
    }

    /**
     * Posição da câmera -> deslocamento das texturas do chão. O shader só conhece a posição RELATIVA à câmera (pequena);
     * a parte grande da posição do mundo entra aqui, como fract(posição / tile) em dupla precisão, para a textura não
     * tremer nem "nadar" longe da origem. Chamar todo frame, antes de desenhar.
     */
    atualizarTexturaChao(camX: number, camZ: number, escala = 1, contrasteGrama = 1, corDetalheGrama = 1, contrasteSup = 1, influenciaCorTerrenoTerra = 0.15) {
        if (!this.estiloPS2) return;
        const fr = (v: number) => v - Math.floor(v);
        const e = Math.max(0.05, escala);
        const gF = TILE_CHAO.gramaFino * e, gG = TILE_CHAO.gramaGrosso * e, aF = TILE_CHAO.asfaltoFino * e, aG = TILE_CHAO.asfaltoGrosso * e;
        (this.matTerreno.uniforms.uTexTile.value as THREE.Vector4).set(gF, gG, aF, aG);
        (this.matTerreno.uniforms.uTexOffG.value as THREE.Vector4).set(fr(camX / gF), fr(camZ / gF), fr(camX / gG), fr(camZ / gG));
        (this.matTerreno.uniforms.uTexOffA.value as THREE.Vector4).set(fr(camX / aF), fr(camZ / aF), fr(camX / aG), fr(camZ / aG));
        const sF = TILE_CHAO.superficieFino * e, sG = TILE_CHAO.superficieGrosso * e;
        (this.matTerreno.uniforms.uTileSup.value as THREE.Vector2).set(sF, sG);
        (this.matTerreno.uniforms.uOffSup.value as THREE.Vector4).set(fr(camX / sF), fr(camZ / sF), fr(camX / sG), fr(camZ / sG));
        this.matTerreno.uniforms.uContrasteSup.value = contrasteSup;
        this.matTerreno.uniforms.uInfluenciaTerra.value = Math.max(0, Math.min(1, influenciaCorTerrenoTerra));
        this.matTerreno.uniforms.uContrasteGrama.value = contrasteGrama;
        this.matTerreno.uniforms.uCorDetalheGrama.value = corDetalheGrama;
        // beira da pista irregular
        const b = this.config.estrada.beira;
        this.matTerreno.uniforms.uMeiaPista.value = this.estrada.meiaLargura;
        (this.matTerreno.uniforms.uBordaPista.value as THREE.Vector4).set(Math.max(0, b.recorte), Math.max(0, b.larguraTerra), Math.max(0, b.poeira), b.ligada ? 1 : 0);
    }

    /** atlas das árvores do estilo PS2 nos dois materiais de cartão (o tamanho entra no cálculo do mipmap do shader) */
    private aplicarAtlasArvores(tex: THREE.DataTexture) {
        for (const m of [this.matArvoreCruz, this.matArvoreFace]) {
            m.uniforms.uTexArvore.value = tex;
            (m.uniforms.uTamAtlas.value as THREE.Vector2).set(tex.image.width, tex.image.height);
        }
        // árvore híbrida: contorno de cada foto e os tufos de folhagem recortados dela
        const perfil = perfilAtlasArvores(tex);
        const fol = folhagemAtlasArvores(tex, perfil);
        const uh = this.matArvoreHibrida.uniforms;
        (uh.uTexArvore.value as THREE.Texture | null)?.dispose();
        uh.uTexArvore.value = fol.textura;
        (uh.uTamAtlas.value as THREE.Vector2).set(fol.textura.image.width, fol.textura.image.height);
        uh.uPerfilArvore.value = perfil;
        uh.uTexFoto.value = tex;                                   // núcleo em cruz = o cartão do LOD 1
        (uh.uTamFoto.value as THREE.Vector2).set(tex.image.width, tex.image.height);
        (uh.uCorTronco.value as THREE.Vector3[]).forEach((v, i) => v.set(fol.corTronco[i * 3], fol.corTronco[i * 3 + 1], fol.corTronco[i * 3 + 2]));
    }

    /**
     * Procura as texturas de arquivo em public/texturas/ (grama.jpg, rocha.jpg, neve.jpg, areia.jpg, terra.jpg e
     * arvore1.png .. arvore4.png). Se existirem, substituem as geradas
     * por código; se não, nada muda. Chamar uma vez ao iniciar; funciona mesmo que o estilo PS2 seja ligado antes de terminar.
     */
    async carregarTexturasExternas() {
        const [grama, sup, terra, arvores, asfalto, asfaltoNeve] = await Promise.all([
            carregarTexturaGrama(), carregarTexturaSuperficies(), carregarTexturaTerra(), carregarTexturaArvores(), carregarTexturaAsfalto(),
            carregarTexturaTerra('asfalto_neve.jpg'),
            ...this.cartoes.map((c) => c.carregarFoto()),
        ]);
        if (arvores) {
            definirTexturaArvores(arvores.textura);
            this.aplicarAtlasArvores(arvores.textura);
            console.log(`arvores carregadas de texturas/: ${arvores.arquivos.join(', ')}`);
        }
        if (terra) {
            // a foto de terra aparece como ela é (com a cor) na terra de outono; os outros canais continuam como detalhe
            this.matTerreno.uniforms.uTexTerra.value = terra.textura;
            (this.matTerreno.uniforms.uCorMediaTerra.value as THREE.Vector3).set(terra.media[0], terra.media[1], terra.media[2]);
            this.matTerreno.uniforms.uFotoTerra.value = 1;
            console.log('foto de terra (outono) carregada de texturas/terra.jpg');
        }
        if (grama) {
            definirTexturaGrama(grama);
            if (this.estiloPS2) this.matTerreno.uniforms.uTexGrama.value = texturasChao().grama;
            console.log('textura de grama carregada de texturas/grama.jpg');
        }
        if (asfalto) {
            definirTexturaAsfalto(asfalto);
            if (this.estiloPS2) this.matTerreno.uniforms.uTexAsfalto.value = texturasChao().asfalto;
            console.log('textura de asfalto carregada de texturas/asfalto.jpg');
        }
        if (asfaltoNeve) {
            // asfalto no bioma de neve: a foto com a cor dela
            this.matTerreno.uniforms.uTexAsfaltoNeve.value = asfaltoNeve.textura;
            this.matTerreno.uniforms.uFotoAsfaltoNeve.value = 1;
            console.log('asfalto da neve carregado de texturas/asfalto_neve.jpg');
        }
        if (sup) {
            definirTexturaSuperficies(sup.textura);
            if (this.estiloPS2) this.matTerreno.uniforms.uTexSup.value = texturaSuperficies();
            console.log(`texturas de superficie carregadas de texturas/: ${sup.arquivos.join(', ')}`);
        }
    }

    // 1. Inicialização
    iniciar(seed: number) {
        this.definirSeed(seed);

        // Grama
        this.gramaMesh = new THREE.InstancedMesh(geometriaDe(gerarGeometriaTufo(this.config)), this.matGrama, 1);
        this.gramaMesh.frustumCulled = false;
        this.gramaMesh.count = 0;
        // cor por instância (a cor do terreno sob cada tufo): precisa existir antes do primeiro desenho, porque é ela que liga a variante do shader
        this.gramaMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3), 3);

        // Moitas e grama alta (estilo retro)
        if (!this.cartoes) {
            this.cartoes = [
                new CamadaCartoes('moitas', 'moita.png', this.matMoita, 2.21, 0x4d01, this.config),
                new CamadaCartoes('gramaAlta', 'grama_alta.png', this.matGramaAlta, 3.3, 0x6a17, this.config),
            ];
            for (const c of this.cartoes) c.sistema.definirSeed(this.seedPista);
        }

        // Floresta
        this.construirFlorestaGeometrias();
    }

    /** troca a semente do mundo; o chamador reconstrói o terreno (reconstruirTerreno) e a vegetação em seguida */
    definirSeed(seed: number) {
        this.seedPista = seed;
        this.terreno.definirSeed(seed);
        this.estrada.reiniciar(seed);   // depois do terreno: a cota da pista vem do relevo
        this.floresta.definirSeed(seed);
        this.grama.definirSeed(seed);
        for (const c of this.cartoes ?? []) c.sistema.definirSeed(seed);
    }

    // 2. Terreno em chunks

    /** (re)cria os buffers compartilhados quando o número de células por chunk muda */
    private prepararGrade() {
        const celulas = this.terreno.celulasPorChunk;
        if (this.indiceAttr && celulas === this.gradeCelulas) return;

        this.descartarChunks();   // a topologia mudou: todos os chunks e os buffers compartilhados são recriados

        const n = celulas + 1;
        this.indiceAttr = new THREE.BufferAttribute(this.terreno.gerarIndices(), 1);
        this.scratchPos = new Float32Array(n * n * 3);
        this.gradeCelulas = celulas;
    }

    private descartarChunks() {
        for (const m of this.terrenoGrupo.children) (m as THREE.Mesh).geometry.dispose();
        this.terrenoGrupo.clear();
        this.chunks.clear();
        this.livres = [];
        this.floresta.limpar();
        this.grama.limpar();
        this.vegetacaoFila = [];
        this.faltaConstruir = true;
    }

    private removerMarcas(ch: ChunkAtivo) {
        if (!ch.marcas) return;
        this.terrenoGrupo.remove(ch.marcas);
        ch.marcas.geometry.dispose();
        ch.marcas = null;
    }

    /**
     * Cria as marcações dos chunks com pista que estão perto do carro e remove as dos que ficaram longe
     * (com histerese). `ccx`/`ccz` são o chunk do carro; cria no máximo `limite` por chamada (o resto fica pendente).
     */
    /** cria até `limite` malhas de faixas (devolve quantas criou) e descarta as que ficaram longe */
    private atualizarMarcas(ccx: number, ccz: number, limite: number): number {
        const tam = this.terreno.tamanhoChunk;
        const ligado = !!this.config.estrada.estrada.marcacoes;
        let criadas = 0;
        this.marcasPendentes = false;
        for (const ch of this.chunks.values()) {
            if (ch.pooled) continue;                                   // sem pista
            const dx = ch.cx - ccx, dz = ch.cz - ccz, d2 = dx * dx + dz * dz;
            if (!ch.marcas && ligado && d2 <= MARCACAO_D2_CRIA) {
                if (criadas >= limite) { this.marcasPendentes = true; continue; }
                const malha = this.estrada.gerarMarcacoesChunk(ch.cx, ch.cz, tam);
                if (!malha) continue;
                const mesh = new THREE.Mesh(geometriaDe(malha), this.matMarcacao);
                mesh.frustumCulled = false;
                mesh.position.set(ch.cx * tam, 0, ch.cz * tam);
                this.terrenoGrupo.add(mesh);
                ch.marcas = mesh;
                criadas++;
            } else if (ch.marcas && (!ligado || d2 > MARCACAO_D2_REMOVE)) {
                this.removerMarcas(ch);
            }
        }
        return criadas;
    }

    /** descarta as marcações atuais e deixa o próximo atualizarChunks refazê-las (mudança de config das linhas) */
    regerarMarcacoes() {
        for (const ch of this.chunks.values()) this.removerMarcas(ch);
        this.ultCx = NaN; this.ultCz = NaN;
    }

    /** malha comum: volta ao pool; malha própria (chunk com pista): sai da cena e a geometria é descartada */
    private soltarChunk(ch: ChunkAtivo) {
        this.removerMarcas(ch);
        if (ch.pooled) {
            ch.mesh.visible = false;
            this.livres.push(ch.mesh);
        } else {
            this.terrenoGrupo.remove(ch.mesh);
            ch.mesh.geometry.dispose();
        }
    }

    /** devolve todos os chunks ativos (ficam invisíveis até serem reconstruídos) */
    private liberarTodos() {
        for (const ch of this.chunks.values()) this.soltarChunk(ch);
        this.chunks.clear();
        this.floresta.limpar();
        this.grama.limpar();
        this.vegetacaoFila = [];
        this.ultCx = NaN; this.ultCz = NaN;
        this.faltaConstruir = true;
    }

    private criarMeshChunk(): THREE.Mesh {
        const n = this.gradeCelulas + 1;
        const geo = new THREE.BufferGeometry();
        const pos = new THREE.BufferAttribute(new Float32Array(n * n * 3), 3);
        pos.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('position', pos);
        const cor = new THREE.BufferAttribute(new Float32Array(n * n * 3), 3);
        cor.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('color', cor);
        const corPS2 = new THREE.BufferAttribute(new Float32Array(n * n * 3), 3);   // paleta do estilo PS2 (o shader escolhe)
        corPS2.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('colorPS2', corPS2);
        geo.setAttribute('aAsfalto', new THREE.BufferAttribute(new Float32Array(n * n), 1));   // chunk comum: sem asfalto (zeros)
        geo.setAttribute('aBorda', new THREE.BufferAttribute(new Float32Array(n * n).fill(BORDA_LONGE), 1));   // longe da pista
        const sup = new THREE.BufferAttribute(new Float32Array(n * n * 4), 4);                // pesos [rocha, neve, areia, terra] (estilo PS2)
        sup.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('aSup', sup);
        geo.setIndex(this.indiceAttr!);
        const mesh = new THREE.Mesh(geo, this.matTerreno);
        mesh.frustumCulled = false;
        this.terrenoGrupo.add(mesh);
        return mesh;
    }

    private construirChunk(cx: number, cz: number, adiarVegetacao: boolean) {
        const tam = this.terreno.tamanhoChunk;
        this.terreno.preencherChunk(cx, cz, this.scratchPos);

        // cor e cobertura vegetal por vértice (altitude, inclinação, bioma)
        const at = this.terreno.criarAtributosChunk();
        this.terreno.preencherAtributosChunk(cx, cz, this.scratchPos, at);

        // Chunk que a pista atravessa: malha PRÓPRIA, com a grama e o asfalto juntos e vértices compartilhados nas bordas.
        // Os triângulos do terreno sob o asfalto não existem (foram trocados por pedaços de asfalto e de grama), então não
        // há duas superfícies no mesmo lugar e nada de z-fighting. Os demais chunks usam a malha comum, em pool.
        const malha = this.estrada.gerarMalhaTerrenoChunk(cx, cz, tam, this.terreno.espacamento, this.gradeCelulas, this.scratchPos, at.cor, at.corPS2, at.sup);
        let mesh: THREE.Mesh;
        if (malha) {
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.BufferAttribute(malha.positions, 3));
            geo.setAttribute('color', new THREE.BufferAttribute(malha.colors, 3));
            if (malha.superficie) geo.setAttribute('aAsfalto', new THREE.BufferAttribute(malha.superficie, 1));
            if (malha.borda) geo.setAttribute('aBorda', new THREE.BufferAttribute(malha.borda, 1));
            if (malha.colorsPS2) geo.setAttribute('colorPS2', new THREE.BufferAttribute(malha.colorsPS2, 3));
            if (malha.sup) geo.setAttribute('aSup', new THREE.BufferAttribute(malha.sup, 4));
            geo.setIndex(new THREE.BufferAttribute(malha.indices, 1));
            mesh = new THREE.Mesh(geo, this.matTerreno);
            mesh.frustumCulled = false;
            this.terrenoGrupo.add(mesh);
        } else {
            mesh = this.livres.pop() ?? this.criarMeshChunk();
            const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
            (pos.array as Float32Array).set(this.scratchPos);
            pos.needsUpdate = true;
            const cor = mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
            (cor.array as Float32Array).set(at.cor);
            cor.needsUpdate = true;
            const corPS2 = mesh.geometry.getAttribute('colorPS2') as THREE.BufferAttribute;
            (corPS2.array as Float32Array).set(at.corPS2);
            corPS2.needsUpdate = true;
            const sup = mesh.geometry.getAttribute('aSup') as THREE.BufferAttribute;
            (sup.array as Float32Array).set(at.sup);
            sup.needsUpdate = true;
        }
        mesh.position.set(cx * tam, 0, cz * tam);
        mesh.visible = true;

        const chave = `${cx},${cz}`;
        this.chunks.set(chave, { mesh, pooled: !malha, cx, cz, marcas: null, at });

        // a vegetação (sorteio determinístico por chunk) vem junto ou, com o carro andando, nos frames seguintes
        const arvores: VegetacaoPendente = { chave, cx, cz, at, tipo: 'arvores' };
        const grama: VegetacaoPendente = { ...arvores, tipo: 'grama' };
        if (adiarVegetacao) this.vegetacaoFila.push(arvores, grama);
        else { this.plantar(arvores); this.plantar(grama); }
    }

    private plantar(v: VegetacaoPendente) {
        const alvo = v.tipo === 'arvores' ? this.floresta : this.grama;
        alvo.adicionarChunk(v.chave, v.cx, v.cz, this.terreno.tamanhoChunk, this.terreno, this.estrada, v.at);
        if (v.tipo === 'grama') for (const c of this.cartoes) c.sistema.adicionarChunk(v.chave, v.cx, v.cz, this.terreno.tamanhoChunk, this.terreno, this.estrada, v.at);
    }

    /** garante buffers de instância grandes o bastante para tudo que está carregado (com folga, para não realocar a cada chunk) */
    private garantirCapacidades() {
        if (this.floresta.quantidade > this.florestaCap || this.florestaAttrs.length !== 4)
            this.garantirCapacidadeFloresta(Math.ceil(this.floresta.quantidade * 1.5) + 256);
        if (this.grama.quantidade > this.gramaCap || !this.gramaAttr)
            this.garantirCapacidadeGrama(Math.ceil(this.grama.quantidade * 1.5) + 256);
    }

    /**
     * Mantém carregados os chunks num círculo de `raioChunks` em volta de (x, z): descarta os que ficaram
     * longe (com histerese, para não oscilar na borda) e monta até `orcamento` dos que faltam, do mais
     * perto para o mais longe. Devolve quantos montou.
     */
    atualizarChunks(x: number, z: number, orcamento = ETAPAS_POR_FRAME): number {
        this.ultimaEtapa = 0; this.ultimaEtapaDesc = '';
        this.prepararGrade();
        const tam = this.terreno.tamanhoChunk;
        if (tam !== this.gradeTamanho) { this.liberarTodos(); this.gradeTamanho = tam; }

        const ccx = Math.floor(x / tam), ccz = Math.floor(z / tam);
        if (ccx === this.ultCx && ccz === this.ultCz && !this.faltaConstruir && !this.marcasPendentes && this.vegetacaoFila.length === 0) return 0;
        this.ultCx = ccx; this.ultCz = ccz;

        const R = this.terreno.raioChunks;
        const limCria = (R + 0.5) * (R + 0.5), limLibera = (R + 1.5) * (R + 1.5);

        // a pista precisa existir (com cota final) em toda a faixa de z dos chunks carregados, mais o alcance da
        // transição; senão o terreno de um chunk seria montado sem a pista que ainda vai passar por ele
        const cobertura = (R + 2) * tam + this.estrada.raioTotal + 4 * PASSO;
        this.estrada.garantirCobertura(z - cobertura, z + cobertura);

        for (const [chave, ch] of this.chunks) {
            const dx = ch.cx - ccx, dz = ch.cz - ccz;
            if (dx * dx + dz * dz > limLibera) {
                this.soltarChunk(ch);
                this.chunks.delete(chave);
                this.floresta.remover(chave);
                this.grama.remover(chave);
                for (const c of this.cartoes) c.sistema.remover(chave);
                this.vegetacaoFila = this.vegetacaoFila.filter((v) => v.chave !== chave);
            }
        }

        const faltando: { cx: number; cz: number; d: number }[] = [];
        for (let dz = -R - 1; dz <= R + 1; ++dz) {
            for (let dx = -R - 1; dx <= R + 1; ++dx) {
                const d = dx * dx + dz * dz;
                if (d > limCria) continue;
                if (!this.chunks.has(`${ccx + dx},${ccz + dz}`)) faltando.push({ cx: ccx + dx, cz: ccz + dz, d });
            }
        }
        faltando.sort((a, b) => a.d - b.d);

        // prioridade: faixas (perto do carro, visíveis) > terreno novo (do mais perto para o mais longe) > vegetação
        const tudo = !Number.isFinite(orcamento);
        const desc: string[] = [];
        const medir = (nome: string, f: () => void) => {
            if (tudo) { f(); return; }
            const t = performance.now(); f(); desc.push(`${nome} ${(performance.now() - t).toFixed(1)} ms`);
        };
        let etapas = 0;
        if (!tudo) medir('faixas', () => { etapas = this.atualizarMarcas(ccx, ccz, orcamento); });
        if (etapas === 0) desc.length = 0;
        let feitos = 0;
        for (const f of faltando) {
            if (etapas >= orcamento) break;
            medir('terreno', () => this.construirChunk(f.cx, f.cz, !tudo));
            feitos++; etapas++;
        }
        this.faltaConstruir = faltando.length > feitos;
        while (this.vegetacaoFila.length > 0 && etapas < orcamento) {
            const v = this.vegetacaoFila.shift()!;
            medir(v.tipo, () => this.plantar(v));
            etapas++;
        }
        // depois do terreno: na carga (tudo) cria as faixas de todos os chunks que acabaram de nascer; com o carro andando
        // (limite 0) só marca como pendentes as que faltam, para o próximo frame criá-las
        this.ultimaEtapa = etapas; this.ultimaEtapaDesc = desc.join(', ');
        this.atualizarMarcas(ccx, ccz, tudo ? Infinity : 0);
        this.garantirCapacidades();
        return feitos;
    }

    /** descarta e remonta todo o terreno de uma vez (parâmetros do painel, nova seed) */
    reconstruirTerreno(x: number, z: number) {
        this.estrada.reiniciar(this.seedPista);   // a pista depende do relevo e dos parâmetros dela
        this.liberarTodos();
        this.atualizarChunks(x, z, Infinity);
    }

    /**
     * No passe de sombra (caixa de ±1200 em volta do carro) só o chunk do carro e seus 8 vizinhos
     * podem projetar sombra no que importa; os demais ficam fora desse passe para economizar vértices.
     */
    modoSombra(ligado: boolean, x: number, z: number) {
        if (!ligado) {
            for (const ch of this.chunks.values()) { ch.mesh.visible = true; if (ch.marcas) ch.marcas.visible = true; }
            return;
        }
        const tam = this.terreno.tamanhoChunk;
        const ccx = Math.floor(x / tam), ccz = Math.floor(z / tam);
        for (const ch of this.chunks.values()) {
            ch.mesh.visible = Math.abs(ch.cx - ccx) <= 1 && Math.abs(ch.cz - ccz) <= 1;
            if (ch.marcas) ch.marcas.visible = false;      // as faixas não projetam sombra
        }
    }

    /** libera as malhas dos chunks (ao descartar o jogo) */
    dispose() { this.descartarChunks(); }

    // 3. Vegetação
    /** refaz a vegetação de todos os chunks carregados (parâmetros de árvore/grama mudaram no painel) */
    regerarVegetacao() {
        this.floresta.limpar();
        this.grama.limpar();
        for (const c of this.cartoes) c.sistema.limpar();
        this.vegetacaoFila = [];   // os chunks pendentes também entram no laço abaixo
        const tam = this.terreno.tamanhoChunk;
        for (const [chave, ch] of this.chunks) {
            this.floresta.adicionarChunk(chave, ch.cx, ch.cz, tam, this.terreno, this.estrada, ch.at);
            this.grama.adicionarChunk(chave, ch.cx, ch.cz, tam, this.terreno, this.estrada, ch.at);
            for (const c of this.cartoes) c.sistema.adicionarChunk(chave, ch.cx, ch.cz, tam, this.terreno, this.estrada, ch.at);
        }
        this.garantirCapacidades();
    }

    // --- Helpers de Geometria e Instancing ---

    construirFlorestaGeometrias() {
        const g = gerarGeometriasArvore(this.config);
        const grupos = [g.lod0, g.lod1, g.lod2, g.lod3];
        grupos.forEach((malhas, k) => {
            malhas.forEach((m, j) => {
                const geo = geometriaDe(m);
                let mesh = this.florestaMeshes[k][j];
                if (!mesh) {
                    mesh = new THREE.InstancedMesh(geo, this.matArvore, 1);
                    mesh.frustumCulled = false;
                    mesh.count = 0;
                    this.florestaMeshes[k][j] = mesh;
                } else {
                    mesh.geometry.dispose();
                    mesh.geometry = geo;
                }
            });
        });

        // estilo PS2: cartões do tamanho da árvore; LOD 0 = dois em X, LOD 1 a 3 = um que gira para a câmera
        const c = gerarCartoesArvore(g);
        for (let k = 0; k < 4; ++k) {
            const geo = geometriaDe(k === 0 ? c.cruz : c.face);
            let mesh = this.florestaMeshesPS2[k][0];
            if (!mesh) {
                mesh = new THREE.InstancedMesh(geo, k === 0 ? this.matArvoreCruz : this.matArvoreFace, 1);
                mesh.frustumCulled = false;
                mesh.count = 0;
                mesh.layers.set(CAMADA_ARVORE_PS2);   // a câmera principal enxerga as duas camadas; o passe de sombra as separa
                this.florestaMeshesPS2[k][0] = mesh;
            } else {
                mesh.geometry.dispose();
                mesh.geometry = geo;
            }
        }
        // árvore híbrida (LOD 0 do retro): mesma instância dos cartões em cruz
        this.matArvoreHibrida.uniforms.uAlturaCartao.value = g.alturaTotal;
        const hib = this.config.arvore.hibrida;
        this.matArvoreHibrida.uniforms.uTamFolha.value = Math.max(0, hib.tamanhoFolha);
        const nFolhas = Math.max(1, Math.round(hib.folhas));
        if (!this.arvoreHibrida || nFolhas !== this.folhasHibrida) {
            const h = gerarArvoreHibrida(nFolhas);
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.BufferAttribute(h.positions, 3));
            geo.setAttribute('aFolha', new THREE.BufferAttribute(h.folha, 4));
            geo.setAttribute('aTipo', new THREE.BufferAttribute(h.tipo, 3));
            geo.setIndex(new THREE.BufferAttribute(h.indices, 1));
            if (!this.arvoreHibrida) {
                this.arvoreHibrida = new THREE.InstancedMesh(geo, this.matArvoreHibrida, 1);
                this.arvoreHibrida.frustumCulled = false;
                this.arvoreHibrida.count = 0;
                this.arvoreHibrida.visible = false;
                this.arvoreHibrida.layers.set(CAMADA_ARVORE_HIBRIDA);
            } else {
                this.arvoreHibrida.geometry.dispose();
                this.arvoreHibrida.geometry = geo;
            }
            this.folhasHibrida = nFolhas;
        }
        this.garantirCapacidadeFloresta(Math.max(1, this.config.arvore.arvores.quantidade));
    }

    private garantirCapacidadeFloresta(qtd: number) {
        if (qtd <= this.florestaCap && this.florestaAttrs.length === 4) return;
        this.florestaCap = Math.max(qtd, this.florestaCap);
        for (const s of this.selecaoFloresta ?? []) s.chave = '';   // buffers novos: a seleção guardada não está neles
        this.florestaLotes = []; this.florestaAttrs = [];
        this.florestaLotesSombra = []; this.florestaAttrsSombra = [];
        const novo = () => {
            const attr = new THREE.InstancedBufferAttribute(new Float32Array(this.florestaCap * 16), 16);
            attr.setUsage(THREE.DynamicDrawUsage);
            return attr;
        };
        for (let k = 0; k < 4; ++k) {
            const attr = novo(), attrSombra = novo();
            this.florestaLotes.push(attr.array as Float32Array); this.florestaAttrs.push(attr);
            this.florestaLotesSombra.push(attrSombra.array as Float32Array); this.florestaAttrsSombra.push(attrSombra);
            for (const mesh of this.florestaMeshes[k]) mesh.instanceMatrix = attr;
            for (const mesh of this.florestaMeshesPS2[k]) mesh.instanceMatrix = attr;
        }
    }

    /** marca para envio à GPU só o trecho usado do buffer (o buffer inteiro tem folga e chega a vários MB) */
    private static enviar(attr: THREE.BufferAttribute, usados: number) {
        if (usados <= 0) return;
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, usados * attr.itemSize);
        attr.needsUpdate = true;
    }

    garantirCapacidadeGrama(qtd: number) {
        if (qtd <= this.gramaCap && this.gramaAttr) return;
        this.gramaCap = Math.max(qtd, this.gramaCap, 1);
        this.gramaLote = new Float32Array(this.gramaCap * 16);
        this.gramaAttr = new THREE.InstancedBufferAttribute(this.gramaLote, 16);
        this.gramaAttr.setUsage(THREE.DynamicDrawUsage);
        this.gramaMesh.instanceMatrix = this.gramaAttr;

        this.gramaLoteCor = new Float32Array(this.gramaCap * 3);
        this.gramaCorAttr = new THREE.InstancedBufferAttribute(this.gramaLoteCor, 3);
        this.gramaCorAttr.setUsage(THREE.DynamicDrawUsage);
        this.gramaMesh.instanceColor = this.gramaCorAttr;
    }

    /** meshes de terreno carregados (a grama em camadas desenha os mais próximos de novo) */
    *meshesTerreno(): Iterable<THREE.Mesh> { for (const ch of this.chunks.values()) yield ch.mesh; }

    /** escolhe as moitas e a grama alta perto da câmera (só no estilo retro) */
    atualizarCartoes(ref: { x: number; y: number; z: number }) {
        for (const c of this.cartoes) c.atualizar(ref, this.estiloPS2);
    }

    /** `n`: quantos tufos a seleção deste frame escreveu no lote */
    atualizarGrama(n: number) {
        if (this.gramaAttr) WorldBuilder.enviar(this.gramaAttr, n);
        if (this.gramaCorAttr) WorldBuilder.enviar(this.gramaCorAttr, n);
    }

    /**
     * Seleção das árvores guardada por passada (quadro e sombra): refeita só quando a câmera (ou o carro) andou alguns
     * metros, um chunk entrou ou saiu, ou o LOD mudou. Antes eram todas as árvores perto, duas vezes por quadro, e o
     * envio delas para a placa de vídeo a cada quadro.
     */
    private readonly selecaoFloresta = [
        { x: NaN, y: NaN, z: NaN, chave: '', cont: [0, 0, 0, 0] },
        { x: NaN, y: NaN, z: NaN, chave: '', cont: [0, 0, 0, 0] },
    ];

    atualizarFlorestaLods(ref: { x: number; y: number; z: number }, sombraPass: boolean) {
        const ps2 = this.estiloPS2;
        // no passe de sombra o estilo PS2 também seleciona: os cartões entram no mapa pela segunda passada
        // (material de profundidade com alpha test; ver Jogo.renderizarSombra). A seleção do quadro principal refaz tudo.
        const lotes = sombraPass ? this.florestaLotesSombra : this.florestaLotes;
        const attrs = sombraPass ? this.florestaAttrsSombra : this.florestaAttrs;
        const sel = this.selecaoFloresta[sombraPass ? 1 : 0];
        const l = this.floresta.limitesLOD();
        const chave = `${this.floresta.versao}|${l.l1}|${l.l2}|${l.l3}|${l.max}|${this.config.opcoes.alcanceSombra}|${ps2}|${lotes[0].length}`;
        const passo = sombraPass ? 6 : 2.5;   // m andados até refazer (a troca de LOD anda junto: imperceptível)
        const dx = ref.x - sel.x, dy = ref.y - sel.y, dz = ref.z - sel.z;
        const refazer = chave !== sel.chave || !(dx * dx + dy * dy + dz * dz < passo * passo);
        if (refazer) {
            sel.cont = this.floresta.selecionar(ref, sombraPass, lotes);
            sel.x = ref.x; sel.y = ref.y; sel.z = ref.z; sel.chave = chave;
        }
        const cont = sel.cont;
        for (let k = 0; k < 4; ++k) {
            const attr = attrs[k];
            if (refazer) WorldBuilder.enviar(attr, cont[k]);
            for (const mesh of this.florestaMeshes[k]) {
                mesh.instanceMatrix = attr;
                mesh.count = ps2 ? 0 : cont[k];
                mesh.visible = !ps2 && cont[k] > 0;
            }
            for (const mesh of this.florestaMeshesPS2[k]) {
                mesh.instanceMatrix = attr;
                mesh.count = ps2 ? cont[k] : 0;
                mesh.visible = ps2 && cont[k] > 0;
            }
        }
        // retro, LOD 0: no quadro principal a árvore híbrida entra no lugar dos cartões em cruz. No passe de sombra
        // ficam os cartões (a híbrida está numa camada que o passe de sombra não desenha)
        const hib = this.arvoreHibrida;
        if (hib) {
            const usar = ps2 && this.config.arvore.hibrida.ligada && !sombraPass;
            hib.instanceMatrix = attrs[0];
            this.matArvoreHibrida.uniforms.uDistLod1.value = Math.max(1, this.config.arvore.lod.lod1);
            hib.count = usar ? cont[0] : 0;
            hib.visible = usar && cont[0] > 0;
            if (usar) for (const mesh of this.florestaMeshesPS2[0]) { mesh.count = 0; mesh.visible = false; }
        }
    }

    /**
     * Altura da superfície sob (x, z): só o terreno. O asfalto está no mesmo plano dele (a pista molda o terreno e o
     * asfalto é recortado dos seus triângulos), então não existe mais troca de plano ao entrar na pista.
     * `offsetprofundidadegrama` (0 por padrão) ainda afunda a grama em relação ao asfalto, se o usuário quiser.
     */
    alturaSuperficie = (x: number, z: number): number => {
        const h = this.terreno.obterAlturaMundo(x, z);
        const off = this.config.terreno.superficie.offsetprofundidadegrama;
        if (off !== 0 && !this.estrada.estaNoAsfalto(x, z)) return h - off;
        return h;
    };

}