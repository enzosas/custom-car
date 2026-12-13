// EfeitosDrift.ts - efeitos visuais gerados pelo carro: marcas de pneu e partículas (fumaça, grama, folhas, areia, neve, poeira).
import * as THREE from 'three';
import { GAME_CONFIG } from '@/core/config';
import { randGlobal } from '@/core/Random';
import type { Veiculo } from './Veiculo';
import { RastroPneu } from '@/graphics/RastroPneu';
import { SistemaParticulas, TipoNuvem } from '@/graphics/Particulas';
import {
    type UniformsCompartilhados,
    criarMaterialRastro,
    criarMaterialParticula,
    criarMaterialFolha,
} from '@/graphics/materialPrincipal';
import { carregarTexturaMoita } from '@/graphics/texturasPS2';
import type { SaidaPaleta } from '@/world/Paleta';

type Buffers = { pos: Float32Array; cor: Float32Array };

/** as emissões foram afinadas a 60 fps (valores "por frame"); aqui viram "por segundo" para não dependerem do framerate */
const TAXA_FRAME = 60;
/** a superfície sob a roda (bioma, altitude) muda devagar: relê no máximo a cada tanto de segundos */
const INTERVALO_SUPERFICIE = 0.15;
/** rodando fora do asfalto: velocidade mínima (m/s) para levantar areia, neve e poeira */
const VEL_MIN_NUVEM = 6;
/** pedaços de grama e folhas: começam a sair acima desta velocidade (m/s) e chegam à chance máxima FAIXA_GRAMA m/s depois */
const VEL_MIN_GRAMA = 18, FAIXA_GRAMA = 24;
/** nuvens por segundo, por roda, a plena superfície de areia/neve: de VEL_MIN_NUVEM até a velocidade máxima do carro */
const TAXA_NUVEM_MIN = 8, TAXA_NUVEM_MAX = 30;
/** o mesmo para a poeira da rocha: poucas */
const TAXA_POEIRA_MIN = 1.5, TAXA_POEIRA_MAX = 5;
/** opacidade das nuvens de areia/neve levantadas só por rodar (no drift é 1) */
const FORCA_NUVEM_ROLANDO = 0.85;

// tipos de emissão "rodando fora do asfalto": índice em devidoRolando[roda]
const K_AREIA = 0, K_NEVE = 1, K_POEIRA = 2, K_GRAMA = 3, K_FOLHA = 4, N_TIPOS = 5;

const COR_NEVE = { x: 0.97, y: 0.98, z: 1.0 };

/** fotos das folhas do estilo retro (public/texturas/), na ordem; as que não existirem são puladas (no máximo 2) */
const FOTOS_FOLHA = ['folha1.png', 'folha2.png'];
/** o mesmo para os filetes de grama arrancados (vão nas posições 2 e 3 do material) */
const FOTOS_GRAMA = ['grama_levantada1.png', 'grama_levantada2.png'];

const novaSuperficie = (): SaidaPaleta => ({ r: 0, g: 0, b: 0, arvore: 1, grama: 1, neve: 0, rocha: 0, deserto: 0, outono: 0 });

export class EfeitosDrift {
    private readonly rastroPneus: RastroPneu;
    private readonly particulas = new SistemaParticulas();

    private readonly matRastro: THREE.ShaderMaterial;
    private readonly matParticula: THREE.ShaderMaterial;

    private readonly rastroMesh: THREE.Mesh;
    private readonly particulasMesh: THREE.Mesh;

    private readonly rastroBuf: Buffers = { pos: new Float32Array(0), cor: new Float32Array(0) };
    private readonly particulasBuf: Buffers = { pos: new Float32Array(0), cor: new Float32Array(0) };

    // folhas com foto (estilo retro)
    readonly matFolha: THREE.ShaderMaterial;
    private readonly folhasMesh: THREE.Mesh;
    private readonly folhasBuf = { pos: new Float32Array(0), cor: new Float32Array(0), folha: new Float32Array(0) };
    /** altura/largura de cada foto: posições 0 e 1 = folhas, 2 e 3 = tufos de grama */
    private readonly aspectoFolhas: number[] = [0.7, 0.7, 1.3, 1.3];
    private nFotosFolha = 0;
    private nFotosGrama = 0;
    /** por fita de marca (rodas traseiras): se o último ponto foi gravado (senão a próxima marca começa uma fita nova) */
    private readonly marcaAnterior = [false, false];

    private estavaDerrapandoAnterior = false;

    // por roda: partículas "devidas" (fração que sobra de um frame para o outro) e a última superfície lida
    private readonly devidoDrift = [0, 0, 0, 0];
    private readonly devidoRolando = [0, 1, 2, 3].map(() => new Float64Array(N_TIPOS));
    private readonly superficies = [novaSuperficie(), novaSuperficie(), novaSuperficie(), novaSuperficie()];
    private readonly tempoSuperficie = [0, 0, 0, 0];
    private readonly corTmp = { x: 0, y: 0, z: 0 };

    constructor(
        scene: THREE.Scene,
        uniforms: UniformsCompartilhados,
        private readonly veiculo: Veiculo,
        /** diz se o ponto (x,z) está sobre o asfalto */
        private readonly estaNoAsfalto: (x: number, z: number) => boolean,
        /** preenche a cor e os pesos de superfície (neve, rocha, deserto, outono) do terreno em (x,z) */
        private readonly superficieEm: (x: number, z: number, saida: SaidaPaleta) => void,
        private readonly config = GAME_CONFIG,
    ) {
        this.rastroPneus = new RastroPneu(config.carro.rodas.largura, 8.0);
        this.matRastro = criarMaterialRastro(uniforms);
        this.matParticula = criarMaterialParticula(uniforms);

        this.rastroMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.matRastro);
        this.rastroMesh.frustumCulled = false;
        scene.add(this.rastroMesh);

        this.particulasMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.matParticula);
        this.particulasMesh.frustumCulled = false;
        scene.add(this.particulasMesh);

        this.matFolha = criarMaterialFolha(uniforms);
        this.folhasMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.matFolha);
        this.folhasMesh.frustumCulled = false;
        this.folhasMesh.visible = false;
        scene.add(this.folhasMesh);
        void this.carregarFotosFolha();
    }

    /** carrega as fotos das folhas e dos tufos de grama; sem elas, o retro continua com as partículas de triângulo */
    private async carregarFotosFolha() {
        const u = this.matFolha.uniforms;
        const carregar = async (nomes: string[], base: number) => {
            const fotos = await Promise.all(nomes.map((n) => carregarTexturaMoita(n)));
            let n = 0;
            for (const f of fotos) {
                if (!f || n >= 2) continue;
                const i = base + n++;
                u[`uTexFolha${i}`].value = f.textura;
                (u[`uMediaFolha${i}`].value as THREE.Vector3).set(f.media[0], f.media[1], f.media[2]);
                this.aspectoFolhas[i] = f.altura / f.largura;
            }
            return n;
        };
        const [nF, nG] = await Promise.all([carregar(FOTOS_FOLHA, 0), carregar(FOTOS_GRAMA, 2)]);
        this.nFotosFolha = nF; this.nFotosGrama = nG;
        // todo sampler precisa de uma textura válida
        for (let i = 0; i < 4; ++i) if (!u[`uTexFolha${i}`].value) u[`uTexFolha${i}`].value = u.uTexFolha0.value ?? u.uTexFolha2.value;
        if (nF || nG) console.log(`partículas com foto: ${nF} folha(s) e ${nG} tufo(s) de grama de texturas/`);
    }

    setLarguraRastro(largura: number) { this.rastroPneus.setLargura(largura); }

    setWireframe(ativo: boolean) { this.matRastro.wireframe = ativo; }

    /** esconde/mostra tudo (usado no passe de sombra, que não deve desenhar efeitos) */
    setVisivel(visivel: boolean) {
        this.rastroMesh.visible = visivel;
        this.particulasMesh.visible = visivel;
        this.folhasMesh.visible = visivel;
    }

    /** superfície sob a roda, relida só de tempos em tempos */
    private superficie(roda: number, x: number, z: number): SaidaPaleta {
        if (this.tempoSuperficie[roda] <= 0) {
            this.superficieEm(x, z, this.superficies[roda]);
            this.tempoSuperficie[roda] = INTERVALO_SUPERFICIE;
        }
        return this.superficies[roda];
    }

    /** simulação: atualiza o que já existe e emite novos pontos de rastro / partículas */
    atualizar(dt: number) {
        const v = this.veiculo;
        this.rastroPneus.update(dt);

        if (v.estaDerrapando()) {
            const intensidade = v.getIntensidadeDrift();
            const retro = this.config.opcoes.estiloPS2;
            for (let roda = 2; roda < 4; ++roda) {  // rodas traseiras: fitas 0 e 1
                const pos = v.getPosContatoRoda(roda);
                let forca = intensidade;
                // no retro a borracha só marca o asfalto (e, se ligado, a rocha, mais fraco); na terra e na grama, nada
                if (retro && !this.estaNoAsfalto(pos.x, pos.z)) {
                    const naPedra = this.config.terreno.marcasRetro.naPedra && this.superficie(roda, pos.x, pos.z).rocha > 0.5;
                    if (!naPedra) { this.marcaAnterior[roda - 2] = false; continue; }
                    forca *= 0.5;
                }
                this.rastroPneus.adicionarPontoRoda(roda - 2, pos, v.getEixoLateralRoda(roda), forca, this.estavaDerrapandoAnterior && this.marcaAnterior[roda - 2]);
                this.marcaAnterior[roda - 2] = true;
            }
            this.estavaDerrapandoAnterior = true;
        } else {
            this.estavaDerrapandoAnterior = false;
        }

        // interruptor do painel (terreno > superficie): desligado, nenhuma partícula existe nem é emitida
        if (!this.config.terreno.superficie.particulas) {
            this.particulas.limpar();
            return;
        }

        this.particulas.update(dt);

        const derrapando = v.estaDerrapando();
        const intensidade = derrapando ? v.getIntensidadeDrift() : 0;
        const vel = v.getVelocidade();   // m/s
        const velVec = v.getVelocidadeVetor();
        const noChao = !v.estaNoAr();
        // chance (por frame a 60 fps) de uma roda soltar um pedaço de grama ou folha fora do asfalto
        const chanceRolando = vel > VEL_MIN_GRAMA ? Math.min(1, ((vel - VEL_MIN_GRAMA) / FAIXA_GRAMA * 5.0 + 0.1) / 100) : 0;
        // 0..1: da velocidade mínima das nuvens até a velocidade máxima do carro
        const velMax = this.config.carro.fisica.velMaxKmh / 3.6;
        // neve e areia: no retro a quantidade e a velocidade mínima vêm do painel; o low poly fica como era
        const retro = this.config.opcoes.estiloPS2;
        const cn = this.config.terreno.neveAreia;
        const velMinNuvem = retro ? Math.max(0, cn.velocidadeMinima) / 3.6 : VEL_MIN_NUVEM;
        const escalaNuvem = retro ? Math.max(0, cn.quantidade) / TAXA_NUVEM_MAX : 1;
        const escalaDriftNuvem = retro ? Math.max(0, cn.drift) : 1;
        const fracVel = Math.min(1, Math.max(0, (vel - velMinNuvem) / Math.max(0.01, velMax - velMinNuvem)));
        // folhas com foto (estilo retro, com as fotos carregadas): bem mais folhas, já em velocidades baixas
        const cf = this.config.terreno.folhas;
        const folhasFoto = this.config.opcoes.estiloPS2 && this.nFotosFolha > 0;
        const cg = this.config.terreno.gramaLevantada;
        const gramaFoto = this.config.opcoes.estiloPS2 && this.nFotosGrama > 0;
        const velMinGramaFoto = Math.max(0, cg.velocidadeMinima) / 3.6;
        const fracGrama = Math.min(1, Math.max(0, (vel - velMinGramaFoto) / Math.max(0.01, velMax - velMinGramaFoto)));
        const taxaGramaFoto = vel > velMinGramaFoto ? Math.max(0, cg.quantidade) * (0.3 + 0.7 * fracGrama) * (1 + intensidade) : 0;
        const velMinFolha = Math.max(0, cf.velocidadeMinima) / 3.6;
        const fracFolha = Math.min(1, Math.max(0, (vel - velMinFolha) / Math.max(0.01, velMax - velMinFolha)));
        const taxaFolhaFoto = vel > velMinFolha ? Math.max(0, cf.quantidade) * (0.3 + 0.7 * fracFolha) * (1 + intensidade) : 0;
        let velMinRolando = folhasFoto ? Math.min(velMinNuvem, velMinFolha) : velMinNuvem;
        if (gramaFoto) velMinRolando = Math.min(velMinRolando, velMinGramaFoto);

        for (let roda = 0; roda < 4; ++roda) {
            this.tempoSuperficie[roda] -= dt;
            const pos = v.getPosContatoRoda(roda);
            const noAsfalto = this.estaNoAsfalto(pos.x, pos.z);

            // ---- drift (rodas traseiras): no asfalto, sempre a fumaça padrão; fora dele, areia/neve no deserto e na neve ----
            if (derrapando && roda >= 2) {
                this.devidoDrift[roda] += Math.max(1, Math.trunc(intensidade * 8)) * TAXA_FRAME * dt;
                const n = Math.floor(this.devidoDrift[roda]);
                this.devidoDrift[roda] -= n;
                if (n > 0) {
                    if (noAsfalto) {
                        this.particulas.emitirFumaca(pos, velVec, dt, n);
                    } else {
                        const s = this.superficie(roda, pos.x, pos.z);
                        let nAreia = 0, nNeve = 0;
                        for (let i = 0; i < n; ++i) {
                            const u = randGlobal.randFloat(0, 1);
                            if (u < s.neve) ++nNeve;
                            else if (u < s.neve + s.deserto) ++nAreia;   // nos outros terrenos o drift só levanta o que a roda já levanta (abaixo)
                        }
                        // retro: mais nuvens no drift (a parte fracionária vira chance de uma a mais)
                        const mais = (k: number) => { const x = k * escalaDriftNuvem; return Math.floor(x) + (randGlobal.randFloat(0, 1) < x - Math.floor(x) ? 1 : 0); };
                        if (escalaDriftNuvem !== 1) { nAreia = mais(nAreia); nNeve = mais(nNeve); }
                        this.corTmp.x = s.r; this.corTmp.y = s.g; this.corTmp.z = s.b;
                        if (nAreia) this.particulas.emitirNuvem(TipoNuvem.AREIA, pos, velVec, dt, nAreia, this.corTmp);
                        if (nNeve) this.particulas.emitirNuvem(TipoNuvem.NEVE, pos, velVec, dt, nNeve, COR_NEVE);
                    }
                }
            } else {
                this.devidoDrift[roda] = 0;
            }

            // ---- rodando fora do asfalto (no terreno em si): o que sai depende da superfície sob a roda ----
            // cada tipo tem a sua taxa, proporcional ao peso dele naquele ponto (nas divisas os tipos se misturam)
            const dev = this.devidoRolando[roda];
            if (noChao && !noAsfalto && vel > velMinRolando) {
                const s = this.superficie(roda, pos.x, pos.z);
                const nuvens = vel > velMinNuvem ? 1 : 0;
                const taxaNuvem = (TAXA_NUVEM_MIN + (TAXA_NUVEM_MAX - TAXA_NUVEM_MIN) * fracVel) * nuvens * escalaNuvem;
                const taxaPoeira = (TAXA_POEIRA_MIN + (TAXA_POEIRA_MAX - TAXA_POEIRA_MIN) * fracVel) * nuvens;
                const pesoGrama = Math.max(0, 1 - s.neve - s.deserto - s.rocha - s.outono);
                const taxaGrama = chanceRolando * TAXA_FRAME;

                dev[K_AREIA] += s.deserto * taxaNuvem * dt;
                dev[K_NEVE] += s.neve * taxaNuvem * dt;
                dev[K_POEIRA] += s.rocha * taxaPoeira * dt;
                dev[K_GRAMA] += pesoGrama * (gramaFoto ? taxaGramaFoto : taxaGrama) * dt;
                dev[K_FOLHA] += s.outono * (folhasFoto ? taxaFolhaFoto : taxaGrama) * dt;

                this.corTmp.x = s.r; this.corTmp.y = s.g; this.corTmp.z = s.b;
                const nAreia = Math.floor(dev[K_AREIA]); dev[K_AREIA] -= nAreia;
                const nNeve = Math.floor(dev[K_NEVE]); dev[K_NEVE] -= nNeve;
                const nPoeira = Math.floor(dev[K_POEIRA]); dev[K_POEIRA] -= nPoeira;
                const nGrama = Math.floor(dev[K_GRAMA]); dev[K_GRAMA] -= nGrama;
                const nFolha = Math.floor(dev[K_FOLHA]); dev[K_FOLHA] -= nFolha;

                if (nAreia) this.particulas.emitirNuvem(TipoNuvem.AREIA, pos, velVec, dt, nAreia, this.corTmp, FORCA_NUVEM_ROLANDO);
                if (nNeve) this.particulas.emitirNuvem(TipoNuvem.NEVE, pos, velVec, dt, nNeve, COR_NEVE, FORCA_NUVEM_ROLANDO);
                if (nPoeira) this.particulas.emitirNuvem(TipoNuvem.POEIRA, pos, velVec, dt, nPoeira, this.corTmp);   // cor ignorada: poeira é cinza
                if (nGrama) {
                    if (gramaFoto) this.particulas.emitirGramaFoto(pos, velVec, nGrama, this.corTmp, 2, this.nFotosGrama, Math.max(0.02, cg.tamanho));
                    else this.particulas.emitirGrama(pos, velVec, nGrama, this.corTmp);
                }
                if (nFolha) {
                    if (folhasFoto) this.particulas.emitirFolhaFoto(pos, velVec, nFolha, this.corTmp, this.nFotosFolha, Math.max(0.02, cf.tamanho));
                    else this.particulas.emitirFolha(pos, velVec, nFolha, this.corTmp);
                }
            } else {
                dev.fill(0);
            }
        }
    }

    /** copia o estado atual para as malhas (camRight/camUp orientam as partículas, que são billboards) */
    atualizarGeometria(camRight: THREE.Vector3, camUp: THREE.Vector3) {
        const nR = this.rastroPneus.gerarGeometria(this.rastroBuf);
        this.sincronizarBuffer(this.rastroMesh.geometry, 'position', this.rastroBuf.pos, 3, nR);
        this.sincronizarBuffer(this.rastroMesh.geometry, 'color', this.rastroBuf.cor, 3, nR);
        this.rastroMesh.geometry.setDrawRange(0, nR);
        this.rastroMesh.visible = nR > 0;

        const nP = this.particulas.gerarGeometria(
            { x: camRight.x, y: camRight.y, z: camRight.z },
            { x: camUp.x, y: camUp.y, z: camUp.z },
            this.particulasBuf,
        );
        this.sincronizarBuffer(this.particulasMesh.geometry, 'position', this.particulasBuf.pos, 3, nP);
        this.sincronizarBuffer(this.particulasMesh.geometry, 'aCor', this.particulasBuf.cor, 4, nP);
        this.particulasMesh.geometry.setDrawRange(0, nP);
        this.particulasMesh.visible = nP > 0;

        const u = this.matFolha.uniforms;
        u.uCorFotoFolha.value = Math.max(0, Math.min(1, this.config.terreno.folhas.corFoto));
        u.uCorFotoGrama.value = Math.max(0, Math.min(1, this.config.terreno.gramaLevantada.corFoto));
        const nF = this.particulas.gerarGeometriaFolhas(
            { x: camRight.x, y: camRight.y, z: camRight.z },
            { x: camUp.x, y: camUp.y, z: camUp.z },
            this.aspectoFolhas, this.folhasBuf,
        );
        const g = this.folhasMesh.geometry;
        this.sincronizarBuffer(g, 'position', this.folhasBuf.pos, 3, nF);
        this.sincronizarBuffer(g, 'aCor', this.folhasBuf.cor, 4, nF);
        this.sincronizarBuffer(g, 'aFolha', this.folhasBuf.folha, 4, nF);
        g.setDrawRange(0, nF);
        this.folhasMesh.visible = nF > 0;
    }

    dispose() {
        this.rastroMesh.geometry.dispose();
        this.particulasMesh.geometry.dispose();
        this.folhasMesh.geometry.dispose();
        this.matFolha.dispose();
        this.matRastro.dispose();
        this.matParticula.dispose();
    }

    /** `n`: vértices escritos neste frame; só esse trecho vai para a GPU (o buffer tem folga e cresce dobrando) */
    private sincronizarBuffer(geo: THREE.BufferGeometry, nome: string, arr: Float32Array, itemSize: number, n: number) {
        const atual = geo.getAttribute(nome) as THREE.BufferAttribute | undefined;
        if (!atual || atual.array !== arr) {
            const a = new THREE.BufferAttribute(arr, itemSize);
            a.setUsage(THREE.DynamicDrawUsage);
            geo.setAttribute(nome, a);
        } else if (n > 0) {
            atual.clearUpdateRanges();
            atual.addUpdateRange(0, n * itemSize);
            atual.needsUpdate = true;
        }
    }
}
