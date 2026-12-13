// materialPrincipal.ts   materiais do jogo (shader principal, rastro, profundidade, part culas).
import * as THREE from 'three';
import { GAME_CONFIG } from '@/core/config';
import { corSol, corCeu, corAmbiente } from './cor';
import {
    vertexPrincipal, fragmentPrincipal, vertexProfundidade, fragmentProfundidade,
    vertexParticula, fragmentParticula, vertexCeu, fragmentCeu, vertexArvorePS2, vertexArvoreHibrida, fragmentArvorePS2,
    vertexProfundidadeArvore, fragmentProfundidadeArvore, glslSombra, vertexMoita, fragmentMoita, vertexFolha, fragmentFolha,
} from './shaders';
import type { Atmosfera } from './Atmosfera';
import { TILE_CHAO } from './texturasPS2';

/** Uniforms compartilhados por todos os materiais que usam o shader principal */
export function criarUniformsCompartilhados() {
    const l = GAME_CONFIG.luz.parametros;
    return {
        uLightDir: { value: new THREE.Vector3(0, 1, 0) },     // a direção vem da atmosfera (ver atualizarLuz)
        uLightColor: { value: new THREE.Vector3(...corSol(l)) },
        uAmbientColor: { value: new THREE.Vector3(...corAmbiente(l)) },
        uFogColor: { value: new THREE.Vector3(...corCeu(l)) },
        uNeblina: { value: l.neblina },
        uFogNear: { value: 500 },     // onde a neblina começa e onde cobre tudo; vêm da atmosfera (atualizarLuz)
        uFogFar: { value: 1500 },
        // brilho da neblina e do céu em volta do sol (ver glslHorizonte em shaders.ts)
        // tinta da copa de cada bioma (estilo retro, ver glslBiomaArvore): rgb e quanto (0 = a foto como é)
        uTintaBioma: { value: Array.from({ length: 8 }, () => new THREE.Vector4(1, 1, 1, 0)) },
        uNeveCopaBioma: { value: new Float32Array(8) },     // neve nas copas de cada bioma (0..1)
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunGlow: { value: new THREE.Vector3(1, 1, 1) },
        uSunGlowAmt: { value: 0 },
        uAmbient: { value: l.intensidadeAmbiente },
        uDiffuse: { value: l.intensidadeDifusa },
        uSpecular: { value: l.intensidadeEspecular },
        uShininess: { value: l.shininess },
        uShadowMap: { value: null as THREE.Texture | null },
        uShadowTexel: { value: new THREE.Vector2(1 / 4096, 1 / 4096) },
        uShadowOn: { value: 0 },
        // sombra RELATIVA (ver shaders.ts): longe da origem as matrizes absolutas perdem precisão em float32
        uLightSpaceCam: { value: new THREE.Matrix4() },   // passe principal: luz * translação(câmera - origem da sombra)
        uLightSpaceRel: { value: new THREE.Matrix4() },   // passe de profundidade: luz * vista, relativa à origem
        uOrigemSombra: { value: new THREE.Vector3() },    // origem da sombra (valor em float32)
        // faróis do carro (ver Farois.ts e luzFarois em shaders.ts): posições relativas à câmera
        uFarolPos: { value: [new THREE.Vector3(), new THREE.Vector3()] },
        uFarolFrente: { value: new THREE.Vector3(0, 0, 1) },
        uFarolDireita: { value: new THREE.Vector3(1, 0, 0) },
        uFarolParam: { value: new THREE.Vector4(0, 60, 0.6, 0.18) },   // intensidade 0 = desligados
        uFarolCor: { value: new THREE.Vector3(1, 0.95, 0.82) },
    };
}

export type UniformsCompartilhados = ReturnType<typeof criarUniformsCompartilhados>;

/**
 * Faz um material do three (Phong/Standard, como os do carro .glb) receber a sombra do jogo. A sombra do jogo é um mapa
 * próprio (ShadowMap.ts), que os materiais do three não conhecem: sem isto o carro .glb nunca fica sob a sombra das
 * árvores. A posição entra relativa à câmera, como no shader principal, e a sombra escurece só a luz direta do sol.
 */
export function ligarSombraDoJogo(m: THREE.Material, u: UniformsCompartilhados, amassados?: UniformsAmassados) {
    m.onBeforeCompile = (sh) => {
        if (amassados) {
            Object.assign(sh.uniforms, amassados);
            sh.vertexShader = sh.vertexShader
                .replace('#include <common>', `#include <common>\n${glslAmassados}`)
                .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
    vec3 amassadoLocal = aplicarAmassados(position, objectNormal);`)
                .replace('#include <begin_vertex>', '#include <begin_vertex>\n    transformed += amassadoLocal;');
        }
        sh.uniforms.uShadowMap = u.uShadowMap;
        sh.uniforms.uShadowTexel = u.uShadowTexel;
        sh.uniforms.uShadowOn = u.uShadowOn;
        sh.uniforms.uLightSpaceCam = u.uLightSpaceCam;
        sh.uniforms.uLightDir = u.uLightDir;
        sh.vertexShader = sh.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vRelSombra;')
            .replace('#include <project_vertex>', '#include <project_vertex>\n    vRelSombra = mvPosition.xyz * mat3(viewMatrix);');
        sh.fragmentShader = sh.fragmentShader
            .replace('#include <common>', `#include <common>
varying vec3 vRelSombra;
uniform mat4 uLightSpaceCam;
uniform vec3 uLightDir;
${glslSombra}`)
            .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
    {
        vec3 nMundo = normalize((vec4(normal, 0.0) * viewMatrix).xyz);   // a normal do three está no espaço da vista
        vec3 lDirS = normalize(uLightDir);
        if (uShadowOn > 0.5 && dot(nMundo, lDirS) > 0.0) {
            float s = calcularSombra(uLightSpaceCam * vec4(vRelSombra, 1.0), nMundo, lDirS) * 0.60;
            reflectedLight.directDiffuse *= 1.0 - s;
            reflectedLight.directSpecular *= 1.0 - s;
        }
    }`);
    };
    m.customProgramCacheKey = () => (amassados ? 'sombraJogoAmassados' : 'sombraJogo');
    m.needsUpdate = true;
}

/** quantos amassados o shader do carro guarda ao mesmo tempo */
export const MAX_AMASSADOS = 16;

/** uniforms dos amassados do carro .glb (um conjunto por carro, compartilhado por todos os materiais dele) */
export function criarUniformsAmassados() {
    return {
        uAmassN: { value: 0 },
        /** xyz: centro do amassado no mundo (na borda da carroceria); w: profundidade (m) */
        uAmassPos: { value: Array.from({ length: MAX_AMASSADOS }, () => new THREE.Vector4()) },
        /** xyz: direção para dentro do carro (mundo); w: raio (m) */
        uAmassDir: { value: Array.from({ length: MAX_AMASSADOS }, () => new THREE.Vector4()) },
        uAmassUp: { value: new THREE.Vector3(0, 1, 0) },
        uAmassMax: { value: 0.3 },
    };
}
export type UniformsAmassados = ReturnType<typeof criarUniformsAmassados>;

/**
 * Amassados: cada batida empurra os vértices para dentro do carro, mais no centro e sumindo até o raio (forma de
 * cosseno). A distância é medida no plano do carro (o tronco é vertical, então o amassado vai do chão ao teto). Os
 * amassados se somam, até uAmassMax. A normal é inclinada pelo gradiente da deformação, para a luz mostrar o afundado.
 */
const glslAmassados = /* glsl */ `
uniform int uAmassN;
uniform vec4 uAmassPos[${MAX_AMASSADOS}];
uniform vec4 uAmassDir[${MAX_AMASSADOS}];
uniform vec3 uAmassUp;
uniform float uAmassMax;
vec3 aplicarAmassados(vec3 pos, inout vec3 nObj) {
    if (uAmassN <= 0) return vec3(0.0);
    mat3 M = mat3(modelMatrix);
    vec3 wp = (modelMatrix * vec4(pos, 1.0)).xyz;
    vec3 nW = normalize(transpose(inverse(M)) * nObj);
    vec3 desl = vec3(0.0), grad = vec3(0.0);
    for (int i = 0; i < ${MAX_AMASSADOS}; ++i) {
        if (i >= uAmassN) break;
        vec3 p = wp - uAmassPos[i].xyz;
        p -= uAmassUp * dot(p, uAmassUp);
        float r = length(p), R = uAmassDir[i].w;
        if (r >= R) continue;
        float t = r / R;
        float f = 0.5 + 0.5 * cos(3.14159265 * t);
        float df = -0.5 * 3.14159265 * sin(3.14159265 * t) / R;
        vec3 d = uAmassDir[i].xyz;
        desl += d * (uAmassPos[i].w * f);
        // a normal só muda onde a superfície está de frente para a batida (dot(d, n) != 0)
        grad += (p / max(r, 1e-4)) * (uAmassPos[i].w * df * dot(d, nW));
    }
    float L = length(desl);
    if (L < 1e-5) return vec3(0.0);
    if (L > uAmassMax) { float k = uAmassMax / L; desl *= k; grad *= k; }
    grad -= nW * dot(grad, nW);
    vec3 nW2 = normalize(nW - grad);
    nObj = transpose(M) * nW2;
    return inverse(M) * desl;
}
`;

/** passa a atmosfera do frame (sol, cores, neblina) para os uniforms compartilhados */
export function atualizarLuz(u: UniformsCompartilhados, a: Atmosfera) {
    u.uLightDir.value.set(a.dirLuz[0], a.dirLuz[1], a.dirLuz[2]);
    u.uLightColor.value.set(a.corLuz[0], a.corLuz[1], a.corLuz[2]);
    u.uAmbientColor.value.set(a.corAmbiente[0], a.corAmbiente[1], a.corAmbiente[2]);
    u.uFogColor.value.set(a.corHorizonte[0], a.corHorizonte[1], a.corHorizonte[2]); // neblina sempre na cor do horizonte do céu
    u.uNeblina.value = a.neblina;
    u.uFogNear.value = a.neblinaInicio;
    u.uFogFar.value = a.neblinaFim;
    u.uAmbient.value = a.intAmbiente;
    u.uDiffuse.value = a.intDifusa;
    u.uSpecular.value = a.intEspecular;
    u.uShininess.value = a.shininess;
    u.uSunDir.value.set(a.dirSol[0], a.dirSol[1], a.dirSol[2]);
    u.uSunGlow.value.set(a.corBrilhoSol[0], a.corBrilhoSol[1], a.corBrilhoSol[2]);
    u.uSunGlowAmt.value = a.brilhoNeblina;
}

/** Domo do céu: gradiente, estrelas e sol. Fica no fundo (profundidade máxima), sem escrever profundidade. */
export function criarMaterialCeu(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexCeu,
        fragmentShader: fragmentCeu,
        side: THREE.BackSide,
        depthWrite: false,
        depthFunc: THREE.LessEqualDepth,   // o domo está exatamente na profundidade do fundo
        uniforms: {
            uFogColor: u.uFogColor, uSunDir: u.uSunDir, uSunGlow: u.uSunGlow, uSunGlowAmt: u.uSunGlowAmt,
            uZenith: { value: new THREE.Vector3(0.3, 0.5, 0.9) },
            uSunColor: { value: new THREE.Vector3(1, 1, 1) },
            uSunSize: { value: 0.035 },
            uSunBright: { value: 1.0 },
            uNight: { value: 0 },
            // camada de nuvens do estilo PS2 (só existe no shader com NUVENS_PS2; ver Ceu.atualizar)
            uTexNuvensCeu: { value: null as THREE.Texture | null },
            uNuvOff: { value: new THREE.Vector4() },
            uNuvTile: { value: new THREE.Vector2(1800, 600) },
            uNuvH: { value: 210 },
            uNuvCobertura: { value: 0.4 },
            uNuvOn: { value: 0 },
            uNuvNoite: { value: 0 },
        },
    });
}

export function criarMaterialPrincipal(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexPrincipal,
        fragmentShader: fragmentPrincipal,
        vertexColors: true,            // atributo `color` (aColor no C++)
        side: THREE.DoubleSide,        // glDisable(GL_CULL_FACE)
        uniforms: { ...u, uAlpha: { value: 1.0 } },
    });
}

/** chassi do carro vermelho: o shader principal com os amassados (#define AMASSADO), em coordenadas do chassi */
export function criarMaterialChassi(u: UniformsCompartilhados, amassados: UniformsAmassados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexPrincipal,
        fragmentShader: fragmentPrincipal,
        vertexColors: true,
        side: THREE.DoubleSide,
        defines: { AMASSADO: '' },
        uniforms: { ...u, uAlpha: { value: 1.0 }, uAmassN: amassados.uAmassN, uAmassPos: amassados.uAmassPos, uAmassDir: amassados.uAmassDir, uAmassMax: amassados.uAmassMax },
    });
}

/** nuvens low poly: o shader principal com a luz própria de nuvem (#define NUVEM); o brilho vem de ceu.nuvensBrilho */
export function criarMaterialNuvem(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexPrincipal,
        fragmentShader: fragmentPrincipal,
        vertexColors: true,
        side: THREE.DoubleSide,
        defines: { NUVEM: '' },
        uniforms: { ...u, uAlpha: { value: 1.0 }, uBrilhoNuvens: { value: 1.0 } },
    });
}

/**
 * Vegetação (árvores e tufos de grama): por enquanto o mesmo shader do asfalto, mas em materiais PRÓPRIOS, porque no
 * estilo PS2 eles passam a ter alpha test e textura, enquanto o terreno, o céu e o carro continuam no `matOpaco`.
 */
export function criarMaterialVegetacao(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexPrincipal,
        fragmentShader: fragmentPrincipal,
        vertexColors: true,
        side: THREE.DoubleSide,
        uniforms: { ...u, uAlpha: { value: 1.0 } },
    });
}

/**
 * Árvores do estilo PS2: cartões com alpha test. `face` = true gira o cartão para a câmera (árvores distantes);
 * false = cartões fixos em X (perto). O atlas entra em uTexArvore quando o estilo é ligado (WorldBuilder.definirEstilo).
 */
export function criarMaterialArvorePS2(u: UniformsCompartilhados, face: boolean): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexArvorePS2,
        fragmentShader: fragmentArvorePS2,
        defines: face ? { FACE_CAMERA: '1' } : {},
        side: THREE.DoubleSide,
        uniforms: { ...u, uTexArvore: { value: null as THREE.Texture | null }, uTamAtlas: { value: new THREE.Vector2(512, 256) } },
    });
}

/** Árvore híbrida do estilo retro (LOD 0): tronco sólido + cartões de folhagem; o atlas e o perfil entram pelo WorldBuilder */
export function criarMaterialArvoreHibrida(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexArvoreHibrida,
        fragmentShader: fragmentArvorePS2,
        defines: { HIBRIDA: '1' },
        side: THREE.DoubleSide,
        uniforms: {
            ...u,
            uTexArvore: { value: null as THREE.Texture | null },
            uTamAtlas: { value: new THREE.Vector2(512, 256) },
            uPerfilArvore: { value: new Float32Array(48) },
            uCorTronco: { value: [0, 1, 2, 3].map(() => new THREE.Vector3(0.12, 0.1, 0.08)) },
            uTexFoto: { value: null as THREE.Texture | null },
            uTamFoto: { value: new THREE.Vector2(512, 256) },
            uDistLod1: { value: 300 },
            uAlturaCartao: { value: 1 },
            uTamFolha: { value: 1 },
        },
    });
}

/** Moitas do estilo retro (ver fragmentMoita): a foto entra em uTexMoita quando carrega (WorldBuilder.carregarTexturasExternas) */
export function criarMaterialMoita(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexMoita,
        fragmentShader: fragmentMoita,
        side: THREE.DoubleSide,
        uniforms: {
            ...u,
            uTexMoita: { value: null as THREE.Texture | null },
            uTamMoita: { value: new THREE.Vector2(1024, 388) },
            uCorMediaMoita: { value: new THREE.Vector3(0.19, 0.25, 0.07) },
            uCorFotoMoita: { value: 0.3 },
            uBrilhoMoita: { value: 0.85 },
            uAlcanceMoita: { value: 300 },
        },
    });
}

/**
 * Liga/desliga a variante PS2 de um material: o shader recebe `#define ESTILO_PS2` e o three recompila o programa.
 * O mesmo objeto de material continua em uso (nenhum mesh precisa ser trocado).
 */
export function definirEstiloMaterial(m: THREE.ShaderMaterial, ps2: boolean, extras: string[] = []) {
    const defines: Record<string, string | number | boolean> = { ...(m.defines ?? {}) };
    for (const nome of ['ESTILO_PS2', ...extras]) { if (ps2) defines[nome] = '1'; else delete defines[nome]; }
    m.defines = defines;
    m.needsUpdate = true;
}

/**
 * Terreno (grama e asfalto no mesmo mesh): o shader principal, em material próprio. No estilo PS2 ele ganha
 * `TEXTURA_CHAO`: as texturas entram em uTexGrama/uTexAsfalto quando o estilo é ligado (ver WorldBuilder.definirEstilo).
 */
export function criarMaterialTerreno(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexPrincipal,
        fragmentShader: fragmentPrincipal,
        vertexColors: true,
        side: THREE.DoubleSide,
        uniforms: {
            ...u,
            uAlpha: { value: 1.0 },
            uTexGrama: { value: null as THREE.Texture | null },
            uTexAsfalto: { value: null as THREE.Texture | null },
            uTexTile: { value: new THREE.Vector4(TILE_CHAO.gramaFino, TILE_CHAO.gramaGrosso, TILE_CHAO.asfaltoFino, TILE_CHAO.asfaltoGrosso) },
            uTexOffG: { value: new THREE.Vector4() },
            uTexOffA: { value: new THREE.Vector4() },
            uContrasteGrama: { value: 1.0 },
            uCorDetalheGrama: { value: 1.0 },
            uTexSup: { value: null as THREE.Texture | null },     // R rocha, G neve, B areia, A terra (detalhe em tons de cinza)
            uTileSup: { value: new THREE.Vector2(TILE_CHAO.superficieFino, TILE_CHAO.superficieGrosso) },
            uOffSup: { value: new THREE.Vector4() },
            uContrasteSup: { value: 1.0 },
            uTexTerra: { value: null as THREE.Texture | null },   // foto terra.jpg COM a cor (terra de outono); só vale com uFotoTerra = 1
            uCorMediaTerra: { value: new THREE.Vector3(0.4, 0.3, 0.2) },
            uFotoTerra: { value: 0.0 },
            uInfluenciaTerra: { value: 0.15 },     // 0 = a foto original, 1 = cor do terreno (a foto só varia o claro e escuro)
            // beira da pista irregular (ver glslBordaPista); a foto é a das manchas da grama em camadas (Jogo liga os uniforms)
            uMeiaPista: { value: 4.0 },
            uBordaPista: { value: new THREE.Vector4(0, 0, 0, 0) },
            uTexTerraBorda: { value: null as THREE.Texture | null },
            uCorMediaTerraBorda: { value: new THREE.Vector3(0.4, 0.33, 0.24) },
            uFotoTerraBorda: { value: 0 },
            uCorAsfalto: { value: new THREE.Vector3(0.25, 0.25, 0.28) },
            uTexAsfaltoNeve: { value: null as THREE.Texture | null },   // public/texturas/asfalto_neve.jpg
            uFotoAsfaltoNeve: { value: 0 },
        },
    });
}

/**
 * Marcações da pista: mesmo shader do asfalto, mas puxadas na direção da câmera na profundidade (polygonOffset).
 * Só a folga geométrica não basta: com o plano próximo em 0,03 m e o distante em 1500 m, o buffer de profundidade perde
 * resolução com a distância (a ~100 m ele distingue só ~2 cm) e as linhas piscariam contra o asfalto.
 */
export function criarMaterialMarcacao(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexPrincipal,
        fragmentShader: fragmentPrincipal,
        vertexColors: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -4,
        uniforms: { ...u, uAlpha: { value: 1.0 } },
    });
}

/** Rastro: mesmo shader, blending alfa, uAlpha = 0.40, sem escrita de profundidade */
export function criarMaterialRastro(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexPrincipal,
        fragmentShader: fragmentPrincipal,
        vertexColors: true,
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
        uniforms: { ...u, uAlpha: { value: 0.40 } },
    });
}

/** Passe de profundidade: glPolygonOffset(2, 4) */
export function criarMaterialProfundidade(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexProfundidade,
        fragmentShader: fragmentProfundidade,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 4,
        colorWrite: false,
        uniforms: { uLightSpaceRel: u.uLightSpaceRel, uOrigemSombra: u.uOrigemSombra },
    });
}

/** profundidade dos cartões de árvore do estilo PS2 (ver vertexProfundidadeArvore): usa o mesmo atlas do quadro principal */
export function criarMaterialProfundidadeArvore(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexProfundidadeArvore,
        fragmentShader: fragmentProfundidadeArvore,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 4,
        colorWrite: false,
        uniforms: {
            uLightSpaceRel: u.uLightSpaceRel, uOrigemSombra: u.uOrigemSombra, uLightDir: u.uLightDir,
            uTexArvore: { value: null as THREE.Texture | null },
        },
    });
}

/** folhas com foto que o carro levanta no outono (estilo retro); as texturas entram quando as fotos carregam */
export function criarMaterialFolha(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexFolha,
        fragmentShader: fragmentFolha,
        side: THREE.DoubleSide,
        uniforms: {
            ...u,
            uTexFolha0: { value: null as THREE.Texture | null },
            uTexFolha1: { value: null as THREE.Texture | null },
            uTexFolha2: { value: null as THREE.Texture | null },
            uTexFolha3: { value: null as THREE.Texture | null },
            uMediaFolha0: { value: new THREE.Vector3(0.6, 0.35, 0.15) },
            uMediaFolha1: { value: new THREE.Vector3(0.6, 0.35, 0.15) },
            uMediaFolha2: { value: new THREE.Vector3(0.4, 0.55, 0.2) },
            uMediaFolha3: { value: new THREE.Vector3(0.4, 0.55, 0.2) },
            uCorFotoFolha: { value: 0.25 },
            uCorFotoGrama: { value: 0.2 },
            uTexGrama: { value: null as THREE.Texture | null },   // trocado pelo do terreno (ver Jogo)
            uContrasteGrama: { value: 1 },
            // trocados pelos objetos do material do terreno (a mesma foto de terra), ver Jogo
            uTexTerra: { value: null as THREE.Texture | null },
            uCorMediaTerra: { value: new THREE.Vector3(0.4, 0.3, 0.2) },
            uFotoTerra: { value: 0 },
            uInfluenciaTerra: { value: 0.15 },
        },
    });
}

export function criarMaterialParticula(u: UniformsCompartilhados): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: vertexParticula,
        fragmentShader: fragmentParticula,
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
        uniforms: u, // Partilha os mesmos uniforms de luz e ambiente
    });
}