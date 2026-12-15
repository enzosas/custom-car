// shaders.ts — port de shader/shader.vert + shader.frag (+ depth).
// Normal "flat" por derivadas de tela, Blinn-Phong, sombra PCF 3x3 e neblina.
// O original não faz correção de gama nem tone mapping: o ShaderMaterial também não faz (valores crus).
//
// PRECISÃO LONGE DA ORIGEM: float32 só tem ~7 dígitos. Com o carro a dezenas de quilômetros da origem, uma
// posição absoluta do mundo perde 0.03 ou mais de precisão, e o shader tira a normal "flat" das derivadas dessa
// posição: as faces passam a piscar. Por isso o shader principal trabalha RELATIVO À CÂMERA (vRel): a posição vem
// de modelViewMatrix (calculada em dupla precisão no JS) e fica sempre pequena. A sombra também é relativa
// (uLightSpaceCam e, no passe de profundidade, uLightSpaceRel + uOrigemSombra).
//
// Sombra:
//  - PCF bilinear sobre 3x3 texels (16 leituras, contra 25 do 5x5 original): bordas suaves, sem o aspecto de
//    "blocos" que o PCF com leituras 'nearest' tem quando o mapa é mais grosso;
//  - saída antecipada: 5 leituras de teste (centro + cantos da área do filtro). Se todas concordam (tudo iluminado
//    ou tudo em sombra) devolve direto; só os pixels na borda da sombra fazem o filtro completo;
//  - o fade acontece nas bordas da caixa da sombra (e não pela distância da câmera) e é calculado ANTES do laço:
//    pixels fora do alcance não leem a textura;
//  - a sombra só é calculada onde a superfície está voltada para a luz (diff > 0).

// Cor do horizonte na direção `d` (unitária, eixos do mundo): a cor da neblina/céu, mais clara em volta do sol.
// O domo do céu e a neblina do terreno usam a MESMA função, então o terreno distante some exatamente no céu.
const glslHorizonte = /* glsl */ `
uniform vec3 uFogColor;        // cor do céu no horizonte
uniform vec3 uSunDir;          // direção real do sol (pode estar abaixo do horizonte)
uniform vec3 uSunGlow;         // cor do brilho em volta do sol
uniform float uSunGlowAmt;     // intensidade desse brilho (0..1)
uniform float uFogNear;        // distância em que a neblina começa
uniform float uFogFar;         // distância em que ela cobre tudo
vec3 corHorizonte(vec3 d) {
    vec2 h = d.xz, s = uSunDir.xz;
    float lh = length(h), ls = length(s);
    float g = (lh > 1e-4 && ls > 1e-4) ? pow(max(dot(h / lh, s / ls), 0.0), 6.0) : 0.0;
    return uFogColor + uSunGlow * (g * uSunGlowAmt);
}
// Faróis do carro (estilo retro, ver Farois.ts): dois feixes com posição relativa à câmera (como vRel), em forma de
// leque: largo na horizontal, baixo na vertical, com o chão logo à frente do carro também iluminado. A intensidade já
// vem multiplicada pela escuridão e por aceso/apagado (0 = desligados: nada é calculado).
uniform vec3 uFarolPos[2];
uniform vec3 uFarolFrente;     // para onde os faróis apontam (já um pouco para baixo)
uniform vec3 uFarolDireita;
uniform vec4 uFarolParam;      // x intensidade, y alcance (m), z tan da meia abertura horizontal, w tan da vertical
uniform vec3 uFarolCor;
vec3 luzFarois(vec3 p, vec3 n, float semNormal) {
    if (uFarolParam.x <= 0.0) return vec3(0.0);
    vec3 F = uFarolFrente, Rr = uFarolDireita, U = cross(F, Rr);
    float s = 0.0;
    for (int i = 0; i < 2; ++i) {
        vec3 d = p - uFarolPos[i];
        float f = dot(d, F);
        if (f <= 0.05) continue;
        float h = dot(d, Rr) / f / uFarolParam.z;
        float v = dot(d, U) / f / uFarolParam.w;
        if (v < 0.0) v *= 0.35;                            // para baixo o feixe abre mais: ilumina o chão logo à frente
        float e = sqrt(h * h + v * v);
        float cone = (1.0 - smoothstep(0.25, 1.0, e)) * (0.7 + 0.3 * (1.0 - smoothstep(0.0, 0.45, e)));   // borda suave, centro mais forte
        float dist = length(d);
        float x = dist / uFarolParam.y;
        float queda = (1.0 - smoothstep(0.55, 1.0, x)) / (1.0 + 6.0 * x * x);
        float lamb = mix(0.25 + 0.75 * clamp(dot(n, -d / max(dist, 1e-3)), 0.0, 1.0), 0.6, semNormal);
        s += cone * queda * lamb;
    }
    return uFarolCor * (uFarolParam.x * 0.5 * s);
}
`;

// Leitura do mapa de sombras do jogo: usada pelo shader principal e pelos materiais do three do carro .glb (ver
// ligarSombraDoJogo em materialPrincipal.ts), para os dois receberem a mesma sombra.
export const glslSombra = /* glsl */ `
uniform sampler2D uShadowMap;
uniform vec2  uShadowTexel;
uniform float uShadowOn;

// 1.0 se o ponto (profundidade zRef) está atrás do que o mapa registrou em uv, senão 0.0
float emSombra(vec2 uv, float zRef) {
    return (zRef > texture2D(uShadowMap, uv).r) ? 1.0 : 0.0;
}

float calcularSombra(vec4 posLuz, vec3 normal, vec3 lDir) {
    vec3 proj = posLuz.xyz / posLuz.w;
    proj = proj * 0.5 + 0.5;

    // fade nas bordas da caixa (círculo inscrito: 0 no centro, 1 no meio de cada lado); fora dele não há sombra
    float dBorda = length(proj.xy - 0.5) * 2.0;
    float fadeBorda = clamp((0.95 - dBorda) / 0.25, 0.0, 1.0);
    if (fadeBorda <= 0.0 || proj.z > 1.0 || proj.z < 0.0) return 0.0;

    float bias = max(0.0025 * (1.0 - dot(normal, lDir)), 0.0006);

    float zRef = proj.z - bias;

    // saída antecipada: centro + 4 cantos da área do filtro (1.5 texel); se concordam, não precisa filtrar
    vec2 o = uShadowTexel * 1.5;
    float teste = emSombra(proj.xy, zRef)
                + emSombra(proj.xy + vec2(-o.x, -o.y), zRef)
                + emSombra(proj.xy + vec2( o.x, -o.y), zRef)
                + emSombra(proj.xy + vec2(-o.x,  o.y), zRef)
                + emSombra(proj.xy + vec2( o.x,  o.y), zRef);
    if (teste < 0.5) return 0.0;
    if (teste > 4.5) return fadeBorda;

    // PCF bilinear: caixa de 3x3 texels com bordas ponderadas pela parte fracionária (16 leituras)
    vec2 p = proj.xy / uShadowTexel - 0.5;
    vec2 base = floor(p);
    vec2 f = p - base;
    float soma = 0.0;
    for (int j = -1; j <= 2; ++j) {
        float wy = (j == -1) ? 1.0 - f.y : ((j == 2) ? f.y : 1.0);
        for (int i = -1; i <= 2; ++i) {
            float wx = (i == -1) ? 1.0 - f.x : ((i == 2) ? f.x : 1.0);
            vec2 uv = (base + vec2(float(i), float(j)) + 0.5) * uShadowTexel;
            float prof = texture2D(uShadowMap, uv).r;
            soma += wx * wy * ((zRef > prof) ? 1.0 : 0.0);
        }
    }

    return (soma / 9.0) * fadeBorda;
}
`;

// Beira da pista irregular (estilo retro): a borda do asfalto ondula com um ruído e, por fora dela, uma faixa de terra
// que se mistura com a grama. aBorda: na grama, quanto o vértice está fora do asfalto (m); no asfalto, a posição lateral
// com sinal (-meia largura .. +meia largura). Usado pelo terreno e pela grama em camadas (que some na faixa de terra).
export const glslBordaPista = /* glsl */ `
uniform float uMeiaPista;
uniform vec4  uBordaPista;         // x = recorte da borda (m), y = largura da faixa de terra (m), z = poeira no asfalto (m), w = 1 ligado
float hashBP(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
float ruidoBP(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hashBP(i), hashBP(i + vec2(1.0, 0.0)), f.x), mix(hashBP(i + vec2(0.0, 1.0)), hashBP(i + vec2(1.0, 1.0)), f.x), f.y);
}
// x = distância à borda IRREGULAR (m, > 0 fora do asfalto), y = quanto de terra (0..1, só fora), z = ruído fino (0..1).
// fator: 1 na grama, 0 na rocha, neve e areia. Ali não há terra: a borda continua irregular, mas só com o asfalto
// avançando em lascas sobre o chão (o asfalto não sabe a cor do chão em volta, então ele nunca recua)
vec3 bordaPista(float borda, float asfalto, vec2 mundo, float fator) {
    float de = asfalto > 0.5 ? -(uMeiaPista - abs(borda)) : borda;
    float nF = ruidoBP(mundo / 0.3), nM = ruidoBP(mundo / 1.5 + 13.0), nG = ruidoBP(mundo / 8.0 + 31.0);
    // a terra avança sobre o asfalto (+) ou recua (-), em lascas de ~30 cm e ondas de ~1,5 m; mais para dentro que para fora
    float desloc = uBordaPista.x * (0.6 * (nF - 0.5) + 1.2 * (nM - 0.5) + 0.2);
    float dd = de + mix(min(desloc - 0.35 * uBordaPista.x, 0.0), desloc, fator);
    float larg = max(uBordaPista.y * (1.0 + 0.9 * (nG - 0.5)), 0.05);
    float a0 = 1.0 - smoothstep(0.0, larg, dd);
    float terra = clamp(a0 * 1.6 + 0.6 * (nF - 0.5) + 0.5 * (nM - 0.5) - 0.3, 0.0, 1.0) * step(0.0, dd) * fator;
    return vec3(dd, terra, nF);
}
`;

export const vertexPrincipal = /* glsl */ `
varying vec3 vRel;                 // posição relativa à câmera, nos eixos do MUNDO (valores pequenos)
varying vec3 vColor;
varying vec4 vFragPosLightSpace;
#ifdef TEXTURA_CHAO
attribute float aAsfalto;          // 1 nos pedaços de asfalto, 0 no resto do terreno (ver Estrada.gerarMalhaTerrenoChunk)
varying float vAsfalto;
attribute float aBorda;            // distância à borda do asfalto (ver glslBordaPista)
varying float vBorda;
varying vec2 vMundoXZ;
attribute vec4 aSup;               // pesos [rocha, neve, areia, terra] do vértice (ver Terreno.preencherAtributosChunk)
varying vec4 vSup;
#endif
#ifdef PALETA_PS2
attribute vec3 colorPS2;           // a cor do vértice com a paleta do estilo PS2 (ver Paleta.ts)
#endif
uniform mat4 uLightSpaceCam;       // luz * translação(câmera - origem da sombra)
#ifdef AMASSADO
// amassados do carro vermelho, no espaço do próprio objeto (o chassi): mesma forma dos do .glb (ver glslAmassados)
uniform int uAmassN;
uniform vec4 uAmassPos[16];        // xyz centro, w profundidade
uniform vec4 uAmassDir[16];        // xyz direção para dentro, w raio
uniform float uAmassMax;
#endif

void main() {
    // modelViewMatrix já vem da CPU em dupla precisão (câmera e objeto subtraídos antes de virar float32)
    mat4 mv = modelViewMatrix;
#ifdef USE_INSTANCING
    mv = mv * instanceMatrix;
#endif
    vec3 pos = position;
#ifdef AMASSADO
    {
        vec3 desl = vec3(0.0);
        for (int i = 0; i < 16; ++i) {
            if (i >= uAmassN) break;
            vec2 p = position.xz - uAmassPos[i].xz;      // no plano do carro (o tronco é vertical)
            float r = length(p), R = uAmassDir[i].w;
            if (r >= R) continue;
            desl += uAmassDir[i].xyz * (uAmassPos[i].w * (0.5 + 0.5 * cos(3.14159265 * r / R)));
        }
        float L = length(desl);
        if (L > uAmassMax) desl *= uAmassMax / L;
        pos += desl;
    }
#endif
    vec4 mvPos = mv * vec4(pos, 1.0);

    // do espaço da vista de volta para os eixos do mundo, SEM somar a posição da câmera: R^T * v
    vRel = mvPos.xyz * mat3(viewMatrix);
#ifdef PALETA_PS2
    vColor = colorPS2;
#else
    vColor = color;
#endif
#ifdef TEXTURA_CHAO
    vAsfalto = aAsfalto;
    vSup = aSup;
    vBorda = aBorda;
    vMundoXZ = modelMatrix[3].xz + position.xz;
#endif
#ifdef USE_INSTANCING_COLOR
    vColor *= instanceColor;         // cor por instância (tufos de grama: a cor do terreno sob cada um)
#endif

    vFragPosLightSpace = uLightSpaceCam * vec4(vRel, 1.0);
    gl_Position = projectionMatrix * mvPos;
}
`;

// Manchas de terra no gramado (estilo retro): ruído de valor no mundo. O chão desenha a terra (vale com qualquer número de
// camadas de grama) e a grama em camadas usa a mesma conta para não crescer dentro delas.
export const glslFalhas = /* glsl */ `
uniform float uCorteFalhas;        // ruído acima disso = terra sem grama (> 1 = nenhuma mancha)
uniform float uTamFalhas;
uniform float uBordaFalhas;        // largura da borda das manchas (em unidades do ruído)
float hashFalha(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
float ruidoFalha(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hashFalha(i), b = hashFalha(i + vec2(1.0, 0.0)), c = hashFalha(i + vec2(0.0, 1.0)), d = hashFalha(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// valor do ruído das manchas num ponto do mundo (a borda recortada em pedaços de ~60 cm)
float ruidoManchas(vec2 mundo) {
    float nf = 0.65 * ruidoFalha(mundo / uTamFalhas) + 0.35 * ruidoFalha(mundo / uTamFalhas * 2.3 + 17.0);
    return nf + (ruidoFalha(mundo / 0.6 + 41.0) - 0.5) * uBordaFalhas * 0.8;
}
// quanto do chão é terra (0..1): no meio da mancha tudo, na borda em pontinhos que vão rareando
float terraManchas(vec2 mundo, float nf) {
    float cobre = smoothstep(uCorteFalhas - 0.6 * uBordaFalhas, uCorteFalhas + 0.2 * uBordaFalhas, nf);
    return step(ruidoFalha(mundo / 0.35 + 9.0), cobre);
}
`;

export const fragmentPrincipal = /* glsl */ `
${glslHorizonte}
varying vec3 vRel;
varying vec3 vColor;
varying vec4 vFragPosLightSpace;
uniform vec3  uLightDir;
uniform vec3  uLightColor;
uniform vec3  uAmbientColor;
uniform float uNeblina;
uniform float uAlpha;
uniform float uAmbient;
uniform float uDiffuse;
uniform float uSpecular;
uniform float uShininess;
#ifdef NUVEM
uniform float uBrilhoNuvens;
#endif

${glslSombra}

#ifdef TEXTURA_CHAO
// estilo PS2, só no terreno: textura de detalhe da grama e do asfalto, em duas escalas multiplicadas
varying float vAsfalto;
uniform sampler2D uTexGrama;
uniform sampler2D uTexAsfalto;
uniform vec4 uTexTile;             // tamanho de uma repetição: x,y = grama fino/grosso; z,w = asfalto fino/grosso
uniform vec4 uTexOffG;             // fract(posição da câmera / tile), calculado em dupla precisão no JS: xy = fino, zw = grosso
uniform vec4 uTexOffA;
uniform float uContrasteGrama;     // 0 = grama lisa, 1 = a textura inteira
uniform float uCorDetalheGrama;    // 0 = o detalhe só clareia e escurece, 1 = leva também a cor da foto (folhas secas laranja)
// pedra, neve, areia e terra de outono: um detalhe em tons de cinza por canal (R, G, B, A), em duas escalas; a COR vem do vértice
varying vec4 vSup;
uniform sampler2D uTexSup;
uniform vec2 uTileSup;             // tamanho de uma repetição: x = fino, y = grosso
uniform vec4 uOffSup;              // fract(posição da câmera / tile) em dupla precisão: xy = fino, zw = grosso
uniform float uContrasteSup;       // 0 = cor lisa, 1 = a textura inteira
// terra de outono com a FOTO original (terra.jpg): a cor da foto, e não só o claro e escuro por cima da cor do bioma
uniform sampler2D uTexTerra;
uniform vec3 uCorMediaTerra;       // cor média da foto
uniform float uFotoTerra;          // 1 = há foto (a terra de outono usa a foto), 0 = usa o detalhe do canal A de uTexSup
uniform float uInfluenciaTerra;    // 0 = a foto original, 1 = cor do bioma com a foto só variando o claro e escuro
// beira da pista: faixa de terra com a foto das manchas da grama (terra_grama.jpg)
varying float vBorda;
varying vec2 vMundoXZ;
uniform sampler2D uTexTerraBorda;
uniform vec3 uCorMediaTerraBorda;
uniform float uFotoTerraBorda;     // 1 = foto carregada
uniform vec3 uCorAsfalto;
// asfalto no bioma de neve: a foto asfalto_neve.jpg com a cor dela (neve suja sobre o asfalto)
uniform sampler2D uTexAsfaltoNeve;
uniform float uFotoAsfaltoNeve;    // 1 = foto carregada
${glslBordaPista}
${glslFalhas}
#endif


void main() {
    vec3 dX = dFdx(vRel);
    vec3 dY = dFdy(vRel);
    vec3 normal = normalize(cross(dX, dY));

    vec3 lDir = normalize(uLightDir);
    vec3 viewDir = normalize(-vRel);

    vec3 albedo = vColor;
#ifdef TEXTURA_CHAO
    // UV do mundo SEM somar a posição da câmera (float32 não aguenta): vRel é pequeno, e a parte grande entra pronta em uTexOff
    vec2 pTex = vRel.xz;
    vec3 detGrama = texture2D(uTexGrama, pTex / uTexTile.x + uTexOffG.xy).rgb * texture2D(uTexGrama, pTex / uTexTile.y + uTexOffG.zw).rgb * 4.0;
    float lumGrama = dot(detGrama, vec3(0.299, 0.587, 0.114));
    detGrama = mix(vec3(lumGrama), detGrama, uCorDetalheGrama);
    detGrama = mix(vec3(1.0), detGrama, uContrasteGrama);
    vec3 detAsfalto = texture2D(uTexAsfalto, pTex / uTexTile.z + uTexOffA.xy).rgb * texture2D(uTexAsfalto, pTex / uTexTile.w + uTexOffA.zw).rgb * 4.0;
    // onde há rocha, neve, areia ou terra de outono, o detalhe da grama dá lugar ao dessa superfície (o resto continua grama)
    vec4 wSup = clamp(vSup, 0.0, 1.0);
    float somaSup = wSup.x + wSup.y + wSup.z + wSup.w;
    wSup /= max(somaSup, 1.0);
    vec4 detSup = texture2D(uTexSup, pTex / uTileSup.x + uOffSup.xy) * texture2D(uTexSup, pTex / uTileSup.y + uOffSup.zw) * 4.0;
    detSup = mix(vec4(1.0), detSup, uContrasteSup);
    // com a foto de terra, a parte "terra de outono" (wSup.w) sai daqui e entra mais abaixo com a cor da própria foto
    float wDetTerra = wSup.w * (1.0 - uFotoTerra);
    vec3 detSolo = detGrama * (1.0 - (wSup.x + wSup.y + wSup.z + wSup.w)) + vec3(dot(vec4(wSup.xyz, wDetTerra), detSup));
    vec3 detalhe = mix(detSolo, detAsfalto, clamp(vAsfalto, 0.0, 1.0));
    // longe o detalhe some (a neblina cobre e o mipmap já o apagou): evita cintilação
    float semDetalhe = smoothstep(250.0, 900.0, length(vRel));
    detalhe = mix(detalhe, vec3(1.0), semDetalhe);
    albedo *= detalhe;
    // terra de outono pela foto: dois tamanhos da mesma foto (o grosso só quebra a repetição), COR da foto como base.
    // Influência 0 = foto original; 1 = a cor do bioma com a foto variando o claro e escuro (a foto dividida pela sua média).
    vec3 fotoTerra = texture2D(uTexTerra, pTex / uTileSup.x + uOffSup.xy).rgb;
    float lumMedia = max(dot(uCorMediaTerra, vec3(0.299, 0.587, 0.114)), 0.01);
    float grosso = dot(texture2D(uTexTerra, pTex / uTileSup.y + uOffSup.zw).rgb, vec3(0.299, 0.587, 0.114)) / lumMedia;
    fotoTerra *= mix(1.0, clamp(grosso, 0.5, 1.6), 0.45);
    fotoTerra = mix(fotoTerra, uCorMediaTerra, semDetalhe);
    fotoTerra *= mix(vec3(1.0), vColor / max(uCorMediaTerra, vec3(0.02)), uInfluenciaTerra);
    albedo += fotoTerra * (wSup.w * uFotoTerra * (1.0 - clamp(vAsfalto, 0.0, 1.0)));

    // asfalto na neve: a foto de asfalto com neve, com a cor dela (o asfalto leva os pesos de superfície do chão em volta)
    float wAsfNeve = uFotoAsfaltoNeve * smoothstep(0.15, 0.6, wSup.y);
    vec3 corAsfNeve = vec3(0.0);
    if (wAsfNeve > 0.0) {
        corAsfNeve = texture2D(uTexAsfaltoNeve, pTex / uTexTile.z + uTexOffA.xy).rgb;
        corAsfNeve *= mix(1.0, clamp(dot(texture2D(uTexAsfaltoNeve, pTex / uTexTile.w + uTexOffA.zw).rgb, vec3(0.333)) * 2.0, 0.6, 1.4), 0.4);
        if (vAsfalto > 0.5) albedo = mix(albedo, corAsfNeve, wAsfNeve);
    }

    // beira da pista irregular: a borda do asfalto ondula, e por fora uma faixa de terra que se mistura com a grama
    if (uBordaPista.w > 0.5 && vBorda < 30.0) {
        // um pouco de rocha, neve ou areia já basta para tirar a terra (na transição os pesos ficam pela metade)
        float fatorBP = 1.0 - smoothstep(0.0, 0.25, wSup.x + wSup.y + wSup.z);
        vec3 bp = bordaPista(vBorda, vAsfalto, vMundoXZ, fatorBP);
        vec3 terraB = uCorMediaTerraBorda;
        if (uFotoTerraBorda > 0.5) terraB = mix(texture2D(uTexTerraBorda, pTex / uTileSup.x + uOffSup.xy).rgb, uCorMediaTerraBorda, semDetalhe);
        if (bp.x < 0.0) {
            // parece asfalto (também onde a malha é grama mas a borda ondulou para fora); perto da beira, empoeirado
            vec3 asf = vAsfalto > 0.5 ? albedo : mix(uCorAsfalto * mix(detAsfalto, vec3(1.0), semDetalhe), corAsfNeve, wAsfNeve);
            float poeira = (1.0 - smoothstep(0.0, max(uBordaPista.z, 0.01), -bp.x)) * (0.45 + 0.55 * bp.z) * fatorBP;
            albedo = mix(asf, uCorMediaTerraBorda, 0.5 * poeira);
        } else {
            albedo = vAsfalto > 0.5 ? terraB : mix(albedo, terraB, bp.y);
        }
        albedo *= 1.0 - 0.2 * exp(-abs(bp.x) / 0.04);     // risco escuro na quebra do asfalto
    }

    // manchas de terra no gramado (a grama em camadas não cresce nelas); só onde o chão é grama
    float wGramaF = (1.0 - min(somaSup, 1.0)) * (1.0 - clamp(vAsfalto, 0.0, 1.0));
    if (uCorteFalhas < 1.5 && wGramaF > 0.01) {
        float nf = ruidoManchas(vMundoXZ);
        // perto, pontinhos na borda (como a grama rareando); longe, a mistura suave (os pontinhos cintilariam)
        float suave = smoothstep(uCorteFalhas - 0.6 * uBordaFalhas, uCorteFalhas + 0.2 * uBordaFalhas, nf);
        float terra = mix(terraManchas(vMundoXZ, nf), suave, smoothstep(40.0, 120.0, length(vRel))) * wGramaF;
        if (terra > 0.0) {
            vec3 corTerra = dot(vColor, vec3(0.299, 0.587, 0.114)) * vec3(1.05, 0.9, 0.72);
            if (uFotoTerraBorda > 0.5) {
                vec3 foto = texture2D(uTexTerraBorda, pTex / uTileSup.x + uOffSup.xy).rgb;
                float lumM = max(dot(uCorMediaTerraBorda, vec3(0.299, 0.587, 0.114)), 0.01);
                float grossoT = dot(texture2D(uTexTerraBorda, pTex / uTileSup.y + uOffSup.zw).rgb, vec3(0.299, 0.587, 0.114)) / lumM;
                foto *= mix(1.0, clamp(grossoT, 0.5, 1.6), 0.45);
                foto = mix(foto, uCorMediaTerraBorda, semDetalhe);
                corTerra = foto * mix(vec3(1.0), vColor / max(uCorMediaTerraBorda, vec3(0.02)), uInfluenciaTerra);
            }
            albedo = mix(albedo, corTerra, terra);
        }
    }
#endif

#ifdef NUVEM
    // nuvens low poly: vistas quase sempre de baixo, com a luz do terreno ficariam só com a ambiente (cinza escuro).
    // Luz "enrolada" (meio Lambert): o lado do sol fica claro, o oposto escurece pouco; sem brilho especular nem sombra.
    // A cor da luz (poente) e as intensidades (noite) continuam valendo.
    float envolta = dot(normal, lDir) * 0.5 + 0.5;
    vec3 luzNuvem = uAmbient * uAmbientColor + uDiffuse * uLightColor * (0.45 + 0.55 * envolta);
    vec3 result = albedo * luzNuvem * uBrilhoNuvens;
#else
    vec3 ambient = uAmbient * uAmbientColor * albedo;

    float diff = max(dot(normal, lDir), 0.0);
    vec3 diffuse = uDiffuse * diff * uLightColor * albedo;

    vec3 halfwayDir = normalize(lDir + viewDir);
    float spec = pow(max(dot(normal, halfwayDir), 0.0), max(uShininess, 1.0));
    vec3 specular = uSpecular * spec * uLightColor;

    float shadow = (uShadowOn > 0.5 && diff > 0.0) ? calcularSombra(vFragPosLightSpace, normal, lDir) : 0.0;
    shadow *= 0.60;

    vec3 result = ambient + (1.0 - shadow) * (diffuse + specular);
    result += albedo * luzFarois(vRel, normal, 0.0);
#endif

    float distCam = length(vRel);
    float fogFactor = clamp((distCam - uFogNear) / max(uFogFar - uFogNear, 1.0), 0.0, 1.0);

    result = mix(result, corHorizonte(vRel / max(distCam, 1e-4)), clamp(fogFactor * uNeblina, 0.0, 1.0));

    gl_FragColor = vec4(result, uAlpha);
}
`;

// Árvore do estilo PS2: um cartão com a textura de uma conífera (atlas de 4), alpha test, luz pintada na textura.
// FACE_CAMERA: o cartão gira em torno do eixo VERTICAL para ficar de frente para a câmera (sem FACE_CAMERA, são dois
// cartões fixos em X). A variante do atlas, o espelhamento e o brilho de cada árvore saem de um hash da posição da
// instância: nenhuma árvore precisa de cor própria, e a mesma árvore é igual em todos os LODs. A posição entra x10
// no hash (decímetros) para cada árvore manter a mesma variante de quando o mundo era em unidades de 0,1 m.
const glslHashArvore = /* glsl */ `
float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}
`;

// Regiões de bioma (estilo retro, ver Biomas.ts e Floresta.selecionar): o código da árvore vem no elemento [0].w da
// matriz da instância (0 numa matriz comum): 1 + variante do atlas + 4 × bioma. Com código, a variante é a que o bioma
// escolheu (pinheiro ou copa larga) e a copa larga recebe a tinta do bioma (o pinheiro não muda de cor). O elemento volta a 0 antes de a matriz ser usada.
const glslBiomaArvore = /* glsl */ `
uniform vec4 uTintaBioma[8];
uniform float uNeveCopaBioma[8];
float neveCopaPorBioma(float codigo) {
    if (codigo < 0.5) return 0.0;
    return uNeveCopaBioma[int(clamp(floor((codigo - 1.0) / 4.0), 0.0, 7.0))];
}
float variantePorBioma(float codigo, float h1) {
    return codigo > 0.5 ? mod(codigo - 1.0, 4.0) : floor(h1 * 4.0);
}
vec4 tintaPorBioma(float codigo, vec2 posArvore) {
    // só a árvore de copa larga (variante 3) muda de cor: pinheiro é sempre verde
    if (codigo < 0.5 || mod(codigo - 1.0, 4.0) < 2.5) return vec4(1.0, 1.0, 1.0, 0.0);
    vec4 t = uTintaBioma[int(clamp(floor((codigo - 1.0) / 4.0), 0.0, 7.0))];
    // variação por árvore: umas ainda meio verdes (menos tinta), outras mais amareladas (mais verde na cor da tinta)
    float verde = hash12(posArvore * 41.0 + 7.0), amarelo = hash12(posArvore * 53.0 + 19.0);
    t.rgb = mix(t.rgb, vec3(t.r * 0.95, t.g * 1.35 + 0.15, t.b * 0.8), amarelo * amarelo);
    t.a *= mix(0.4, 1.0, smoothstep(0.0, 0.6, verde));
    return t;
}
`;

export const vertexArvorePS2 = /* glsl */ `
varying vec2 vUv;
varying vec3 vRel;
varying vec3 vTom;
varying float vNeveCopa;
varying vec4 vTinta;
varying float vFrente;
${glslHashArvore}
${glslBiomaArvore}

void main() {
    mat4 inst = mat4(1.0);
#ifdef USE_INSTANCING
    inst = instanceMatrix;
#endif
    float codigoBioma = inst[0].w;
    inst[0].w = 0.0;
    float h1 = hash12(inst[3].xz * 10.0);
    float h2 = hash12(inst[3].zx * 10.0 + 17.0);
    float h3 = hash12(inst[3].xz * 17.0 + 3.0);
    float h4 = hash12(inst[3].zx * 23.0 + 11.0);

    vec4 mvPos;
#ifdef FACE_CAMERA
    vec3 o = (modelViewMatrix * inst * vec4(0.0, 0.0, 0.0, 1.0)).xyz;      // base da árvore, no espaço da vista
    // escala UNIFORME (a da altura): a largura e a altura da árvore sorteadas separadamente deformariam a imagem
    float sy = length(inst[1].xyz), sx = sy;
    vec3 upV = mat3(viewMatrix)[1];                                          // o "para cima" do mundo, no espaço da vista
    vec3 r = cross(o, upV);
    vec3 rightV = r / max(length(r), 1e-4);
    mvPos = vec4(o + rightV * (position.x * sx) + upV * (position.y * sy), 1.0);
#else
    // a matriz da instância tem escalas diferentes em X/Z e em Y: corrige a largura para ficar na proporção da altura
    float kx = length(inst[1].xyz) / max(length(inst[0].xyz), 1e-4);
    float kz = length(inst[1].xyz) / max(length(inst[2].xyz), 1e-4);
    mvPos = modelViewMatrix * inst * vec4(position.x * kx, position.y, position.z * kz, 1.0);
#endif
    // quanto o cartão está de frente para a câmera (1) ou de quina (0). Os cartões em cruz são os planos XY e ZY:
    // o normal é Z no primeiro (onde x != 0) e X no segundo
    vFrente = 1.0;
#ifndef FACE_CAMERA
    vec3 nLocal = abs(position.x) > abs(position.z) ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    vec3 nVista = normalize(mat3(modelViewMatrix * inst) * nLocal);
    vFrente = abs(dot(nVista, normalize(mvPos.xyz)));
#endif

    vRel = mvPos.xyz * mat3(viewMatrix);       // posição relativa à câmera nos eixos do mundo (neblina)
    float variante = variantePorBioma(codigoBioma, h1);
    float u = (h2 > 0.5) ? 1.0 - uv.x : uv.x;
    vUv = vec2((u + variante) * 0.25, uv.y);
    vTom = (0.86 + 0.28 * h3) * vec3(1.0 + 0.10 * (h4 - 0.5), 1.0, 1.0 - 0.14 * (h4 - 0.5));
    vTinta = tintaPorBioma(codigoBioma, inst[3].xz);
    vNeveCopa = neveCopaPorBioma(codigoBioma);
    gl_Position = projectionMatrix * mvPos;
}
`;

// Árvore HÍBRIDA do estilo retro (LOD 0). Três partes na mesma geometria (gerarArvoreHibrida):
//  - núcleo: os MESMOS dois cartões em cruz do LOD 1 (a foto inteira), sem o tronco da foto. Dá a silhueta e a
//    densidade exatas da foto, então a troca de LOD não muda o formato nem deixa a copa vazada;
//  - tufos ("leaf cards"): recortes da copa da própria foto em direções fixas, inclinados para fora como galhos, por
//    cima do núcleo. Dão o volume de perto e de cima e somem aos poucos antes da distância do LOD 1;
//  - tronco sólido, torto e irregular, com a cor do tronco da foto.
// O encaixe na foto sorteada usa o perfil medido no atlas (perfilAtlasArvores). Mesmo sorteio dos outros LODs.
export const vertexArvoreHibrida = /* glsl */ `
attribute vec4 aFolha;           // tufo: raio 0..1, ângulo, altura 0..1 na copa, tamanho
attribute vec3 aTipo;            // 0 tronco / 1 tufo / 2 núcleo, claridade, inclinação do tufo (rad)
uniform float uPerfilArvore[48]; // 4 árvores x (topo, início da copa, meia largura do tronco, centro do tronco, 8 larguras)
uniform vec3  uCorTronco[4];     // cor média do tronco de cada foto
uniform float uAlturaCartao;     // altura do cartão (unidades do modelo): a célula do atlas tem 1:2
uniform float uTamFolha;         // escala dos tufos
uniform vec3  uLightDir;
varying vec2 vUv;
varying vec3 vRel;
varying vec3 vTom;
varying float vNeveCopa;
varying vec4 vTinta;
varying float vFrente;
varying float vTipo;
varying float vCortaV;
varying float vAltTronco;
varying vec3 vCorTronco;
varying vec2 vCasca;
${glslHashArvore}
${glslBiomaArvore}

float larguraCopa(int o, float y) {          // meia largura da copa (fração da célula) na altura y (fração da célula)
    float vt = uPerfilArvore[o], vc = uPerfilArvore[o + 1];
    float f = clamp((y - vc) / max(vt - vc, 1e-3), 0.0, 1.0) * 8.0 - 0.5;
    int i0 = int(clamp(floor(f), 0.0, 7.0));
    int i1 = int(clamp(floor(f) + 1.0, 0.0, 7.0));
    return mix(uPerfilArvore[o + 4 + i0], uPerfilArvore[o + 4 + i1], clamp(f - floor(f), 0.0, 1.0));
}

void main() {
    mat4 inst = mat4(1.0);
#ifdef USE_INSTANCING
    inst = instanceMatrix;
#endif
    float codigoBioma = inst[0].w;
    inst[0].w = 0.0;
    float h1 = hash12(inst[3].xz * 10.0);
    float h2 = hash12(inst[3].zx * 10.0 + 17.0);
    float h3 = hash12(inst[3].xz * 17.0 + 3.0);
    float h4 = hash12(inst[3].zx * 23.0 + 11.0);
    float h5 = hash12(inst[3].xz * 31.0 + 5.0);
    float variante = variantePorBioma(codigoBioma, h1);
    int iv = int(variante);
    int o = iv * 12;
    float vt = uPerfilArvore[o], vc = uPerfilArvore[o + 1], tronco = uPerfilArvore[o + 2], centro = uPerfilArvore[o + 3];
    vCorTronco = uCorTronco[iv];
    vCortaV = vc + 0.01;
    vAltTronco = 0.0;
    vCasca = vec2(0.0);

    float H = uAlturaCartao, W = 0.5 * H;     // tamanho do cartão (célula 1:2)
    float sy = length(inst[1].xyz);           // escala uniforme, como os cartões de frente
    vec4 base = modelViewMatrix * inst * vec4(0.0, 0.0, 0.0, 1.0);
    mat3 vm = mat3(viewMatrix);
    vec3 L = normalize(uLightDir + 1e-5);
    vec4 mvPos;
    float claro = 1.0;
    vTom = (0.86 + 0.28 * h3) * vec3(1.0 + 0.10 * (h4 - 0.5), 1.0, 1.0 - 0.14 * (h4 - 0.5));
    vTinta = tintaPorBioma(codigoBioma, inst[3].xz);
    vNeveCopa = neveCopaPorBioma(codigoBioma);
    float espelho = (h2 > 0.5) ? -1.0 : 1.0;
    float giro = h4 * 6.2831853;
    vTipo = aTipo.x;

    if (aTipo.x > 1.5) {
        // núcleo: exatamente o cartão em cruz do LOD 1 (mesma matriz, mesmo recorte do atlas)
        float kx = length(inst[1].xyz) / max(length(inst[0].xyz), 1e-4);
        float kz = length(inst[1].xyz) / max(length(inst[2].xyz), 1e-4);
        vec3 pc = vec3(position.x * W * 0.5, position.y * H, position.z * W * 0.5);
        mvPos = modelViewMatrix * inst * vec4(pc.x * kx, pc.y, pc.z * kz, 1.0);
        vec3 nLocal = abs(position.x) > abs(position.z) ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
        vec3 nVista = normalize(mat3(modelViewMatrix * inst) * nLocal);
        vFrente = abs(dot(nVista, normalize(mvPos.xyz)));
        float u = (abs(position.x) > abs(position.z) ? position.x : position.z) * 0.5 + 0.5;
        u = (h2 > 0.5) ? 1.0 - u : u;
        vUv = vec2((u + variante) * 0.25, position.y);
    } else if (aTipo.x < 0.5) {
        // tronco e galhos grossos. Copa larga e baixa (árvore de folhas): o tronco afina pouco, para na bifurcação e
        // saem os galhos inclinados para dentro da copa. Copa alta e estreita (pinheiro): tronco que afina e sobe até
        // um terço da copa, sem galhos
        float pMax = 0.0;
        for (int i = 0; i < 8; ++i) pMax = max(pMax, uPerfilArvore[o + 4 + i]);
        float galhos = smoothstep(0.9, 1.4, (2.0 * pMax * W) / max((vt - vc) * H, 1e-3));
        float alt = mix(vc, vt, mix(0.3, 0.08, galhos)) * H;
        float afina = mix(0.3, 0.75, galhos);
        float r0 = tronco * W;
        float dirInc = h3 * 6.2831853;
        vec3 eixoInc = vec3(cos(dirInc), 0.0, sin(dirInc));
        vec3 eixoCurva = vec3(-sin(dirInc), 0.0, cos(dirInc));
        float incAmt = (0.25 + 0.75 * h5) * 0.05 * alt;
        float ang = atan(position.z, position.x);
        float iA = mod(floor(fract(ang / 6.2831853 + 1.0) * 5.0 + 0.5), 5.0);           // índice do lado (pentágono, sem costura)
        float y = position.y;
        // ângulo contínuo dentro da face (o último vértice da volta é 1, não 0: a casca não amassa na costura)
        float aCont = fract(ang / 6.2831853 + 1.0);
        if (aCont < aFolha.y / 6.2831853 - 0.5) aCont += 1.0;
        vec3 p;
        vec3 n;
        if (aFolha.x < 0.5) {
            float calombo = hash12(vec2(iA, floor(y * 7.0 + 0.5)) + h5 * 13.0);
            float pe = 1.0 + (0.35 + 0.4 * hash12(vec2(iA, 3.0) + h5 * 7.0)) * exp(-y * alt / (0.03 * H));   // raízes
            float raio = 0.9 * r0 * mix(1.0, afina, y) * (0.85 + 0.3 * calombo) * pe;
            vec3 eixo = eixoInc * incAmt * y * y + eixoCurva * sin(y * 5.0 + h5 * 6.2831853) * r0 * 0.6 * y;
            p = vec3(position.x * raio, y * alt, position.z * raio) + eixo;
            n = vec3(cos(aFolha.y), 0.0, sin(aFolha.y));        // normal da face (faces chapadas)
            vCasca = vec2(aCont, y * alt / max(r0 * 6.2831853, 1e-3));
            vUv.y = min(y * alt / H, vc * 0.92);
            vAltTronco = y;
        } else {
            // galho: sai do topo do tronco na direção sorteada, curvando para cima, até o meio do raio da copa
            vec3 topo = vec3(0.0, alt, 0.0) + eixoInc * incAmt + eixoCurva * sin(5.0 + h5 * 6.2831853) * r0 * 0.6;
            float dg = aFolha.z + giro;
            vec3 radial = vec3(cos(dg), 0.0, sin(dg));
            float incl = aFolha.w * (1.0 - 0.35 * y);                                   // curva para cima
            vec3 D = normalize(radial * sin(incl) + vec3(0.0, cos(incl), 0.0));
            float comp = galhos * 0.55 * larguraCopa(o, vc + 0.3 * (vt - vc)) * W / max(sin(aFolha.w), 0.3);
            vec3 centro3 = topo + (radial * sin(aFolha.w) * (y - 0.175 * y * y) + vec3(0.0, cos(aFolha.w), 0.0) * (y + 0.2 * y * y)) * comp;
            vec3 e1 = normalize(cross(D, vec3(0.0, 1.0, 0.0)) + 1e-5);
            vec3 e2 = cross(e1, D);
            float rb = r0 * afina * mix(0.75, 0.3, y) * (0.85 + 0.3 * hash12(vec2(iA, aFolha.x) + h5 * 5.0));
            p = centro3 + (e1 * position.x + e2 * position.z) * rb;
            n = normalize(e1 * cos(aFolha.y) + e2 * sin(aFolha.y));
            vCasca = vec2(aCont, (alt + y * comp) / max(r0 * 6.2831853, 1e-3));
            vUv.y = vc * 0.85;
            vAltTronco = 1.0;
        }
        // a casca vem do tronco da FOTO: a volta do tronco percorre a largura do tronco na foto (ida e volta)
        float volta = 1.0 - 2.0 * abs(2.0 * fract(vCasca.x) - 1.0);
        float uT = centro + 0.8 * tronco * volta;
        uT = (h2 > 0.5) ? 1.0 - uT : uT;
        vUv.x = (uT + variante) * 0.25;
        mvPos = vec4(base.xyz + vm * (p * sy), 1.0);
        // a foto já tem a luz dela: só um pouco mais claro do lado do sol e mais escuro do outro (média ~1)
        claro = 0.82 + 0.38 * max(dot(n, normalize(vec3(L.x, 0.0, L.z) + 1e-5)), 0.0) + 0.1 * max(n.y, 0.0);
        vFrente = 1.0;
    } else {
        float pMax = 0.0;
        for (int i = 0; i < 8; ++i) pMax = max(pMax, uPerfilArvore[o + 4 + i]);
        float y0 = mix(vc, vt, aFolha.z);
        float lw0 = larguraCopa(o, y0);
        float S = aFolha.w * uTamFolha * W * (0.15 * pMax + 0.7 * lw0);    // lado do tufo
        float pitch = aTipo.z;
        float meioV = 0.5 * S * cos(pitch);
        // perto do eixo a copa começa mais alto (embaixo do miolo fica o tronco, como na foto)
        float yMin = vc * H + meioV + (1.0 - aFolha.x) * 0.18 * (vt - vc) * H;
        float yc = clamp(y0 * H, yMin, max(vt * H - meioV, yMin));
        float lw = larguraCopa(o, yc / H) * W;
        float ang = aFolha.y + giro;
        vec3 radial = vec3(cos(ang), 0.0, sin(ang));
        vec3 tang = vec3(-radial.z, 0.0, radial.x);
        float desvio = (fract(aFolha.y * 4.236) - 0.5) * 1.2;
        vec3 T = normalize(tang * cos(desvio) + radial * sin(desvio));
        vec3 fora = normalize(cross(vec3(0.0, 1.0, 0.0), T));
        if (dot(fora, radial) < 0.0) fora = -fora;
        vec3 B = vec3(0.0, 1.0, 0.0) * cos(pitch) + fora * sin(pitch);
        // a ponta de fora do tufo fica no contorno da foto (um pouco para dentro: o núcleo já dá a borda)
        float meioH = 0.5 * S * max(abs(dot(T, radial)), sin(pitch) * abs(dot(fora, radial)));
        float rho = aFolha.x * max(0.95 * lw - meioH, 0.0);
        vec3 c = radial * rho + vec3(0.0, yc, 0.0);
        vec3 pLocal = c + (T * position.x + B * position.y) * S;
        mvPos = vec4(base.xyz + vm * (pLocal * sy), 1.0);
        vec3 N = normalize(cross(T, B));
        vFrente = abs(dot(vm * N, normalize(mvPos.xyz)));
        // claridade em torno de 1 (a foto já tem a luz): fora e em cima um pouco mais claros, o lado do sol também
        float sol = dot(radial, normalize(vec3(L.x, 0.0, L.z) + 1e-5)) * aFolha.x;
        claro = mix(0.8, 1.08, aTipo.y) + 0.08 * sol + 0.06 * abs(N.y) * max(L.y, 0.0);
        float k = floor(fract(aFolha.y * 7.31 + h1 * 3.7) * 4.0);
        float u = position.x + 0.5;
        if (fract(aFolha.y * 3.17) > 0.5) u = 1.0 - u;
        vUv = vec2((k + u) * 0.25, (variante + position.y + 0.5) * 0.25);
    }
    vTom *= claro;
    vRel = mvPos.xyz * mat3(viewMatrix);
    gl_Position = projectionMatrix * mvPos;
}
`;

export const fragmentArvorePS2 = /* glsl */ `
${glslHorizonte}
${glslHashArvore}
varying vec2 vUv;
varying vec3 vRel;
varying vec3 vTom;
varying float vNeveCopa;
varying vec4 vTinta;      // tinta da copa do bioma (rgb, quanto)
varying float vFrente;
#ifdef HIBRIDA
varying float vTipo;
varying float vCortaV;
varying float vAltTronco;
varying vec3 vCorTronco;
varying vec2 vCasca;
uniform sampler2D uTexFoto;       // atlas das fotos (núcleo em cruz)
uniform vec2  uTamFoto;
uniform float uDistLod1;          // m: distância da troca para os cartões (os tufos somem antes)
float ruidoCasca(vec2 p) {         // ruído de valor; x periódico em 10 colunas (volta inteira do tronco)
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash12(vec2(mod(i.x, 10.0), i.y)), b = hash12(vec2(mod(i.x + 1.0, 10.0), i.y));
    float c = hash12(vec2(mod(i.x, 10.0), i.y + 1.0)), d = hash12(vec2(mod(i.x + 1.0, 10.0), i.y + 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
#endif
uniform sampler2D uTexArvore;
uniform vec2  uTamAtlas;          // tamanho do atlas em pixels (muda quando as árvores vêm de PNG)
uniform vec3  uLightDir;
uniform vec3  uLightColor;
uniform vec3  uAmbientColor;
uniform float uNeblina;
uniform float uAmbient;
uniform float uDiffuse;

void main() {
#ifdef HIBRIDA
    bool tronco = vTipo < 0.5, nucleo = vTipo > 1.5;
    vec4 t = (nucleo || tronco) ? texture2D(uTexFoto, vUv) : texture2D(uTexArvore, vUv);
    if (nucleo && vUv.y < vCortaV) discard;                 // o tronco da foto: quem desenha é o tronco sólido
    if (!tronco && !nucleo) {
        // tufos somem aos poucos (pontilhado) no último terço antes da troca de LOD: lá fica só o núcleo = o LOD 1
        float some = smoothstep(0.65 * uDistLod1, 0.95 * uDistLod1, length(vRel));
        if (hash12(gl_FragCoord.xy * 1.37 + 0.5) < some) discard;
    }
    if (tronco) {
        // casca: os pixels do tronco da foto (onde a foto é transparente, a cor média dele), com sulcos e manchas
        // leves por cima para a repetição não aparecer
        vec2 q = vec2(vCasca.x * 10.0, vCasca.y * 2.0);
        float sulco = ruidoCasca(vec2(q.x, q.y * 0.25));
        float mancha = ruidoCasca(q * vec2(1.0, 2.0) + 7.0);
        vec3 foto = mix(vCorTronco, t.rgb, smoothstep(0.3, 0.8, t.a));
        float pe = mix(0.85, 1.0, smoothstep(0.0, 0.12, vAltTronco));
        t = vec4(foto * (0.85 + 0.75 * sulco * (0.55 + 0.45 * mancha)) * pe, 1.0);
    }
    vec2 tx = vUv * (nucleo ? uTamFoto : uTamAtlas);
#else
    vec4 t = texture2D(uTexArvore, vUv);
    vec2 tx = vUv * uTamAtlas;
#endif

    // alpha test; longe o mipmap dilui o alfa e a folhagem ralearia, então o limiar cai com o nível do mipmap
    vec2 dx = dFdx(tx), dy = dFdy(tx);
    float lod = max(0.0, 0.5 * log2(max(max(dot(dx, dx), dot(dy, dy)), 1e-6)));
#ifdef HIBRIDA
    if (!tronco && t.a < clamp((nucleo ? 0.5 : 0.4) - 0.06 * lod, 0.15, 0.5)) discard;
#else
    if (t.a < clamp(0.5 - 0.06 * lod, 0.18, 0.5)) discard;
#endif
    // cartão em cruz visto de quina: a textura vem do mipmap mais reduzido (a árvore vira uma média esverdeada) e o
    // cartão inteiro apareceria como um risco da altura dele. Some aos poucos; o outro cartão da cruz cobre a árvore
#ifdef HIBRIDA
    if (vFrente < (nucleo ? 0.12 + 0.18 * hash12(gl_FragCoord.xy) : 0.06 + 0.10 * hash12(gl_FragCoord.xy))) discard;   // de quina: os outros cobrem
#else
    if (vFrente < 0.12 + 0.18 * hash12(gl_FragCoord.xy)) discard;
#endif

    // a luz já está pintada; aqui só segue o dia e a noite. 0.67 = o valor com a luz padrão (cor fica como pintada)
    vec3 luz = (uAmbient * uAmbientColor + uDiffuse * 0.6 * max(uLightDir.y, 0.0) * uLightColor) / 0.67;
    // tinta do bioma na copa (o tronco fica como é): com quanto = 1 a copa vira o claro/escuro dela vezes a cor
    vec3 copa = t.rgb;
#ifdef HIBRIDA
    if (!tronco)
#endif
    {
        copa = mix(copa, dot(copa, vec3(0.30, 0.59, 0.11)) * vTinta.rgb, vTinta.a);
        // neve nas copas (bioma nevado): as partes claras da folhagem (as de cima, que a foto mostra iluminadas) embranquecem
        float lumCopa = dot(copa, vec3(0.30, 0.59, 0.11));
        copa = mix(copa, vec3(0.86, 0.89, 0.94) * (0.75 + 0.5 * lumCopa), vNeveCopa * smoothstep(0.04, 0.22, lumCopa));
    }
    vec3 cor = copa * vTom * (luz + luzFarois(vRel, vec3(0.0, 1.0, 0.0), 1.0));

    float distCam = length(vRel);
    float fogFactor = clamp((distCam - uFogNear) / max(uFogFar - uFogNear, 1.0), 0.0, 1.0);
    cor = mix(cor, corHorizonte(vRel / max(distCam, 1e-4)), clamp(fogFactor * uNeblina, 0.0, 1.0));
    gl_FragColor = vec4(cor, 1.0);
}
`;

// Moita do estilo retro: três cartões cruzados com a foto moita.png. A COR vem do terreno sob a moita (instanceColor,
// a mesma cor que o chão desenha ali) e a foto entra só como detalhe: dividida pela sua cor média, ela varia em torno
// de 1, então a moita fica no tom da grama. A luz é a do chão (mesma fórmula, normal para cima) e recebe a sombra do jogo.
export const vertexMoita = /* glsl */ `
varying vec2 vUv;
varying vec3 vRel;
varying vec3 vCorChao;
varying float vFrente;

void main() {
    mat4 inst = mat4(1.0);
#ifdef USE_INSTANCING
    inst = instanceMatrix;
#endif
    vec4 mvPos = modelViewMatrix * inst * vec4(position, 1.0);
    vRel = mvPos.xyz * mat3(viewMatrix);
    vUv = uv;
    vCorChao = vec3(0.3, 0.6, 0.25);
#ifdef USE_INSTANCING_COLOR
    vCorChao = instanceColor;
#endif
    // cartão de quina para a câmera: some aos poucos (os outros dois cartões cobrem a moita)
    vec3 nVista = normalize(mat3(modelViewMatrix * inst) * normal);
    vFrente = abs(dot(nVista, normalize(mvPos.xyz)));
    gl_Position = projectionMatrix * mvPos;
}
`;

export const fragmentMoita = /* glsl */ `
${glslHorizonte}
${glslHashArvore}
${glslSombra}
varying vec2 vUv;
varying vec3 vRel;
varying vec3 vCorChao;
varying float vFrente;
uniform sampler2D uTexMoita;
uniform vec2  uTamMoita;          // tamanho da foto em pixels (mipmap do alpha test)
uniform vec3  uCorMediaMoita;     // cor média da foto
uniform float uCorFotoMoita;      // 0 = só o claro e escuro da foto, 1 = também a cor dela
uniform float uBrilhoMoita;       // 1 = o mesmo tom do chão; menos = mais escura que a grama
uniform float uAlcanceMoita;      // m: até onde os cartões são desenhados; somem aos poucos no último quarto
uniform mat4  uLightSpaceCam;
uniform vec3  uLightDir;
uniform vec3  uLightColor;
uniform vec3  uAmbientColor;
uniform float uNeblina;
uniform float uAmbient;
uniform float uDiffuse;

void main() {
    vec4 t = texture2D(uTexMoita, vUv);
    vec2 tx = vUv * uTamMoita;
    vec2 dx = dFdx(tx), dy = dFdy(tx);
    float lod = max(0.0, 0.5 * log2(max(max(dot(dx, dx), dot(dy, dy)), 1e-6)));
    if (t.a < clamp(0.5 - 0.06 * lod, 0.18, 0.5)) discard;
    if (vFrente < 0.12 + 0.18 * hash12(gl_FragCoord.xy)) discard;
    // perto do fim do alcance o cartão se dissolve (pontilhado), em vez de aparecer de repente quando entra na seleção
    if (length(vRel) > uAlcanceMoita * (0.75 + 0.25 * hash12(gl_FragCoord.yx + 7.0))) discard;
    t.rgb /= max(t.a, 0.004);     // a textura vem pré-multiplicada pelo alfa (ver carregarTexturaMoita)

    // claro e escuro: a luminosidade da foto dividida pela média dela (varia em torno de 1)
    const vec3 LUM = vec3(0.299, 0.587, 0.114);
    float lumRel = clamp(dot(t.rgb, LUM) / max(dot(uCorMediaMoita, LUM), 0.02), 0.25, 1.9);
    // cor: o quanto cada canal da foto foge do tom médio dela, limitado (a foto tem muito pouco azul, e dividir por ele
    // deixaria os pontos claros ciano)
    vec3 tom = (t.rgb / max(uCorMediaMoita, vec3(0.02))) / lumRel;
    vec3 det = lumRel * mix(vec3(1.0), clamp(tom, vec3(0.6), vec3(1.5)), uCorFotoMoita);
    vec3 albedo = vCorChao * det * uBrilhoMoita;
    albedo *= mix(0.6, 1.0, smoothstep(0.0, 0.45, vUv.y));     // o pé da moita, à sombra das folhas, mais escuro

    vec3 lDir = normalize(uLightDir);
    vec3 cima = vec3(0.0, 1.0, 0.0);
    float diff = max(dot(cima, lDir), 0.0);
    float sombra = (uShadowOn > 0.5 && diff > 0.0) ? calcularSombra(uLightSpaceCam * vec4(vRel, 1.0), cima, lDir) * 0.60 : 0.0;
    vec3 cor = uAmbient * uAmbientColor * albedo + (1.0 - sombra) * uDiffuse * diff * uLightColor * albedo;
    cor += albedo * luzFarois(vRel, cima, 1.0);

    float distCam = length(vRel);
    float fogFactor = clamp((distCam - uFogNear) / max(uFogFar - uFogNear, 1.0), 0.0, 1.0);
    cor = mix(cor, corHorizonte(vRel / max(distCam, 1e-4)), clamp(fogFactor * uNeblina, 0.0, 1.0));
    gl_FragColor = vec4(cor, 1.0);
}
`;

// Grama em camadas (ver GramaCamadas.ts): o mesh do chunk de terreno desenhado várias vezes, uma instância por camada.
// A altura da camada vem da matriz da instância. Os fios são células de uEspessuraFio metros: cada uma sorteia a altura do
// seu fio, e a camada só aparece onde o fio chega até ela, cada vez mais fino. Base escura, ponta clara.
export const vertexGramaCamadas = /* glsl */ `
attribute vec3 colorPS2;
attribute float aAsfalto;
attribute float aBorda;
attribute vec4 aSup;
attribute vec4 aTri;         // centro do triângulo (no chunk) e raio: os três vértices decidem igual se a camada existe
varying float vBorda;
varying float vAsf;
varying float vFatorBP;
uniform float uAlturaCamadas;
uniform float uVentoCamadas;
uniform float uTempo;
uniform float uNumCamadas;
uniform float uCamadasLonge;
uniform float uDistanciaCheia;
uniform float uAlcanceCamadas;
varying vec3 vRel;
varying vec3 vCor;
varying float vBloqueio;     // asfalto, rocha, neve, areia ou terra: sem grama
varying float vCamada;       // 0 = chão, 1 = topo
varying vec2 vLocal;         // posição no chunk (pequena: o hash dos fios não perde precisão longe da origem)
varying vec2 vSemente;       // diferente em cada chunk
varying vec2 vMundo;         // posição no mundo (para as manchas de terra, que passam de um chunk para o outro)
varying float vOrdem;        // posição desta camada na ordem de desenho (longe só as primeiras aparecem)

// quantas camadas aparecem a esta distância: os fios encolhem na tela com 1/distância, então as camadas também
float camadasNaDistancia(float d) {
    return clamp(uNumCamadas * uDistanciaCheia / max(d, 1e-3), uCamadasLonge, uNumCamadas);
}

void main() {
    vOrdem = float(gl_InstanceID);
    // o ponto do triângulo mais perto da câmera: se nem ali esta camada aparece, o triângulo inteiro some aqui, antes de
    // virar pixels (antes cada camada cobria o chunk inteiro e só era descartada pixel a pixel)
    float dTri = max(0.0, length((modelViewMatrix * vec4(aTri.xyz, 1.0)).xyz) - aTri.w - uAlturaCamadas);
    if (dTri > uAlcanceCamadas || vOrdem >= camadasNaDistancia(dTri)) {
        gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
        return;
    }
    mat4 inst = mat4(1.0);
#ifdef USE_INSTANCING
    inst = instanceMatrix;
#endif
    vCamada = clamp(inst[3].y / max(uAlturaCamadas, 1e-4), 0.0, 1.0);
    vec3 p = position;
    // vento: as camadas de cima andam mais (a base fica presa no chão)
    float fase = uTempo * 1.6 + dot(position.xz, vec2(0.35, 0.21));
    vec2 vento = vec2(sin(fase), 0.6 * sin(fase * 0.7 + 1.3)) * (uVentoCamadas * vCamada * vCamada);
    p.xz += vento;
    vLocal = position.xz;
    vSemente = fract(modelMatrix[3].xz * 0.00731);
    vMundo = modelMatrix[3].xz + position.xz;
    vec4 mvPos = modelViewMatrix * inst * vec4(p, 1.0);
    vRel = mvPos.xyz * mat3(viewMatrix);
    vCor = colorPS2;
    vBloqueio = clamp(aAsfalto, 0.0, 1.0) + clamp(aSup.x + aSup.y + aSup.z + aSup.w, 0.0, 1.0);
    vBorda = aBorda;
    vAsf = aAsfalto;
    vFatorBP = 1.0 - smoothstep(0.0, 0.25, aSup.x + aSup.y + aSup.z);
    gl_Position = projectionMatrix * mvPos;
}
`;

export const fragmentGramaCamadas = /* glsl */ `
${glslHorizonte}
${glslHashArvore}
${glslSombra}
${glslBordaPista}
${glslFalhas}
varying float vBorda;
varying float vAsf;
varying float vFatorBP;
varying vec3 vRel;
varying vec3 vCor;
varying float vBloqueio;
varying float vCamada;
varying vec2 vLocal;
varying vec2 vSemente;
varying vec2 vMundo;
varying float vOrdem;
uniform float uNumCamadas;
uniform float uCamadasLonge;
uniform float uDistanciaCheia;
uniform sampler2D uTexMapaGrama;   // R = mata, G = longe da pista (toroidal, em volta da câmera)
uniform vec2  uOrigemMapa;
uniform float uTamMapa;
uniform float uAlturaMata;
uniform float uAlturaAparada;
uniform vec2  uCosEncosta;         // cos do ângulo onde a grama começa a encurtar e de onde fica curta
uniform float uAlturaEncosta;
uniform sampler2D uTexRastro;      // grama deitada pelo carro (toroidal, em volta do carro)
uniform vec2  uOrigemRastro;
uniform float uTamRastro;
uniform vec2  uCarroRel;
uniform float uRastroOn;
uniform sampler2D uTexGrama;       // a mesma textura de grama do chão (os mesmos uniforms do terreno)
uniform vec4  uTexTile;
uniform vec4  uTexOffG;
uniform float uContrasteGrama;
uniform float uCorDetalheGrama;
uniform float uEspessuraFio;
uniform float uDensidadeFios;
uniform float uAlcanceCamadas;
uniform float uBrilhoCamadas;
uniform mat4  uLightSpaceCam;
uniform vec3  uLightDir;
uniform vec3  uLightColor;
uniform vec3  uAmbientColor;
uniform float uNeblina;
uniform float uAmbient;
uniform float uDiffuse;

void main() {
    float dist = length(vRel);
    // a normal antes de qualquer discard (derivadas)
    vec3 normal = normalize(cross(dFdx(vRel), dFdy(vRel)));
    if (normal.y < 0.0) normal = -normal;

    // longe a grama abaixa até sumir no chão (os fios ficariam menores que um pixel e cintilariam)
    float alcance = 1.0 - smoothstep(uAlcanceCamadas * 0.55, uAlcanceCamadas, dist);
    if (vBloqueio > 0.35 || alcance <= 0.0) discard;
    // menos camadas longe: só as primeiras da ordem (espalhadas na altura); a passagem é pontilhada, sem degrau
    float nCam = clamp(uNumCamadas * uDistanciaCheia / max(dist, 1e-3), uCamadasLonge, uNumCamadas);
    if (vOrdem + hash12(gl_FragCoord.xy) >= nCam) discard;

    // manchas de terra (desenhadas no chão): a grama rareia e encurta perto da borda e some dentro delas
    float nf = ruidoManchas(vMundo);
    float falha = smoothstep(uCorteFalhas - uBordaFalhas, uCorteFalhas, nf);
    if (terraManchas(vMundo, nf) > 0.5) discard;

    // mapa em volta da câmera: mata (grama baixa e rala) e beira da pista (aparada)
    vec2 mapa = texture2D(uTexMapaGrama, uOrigemMapa + vRel.xz / uTamMapa).rg;
    float mata = mapa.r;
    // grama deitada onde o carro passou
    float deitada = 0.0;
    if (uRastroOn > 0.5 && all(lessThan(abs(vRel.xz - uCarroRel), vec2(uTamRastro * 0.5 - 1.0))))
        deitada = texture2D(uTexRastro, uOrigemRastro + vRel.xz / uTamRastro).r;

    vec2 q = vLocal / uEspessuraFio;
    vec2 celula = floor(q);
    vec2 f = fract(q) - 0.5;
    vec2 s = celula + vSemente * 1000.0;
    float h = hash12(s);                                            // altura deste fio (0..1)
    if (hash12(s + 31.7) > uDensidadeFios * mix(1.0, 0.6, mata)) h *= 0.25;   // fios curtos (mais dentro da mata)
    h *= 0.55 + 0.45 * hash12(floor(vLocal / 1.4) + vSemente * 977.0);  // touceiras: regiões de 1,4 m mais altas ou mais baixas
    h *= mix(1.0, uAlturaMata, mata);                               // dentro da mata: grama baixa
    h *= mix(uAlturaAparada, 1.0, mapa.g);                          // beira da pista: aparada
    h *= mix(uAlturaEncosta, 1.0, smoothstep(uCosEncosta.y, uCosEncosta.x, normal.y));   // encosta íngreme: curta
    h *= 1.0 - 0.5 * falha;
    if (hash12(s + 53.1) < falha) h = 0.0;
    // beira da pista: sem grama onde a borda irregular cobre de asfalto, e rareando na faixa de terra
    if (uBordaPista.w > 0.5 && vBorda < 30.0) {
        vec3 bp = bordaPista(vBorda, vAsf, vMundo, vFatorBP);
        if (bp.x < 0.0) h = 0.0;
        h *= 1.0 - 0.6 * bp.y;
        if (hash12(s + 71.3) < bp.y) h = 0.0;
    }
    h *= 1.0 - 0.85 * deitada;
    h *= alcance;

    if (vCamada > h) discard;
    // o fio afina para cima; o centro da célula também varia, para não ficar uma grade
    vec2 centro = vec2(hash12(s + 5.1), hash12(s + 9.3)) - 0.5;
    float raio = 0.5 * (1.0 - vCamada / max(h, 1e-3)) + 0.08;
    if (length(f - centro * 0.4) > raio) discard;

    // base à sombra das folhas, ponta ao sol; conforme a grama abaixa com a distância, volta à cor do chão (sem divisa)
    // cada fio pega a cor da textura de grama do chão no pé dele (a mesma conta do terreno), então segue as manchas
    vec2 pe = vRel.xz - (f - centro * 0.4) * uEspessuraFio;
    vec3 detGrama = texture2D(uTexGrama, pe / uTexTile.x + uTexOffG.xy).rgb * texture2D(uTexGrama, pe / uTexTile.y + uTexOffG.zw).rgb * 4.0;
    detGrama = mix(vec3(dot(detGrama, vec3(0.299, 0.587, 0.114))), detGrama, uCorDetalheGrama);
    detGrama = mix(vec3(1.0), detGrama, uContrasteGrama);
    vec3 albedo = vCor * detGrama * mix(1.0, mix(0.5, 1.1, vCamada), alcance) * uBrilhoCamadas;
    albedo *= 1.0 + 0.3 * deitada;                                  // deitada mostra o lado claro das folhas

    vec3 lDir = normalize(uLightDir);
    float diff = max(dot(normal, lDir), 0.0);
    float sombra = (uShadowOn > 0.5 && diff > 0.0) ? calcularSombra(uLightSpaceCam * vec4(vRel, 1.0), normal, lDir) * 0.60 : 0.0;
    vec3 cor = uAmbient * uAmbientColor * albedo + (1.0 - sombra) * uDiffuse * diff * uLightColor * albedo;
    cor += albedo * luzFarois(vRel, normal, 0.5);

    float fogFactor = clamp((dist - uFogNear) / max(uFogFar - uFogNear, 1.0), 0.0, 1.0);
    cor = mix(cor, corHorizonte(vRel / max(dist, 1e-4)), clamp(fogFactor * uNeblina, 0.0, 1.0));
    gl_FragColor = vec4(cor, 1.0);
}
`;

export const vertexProfundidade = /* glsl */ `
uniform mat4 uLightSpaceRel;      // luz * vista, relativa à origem da sombra
uniform vec3 uOrigemSombra;       // origem (já em float32) em torno da qual o mapa é desenhado

void main() {
    // subtrai a origem da TRANSLAÇÃO do modelo antes de multiplicar pelo vértice: a diferença de dois números
    // grandes e já em float32 é exata, e o resultado fica pequeno
    mat4 model = modelMatrix;
    model[3].xyz -= uOrigemSombra;
#ifdef USE_INSTANCING
    model = model * instanceMatrix;
#endif
    gl_Position = uLightSpaceRel * model * vec4(position, 1.0);
}
`;

export const fragmentProfundidade = /* glsl */ `
void main() { gl_FragColor = vec4(1.0); }
`;

// Sombra das árvores do estilo PS2. O cartão que cai no mapa de sombras NÃO acompanha a câmera: ele fica de frente
// para o sol (eixo vertical, perpendicular à direção horizontal da luz), então a sombra no chão tem sempre o mesmo
// formato, não pisca ao girar a câmera e nunca vira uma linha fina. O mesmo hash da posição escolhe a mesma variante
// do atlas que o quadro principal desenha, e o alpha test recorta o contorno da copa.
// A largura vem de position.x + position.z: o cartão em X usa x, o segundo cartão da cruz (LOD 0) usa z.
export const vertexProfundidadeArvore = /* glsl */ `
uniform mat4 uLightSpaceRel;
uniform vec3 uOrigemSombra;
uniform vec3 uLightDir;
varying vec2 vUv;
${glslHashArvore}
${glslBiomaArvore}

void main() {
    mat4 model = modelMatrix;
    model[3].xyz -= uOrigemSombra;
    mat4 inst = mat4(1.0);
#ifdef USE_INSTANCING
    inst = instanceMatrix;
#endif
    float codigoBioma = inst[0].w;
    inst[0].w = 0.0;
    float h1 = hash12(inst[3].xz * 10.0);
    float h2 = hash12(inst[3].zx * 10.0 + 17.0);
    vec3 o = (model * inst * vec4(0.0, 0.0, 0.0, 1.0)).xyz;      // base da árvore, relativa à origem da sombra
    float sy = length(inst[1].xyz), sx = sy;                     // escala uniforme, como no quadro principal
    vec3 d = vec3(uLightDir.x, 0.0, uLightDir.z);
    vec3 r = (length(d) > 1e-3) ? normalize(vec3(d.z, 0.0, -d.x)) : vec3(1.0, 0.0, 0.0);
    float largura = position.x + position.z;
    vec3 p = o + r * (largura * sx) + vec3(0.0, position.y * sy, 0.0);
    float variante = variantePorBioma(codigoBioma, h1);
    float u = (h2 > 0.5) ? 1.0 - uv.x : uv.x;
    vUv = vec2((u + variante) * 0.25, uv.y);
    gl_Position = uLightSpaceRel * vec4(p, 1.0);
}
`;

export const fragmentProfundidadeArvore = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uTexArvore;
void main() {
    if (texture2D(uTexArvore, vUv).a < 0.5) discard;
    gl_FragColor = vec4(1.0);
}
`;

// Partículas agora recebem a posição no mundo para o cálculo da neblina
export const vertexParticula = /* glsl */ `
attribute vec4 aCor;
varying vec4 vCor;
varying vec3 vFragPos;

void main() {
    vCor = aCor;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vFragPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const fragmentParticula = /* glsl */ `
${glslHorizonte}
varying vec4 vCor;
varying vec3 vFragPos;

uniform vec3 uLightColor;
uniform vec3 uAmbientColor;
uniform float uAmbient;
uniform float uDiffuse;
uniform float uNeblina;

void main() {
    // Calculamos a luz ambiente (céu) + difusa (sol) para colorir a partícula
    vec3 iluminacao = (uAmbient * uAmbientColor) + (uDiffuse * uLightColor * 0.8);
    vec3 result = vCor.rgb * iluminacao;

    // Aplicamos a mesma neblina (fog) usada no terreno
    float distCam = length(cameraPosition - vFragPos);
    float fogFactor = clamp((distCam - uFogNear) / max(uFogFar - uFogNear, 1.0), 0.0, 1.0);
    result = mix(result, corHorizonte(normalize(vFragPos - cameraPosition)), clamp(fogFactor * uNeblina, 0.0, 1.0));

    gl_FragColor = vec4(result, vCor.a);
}
`;

// Folhas com foto (estilo retro) que o carro levanta no outono: quadrados com uma das fotos de folha (fundo
// transparente, cor pré-multiplicada pelo alfa). A cor vem do chão: um ponto sorteado da foto de terra do terreno
// (a mesma que aparece no outono), com o claro e escuro da foto da folha por cima.
export const vertexFolha = /* glsl */ `
attribute vec4 aCor;
attribute vec4 aFolha;
varying vec4 vCor;
varying vec4 vFolha;
varying vec3 vFragPos;

void main() {
    vCor = aCor;
    vFolha = aFolha;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vFragPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export const fragmentFolha = /* glsl */ `
${glslHorizonte}
${glslHashArvore}
varying vec4 vCor;
varying vec4 vFolha;
varying vec3 vFragPos;
uniform sampler2D uTexFolha0;     // 0 e 1: folhas do outono; 2 e 3: tufos de grama
uniform sampler2D uTexFolha1;
uniform sampler2D uTexFolha2;
uniform sampler2D uTexFolha3;
uniform vec3 uMediaFolha0;
uniform vec3 uMediaFolha1;
uniform vec3 uMediaFolha2;
uniform vec3 uMediaFolha3;
uniform float uCorFotoFolha;     // 0 = cor do chão, 1 = cor da foto da folha
uniform float uCorFotoGrama;     // o mesmo para os tufos de grama
uniform sampler2D uTexGrama;     // textura de grama do chão (a cor dos tufos sai dela, como no terreno)
uniform float uContrasteGrama;
uniform sampler2D uTexTerra;
uniform vec3 uCorMediaTerra;
uniform float uFotoTerra;
uniform float uInfluenciaTerra;
uniform vec3 uLightColor;
uniform vec3 uAmbientColor;
uniform float uAmbient;
uniform float uDiffuse;
uniform float uNeblina;

void main() {
    float vi = vFolha.z;
    bool grama = vi > 1.5;
    vec4 t; vec3 media;
    if (vi < 0.5) { t = texture2D(uTexFolha0, vFolha.xy); media = uMediaFolha0; }
    else if (vi < 1.5) { t = texture2D(uTexFolha1, vFolha.xy); media = uMediaFolha1; }
    else if (vi < 2.5) { t = texture2D(uTexFolha2, vFolha.xy); media = uMediaFolha2; }
    else { t = texture2D(uTexFolha3, vFolha.xy); media = uMediaFolha3; }
    if (t.a < 0.5) discard;
    if (hash12(gl_FragCoord.xy) > vCor.a) discard;          // some aos poucos no fim da vida (pontilhado)
    t.rgb /= max(t.a, 0.004);
    float det = clamp(dot(t.rgb, vec3(0.299, 0.587, 0.114)) / max(dot(media, vec3(0.299, 0.587, 0.114)), 0.02), 0.35, 1.7);

    // cor do chão: um pedaço da foto de terra (média de uns 8x8 pixels), tingido pela cor do bioma como no terreno
    vec3 chao = vCor.rgb;
    if (grama) {
        // grama: a cor do bioma com a textura de grama do chão num ponto sorteado (média de uns 4x4 pixels)
        vec2 uvG = vec2(fract(vFolha.w * 5.37), fract(vFolha.w * 11.3 + 0.61));
        chao = vCor.rgb * mix(vec3(1.0), textureLod(uTexGrama, uvG, 2.0).rgb * 2.0, uContrasteGrama);
    } else if (uFotoTerra > 0.5) {
        vec2 uvT = vec2(fract(vFolha.w * 7.13), fract(vFolha.w * 13.71 + 0.37));
        vec3 f = textureLod(uTexTerra, uvT, 3.0).rgb;
        chao = f * mix(vec3(1.0), vCor.rgb / max(uCorMediaTerra, vec3(0.02)), uInfluenciaTerra);
    }
    vec3 albedo = mix(chao * det, t.rgb, grama ? uCorFotoGrama : uCorFotoFolha);

    vec3 result = albedo * (uAmbient * uAmbientColor + uDiffuse * uLightColor * 0.8);
    float distCam = length(cameraPosition - vFragPos);
    float fogFactor = clamp((distCam - uFogNear) / max(uFogFar - uFogNear, 1.0), 0.0, 1.0);
    result = mix(result, corHorizonte(normalize(vFragPos - cameraPosition)), clamp(fogFactor * uNeblina, 0.0, 1.0));
    gl_FragColor = vec4(result, 1.0);
}
`;

// Céu: esfera unitária em volta da câmera, empurrada para a profundidade máxima (gl_Position.xyww)
export const vertexCeu = /* glsl */ `
varying vec3 vDir;
void main() {
    vDir = position;
    vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
    gl_Position = p.xyww;
}
`;

export const fragmentCeu = /* glsl */ `
${glslHorizonte}
varying vec3 vDir;
uniform vec3 uZenith;
uniform vec3 uSunColor;
uniform float uSunSize;      // raio angular do disco (radianos)
uniform float uSunBright;    // intensidade do halo
uniform float uNight;        // 0 dia .. 1 noite (estrelas)
#ifdef NUVENS_PS2
// camada de nuvens do estilo PS2: um plano infinito acima da câmera, lido pixel a pixel (nenhum objeto nasce ou some)
uniform sampler2D uTexNuvensCeu;
uniform vec4  uNuvOff;       // fract(posição / tile) calculado no JS: xy = escala grande, zw = fina
uniform vec2  uNuvTile;      // tamanho de uma repetição da textura: grande, fina
uniform float uNuvH;         // altura do plano acima da câmera
uniform float uNuvCobertura; // 0 = limpo .. 1 = encoberto
uniform float uNuvOn;        // 0 = camada desligada
uniform float uNuvNoite;     // 0 dia .. 1 noite (escurece as nuvens)
#endif

float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
}

void main() {
    vec3 d = normalize(vDir);
    vec3 col = mix(corHorizonte(d), uZenith, pow(smoothstep(0.0, 0.75, d.y), 0.85));

    // estrelas: pontos quadrados (combinam com o estilo low poly), só acima do horizonte
    if (uNight > 0.01 && d.y > 0.0) {
        vec3 cel = floor(d * 240.0);
        float h = hash13(cel);
        float brilho = step(0.9970, h) * (0.5 + 0.5 * hash13(cel + 7.0));
        col += vec3(brilho) * uNight * smoothstep(0.02, 0.22, d.y);
    }

    // sol: disco, halo e brilho; some abaixo do horizonte
    vec3 sd = normalize(uSunDir);
    float c = dot(d, sd);
    float ang = acos(clamp(c, -1.0, 1.0));
    float vis = smoothstep(-0.04, 0.03, d.y);
    float halo = pow(max(c, 0.0), 48.0) * 0.55 + pow(max(c, 0.0), 6.0) * 0.18;
    col += uSunColor * (halo * uSunBright * vis);
    float disco = 1.0 - smoothstep(uSunSize * 0.9, uSunSize, ang);
    col = mix(col, uSunColor * 1.25, disco * vis);

#ifdef NUVENS_PS2
    // nuvens: onde o raio deste pixel cruza o plano. Perto do horizonte o ponto vai longe e as nuvens ficam pequenas e
    // achatadas (perspectiva), até sumirem na bruma: o horizonte também tem nuvens, e elas nunca "aparecem do nada"
    if (uNuvOn > 0.5 && d.y > 0.004) {
        vec2 rel = d.xz * (uNuvH / d.y);
        vec2 uvA = rel / uNuvTile.x + uNuvOff.xy;
        vec2 uvB = rel / uNuvTile.y + uNuvOff.zw;
        float nA = texture2D(uTexNuvensCeu, uvA).r;
        float nB = texture2D(uTexNuvensCeu, uvB).g;
        float n = 0.5 + (nA * 0.62 + nB * 0.38 - 0.5) * 1.3;
        float limiar = 0.5 - (uNuvCobertura - 0.5) * 0.6;
        float dens = smoothstep(limiar, limiar + 0.13, n);

        // luz: o lado da nuvem virado para o sol (onde há menos nuvem na direção do sol) é mais claro; o miolo denso, mais escuro
        vec2 paraSol = normalize(uSunDir).xz;
        float nSol = texture2D(uTexNuvensCeu, uvA + paraSol * 0.045).r;
        float luz = clamp(0.58 + 3.2 * (nA - nSol), 0.0, 1.0);
        luz *= 1.0 - 0.38 * smoothstep(limiar + 0.02, limiar + 0.34, n);
        vec3 tomSol = uSunColor / max(max(uSunColor.r, uSunColor.g), max(uSunColor.b, 0.001));
        vec3 claro = mix(vec3(1.0), tomSol, 0.6);                          // o poente tinge a nuvem
        vec3 ceuMedio = mix(corHorizonte(d), uZenith, 0.5);
        vec3 nuv = mix(ceuMedio * 0.72, claro, luz) * mix(1.0, 0.08, uNuvNoite);

        nuv = mix(nuv, corHorizonte(d), smoothstep(0.28, 0.02, d.y) * 0.9);   // bruma: as nuvens longe tomam a cor do horizonte
        col = mix(col, nuv, dens * smoothstep(0.004, 0.05, d.y) * 0.96);
    }
#endif

    gl_FragColor = vec4(col, 1.0);
}
`;