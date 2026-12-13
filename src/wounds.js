// Bullet wounds, bruising, blood soak and blood runs drawn in a character's shaders, anchored in
// bind space so they follow the skin/cloth through any animation or ragdoll pose.
import * as THREE from 'three';

export const MAXW = 20;

export function makeWoundUniforms(noiseTex, uTime) {
  const v4 = () => Array.from({ length: MAXW }, () => new THREE.Vector4());
  return {
    uWoundPos: { value: v4() }, // xyz bind position (m), w = part id + radius (m)
    uWoundDir: { value: v4() }, // xyz drip direction in bind space, w = birth time
    uWoundCount: { value: 0 },
    uTime,
    uNoise: { value: noiseTex },
  };
}

/**
 * Patch a MeshStandard/Physical shader. Options:
 *  cloth: fabric (soaks) instead of skin (bruises, glossy runs)
 *  pars / pre: extra GLSL declarations and base-colour code that runs before the wounds
 *  normal: extra GLSL run after the normal is computed (`normal` is in scope)
 */
export function patchWounds(sh, uniforms, { cloth = false, pars = '', pre = '', normal = '' } = {}) {
  Object.assign(sh.uniforms, uniforms);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nattribute float aPart;\nvarying vec3 vBindPos;\nvarying vec3 vBindNrm;\nvarying float vPart;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBindPos = position;\nvBindNrm = normal;\nvPart = aPart;');
  sh.fragmentShader = sh.fragmentShader
    .replace(
      '#include <common>',
      /* glsl */ `#include <common>
      #define MAXW ${MAXW}
      uniform vec4 uWoundPos[MAXW];
      uniform vec4 uWoundDir[MAXW];
      uniform int uWoundCount;
      uniform float uTime;
      uniform sampler2D uNoise;
      varying vec3 vBindPos;
      varying vec3 vBindNrm;
      varying float vPart;
      float gBlood; float gHole; float gFlesh; float gBruise; float gDryW;
      float gWH; float gFray; float gTide; float gAbr; float gWetW; float gCore;
      // relief of the wound (height in units of 'scale' metres) from screen-space derivatives
      vec3 woundBump(vec3 nrm, vec3 viewPos, float hgt, float scale) {
        vec3 dpdx = dFdx(viewPos), dpdy = dFdy(viewPos);
        float dhx = dFdx(hgt), dhy = dFdy(hgt);
        vec3 r1 = cross(dpdy, nrm), r2 = cross(nrm, dpdx);
        float det = dot(dpdx, r1);
        vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
        return normalize(abs(det) * nrm - scale * grad);
      }
      ${pars}`
    )
    .replace(
      '#include <map_fragment>',
      /* glsl */ `#include <map_fragment>
      ${pre}
      gBlood = 0.0; gHole = 0.0; gFlesh = 0.0; gBruise = 0.0; gDryW = 0.0; gCore = 0.0; gWH = 0.0; gFray = 0.0; gTide = 0.0; gAbr = 0.0; gWetW = 0.0;
      if (uWoundCount > 0) {
        vec3 bp = vBindPos * 100.0; // centimetres
        float n1 = texture2D(uNoise, bp.xy * 0.021 + bp.z * 0.013).r;
        float n2 = texture2D(uNoise, bp.zy * 0.027 + bp.x * 0.011).g;
        float nz = clamp((n1 + n2) * 0.5, 0.0, 1.0);
        float nf = texture2D(uNoise, bp.xz * 0.17 + bp.y * 0.13).b;
        vec3 wbn = normalize(vBindNrm);
        // fine detail projected on the plane the surface faces most (no stretching)
        vec3 an = abs(wbn);
        vec2 puv = an.x > an.y && an.x > an.z ? bp.yz : (an.y > an.z ? bp.xz : bp.xy);
        float fl = texture2D(uNoise, puv * 0.9 + 0.13).g;
        float nh = texture2D(uNoise, puv * 1.3 + 0.61).r; // fine grain: tissue lumps, fibres
        float bloodTop = 0.0;
        for (int i = 0; i < MAXW; i++) {
          if (i >= uWoundCount) break;
          vec4 wp = uWoundPos[i];
          vec4 wd = uWoundDir[i];
          float wpart = floor(wp.w + 0.001);
          // a wound on one limb must not bleed through onto the limb next to it in the bind pose
          if (wpart > 0.5 && vPart > 0.5 && abs(wpart - vPart) > 0.5) continue;
          float r = fract(wp.w) * 100.0;
          vec3 d = bp - wp.xyz * 100.0;
          // the hit is found on the body itself; cloth floats a little above it, so measure across
          // the surface rather than straight through the gap
          float dn = dot(d, wbn);
          if (abs(dn) < WOUND_LIFT) d -= wbn * dn * 0.88;
          float dist = length(d);
          if (dist > r * 55.0) continue;
          float age = max(0.0, uTime - wd.w);
          float grow = 1.0 - exp(-age * 0.3);
          float pop = smoothstep(0.0, 0.08, age);
          float fi = float(i);
          // exit wounds (big radius) are torn open; entries are small punched holes
          float isExit = smoothstep(1.4, 1.8, r);
          // angle around the wound in a frame on the surface: ragged, star-shaped edges
          vec3 tx = normalize(cross(wbn, abs(wbn.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
          vec3 ty = cross(wbn, tx);
          float ang = atan(dot(d, ty), dot(d, tx));
          vec2 ac = vec2(cos(ang), sin(ang));
          float rag = texture2D(uNoise, ac * 0.45 + fi * 0.173).r;
          float rag2 = texture2D(uNoise, ac * 1.3 + fi * 0.291 + 0.5).g;
          float tear = mix(0.7 + 0.45 * rag + 0.2 * rag2, 0.5 + 0.9 * rag * rag + 0.45 * rag2, isExit);
          float along = dot(d, wd.xyz);
          vec3 perp = d - wd.xyz * along;
          float pl = length(perp);
          #ifdef WOUND_CLOTH
            float holeR = r * mix(0.36, 0.52, isExit) * tear;
            float hole = (1.0 - smoothstep(holeR * 0.8, holeR, dist)) * pop;
            // torn threads stick out past the edge of the hole
            float fib = texture2D(uNoise, ac * 1.7 + fi * 0.41).b;
            float fray = (1.0 - smoothstep(holeR, holeR * (1.3 + fib * 1.1), dist)) * (1.0 - hole) * smoothstep(0.35, 0.7, fib) * pop;
            // fabric wicks the blood outward along the weave, sagging downward
            float soakR = r * mix(2.0 + 7.0 * grow, 2.5 + 9.0 * grow, isExit) * pop;
            float sd = pl + max(-along, 0.0) * 1.2 + max(along, 0.0) * mix(0.8, 0.3, grow);
            float edgeN = nz * 0.6 + nh * 0.25;
            float soak = 1.0 - smoothstep(soakR * (0.45 + edgeN * 0.5), soakR * (0.9 + edgeN * 0.6), sd);
            // as it dries the blood collects at the edge of the stain (tide line)
            float tide = smoothstep(soakR * (0.6 + edgeN * 0.5), soakR * (0.86 + edgeN * 0.55), sd) * soak;
            float runScale = 30.0;
            gFray = max(gFray, fray);
            gTide = max(gTide, tide * smoothstep(8.0, 60.0, age));
            gWH += -hole * 0.8 + fray * 0.3;
          #else
            float holeR = r * mix(0.3, 0.55, isExit) * tear;
            float hole = (1.0 - smoothstep(holeR * 0.65, holeR, dist)) * pop;
            // entry: an abrasion collar around the hole; exit: torn tissue pushed outwards
            float collar = (1.0 - smoothstep(holeR, holeR * mix(1.8, 1.6, isExit) + r * 0.08 * nh, dist)) * (1.0 - hole) * pop;
            float flesh = collar * isExit;
            float abr = collar * (1.0 - isExit);
            float lump = nh * 0.6 + rag2 * 0.4;
            // skin does not soak: a smeared film, bruising, and long thin runs
            float soakR = r * mix(1.5 + 2.2 * grow, 1.4 + 3.0 * grow, isExit) * pop;
            float sd = pl + max(-along, 0.0) * 1.4 + max(along, 0.0) * 0.6;
            float soak = (1.0 - smoothstep(soakR * (0.45 + nz * 0.5), soakR * (0.85 + nz * 0.6), sd)) * 0.92;
            float runScale = 52.0;
            float bruiseR = r * mix(3.2, 4.5, isExit) * (0.6 + 0.4 * smoothstep(0.0, 40.0, age));
            gBruise = max(gBruise, (1.0 - smoothstep(r * 1.2, bruiseR * (0.8 + nz * 0.6), dist)) * pop);
            gFlesh = max(gFlesh, flesh * (0.6 + 0.4 * lump));
            gAbr = max(gAbr, abr);
            gWH += -hole * 1.0 + flesh * (0.45 + 0.6 * lump) + abr * 0.12 + (1.0 - smoothstep(holeR * 1.6, holeR * 3.0, dist)) * pop * 0.12;
          #endif
          vec3 ax = normalize(cross(wd.xyz, vec3(0.31, 0.52, 0.79)));
          vec3 ay = cross(wd.xyz, ax);
          float lane = texture2D(uNoise, vec2(dot(perp, ax), dot(perp, ay)) * 0.085 + fi * 0.37).a;
          float runLen = r * runScale * grow * smoothstep(0.4, 0.8, lane);
          float runW = (1.0 - smoothstep(r * 1.8, r * 4.2, pl));
          float run = step(0.0, along) * (1.0 - smoothstep(runLen * 0.8, runLen + 0.02, along))
                    * smoothstep(0.48, 0.56, lane) * runW;
          // a bead of blood gathers where a run stops
          float bead = smoothstep(0.5, 0.6, lane) * (1.0 - smoothstep(0.0, r * 0.45, abs(along - runLen * 0.85))) * runW * step(0.5, runLen);
          // fine spatter: small drops, denser close to the wound
          float fleck = smoothstep(0.8 - 0.12 * (1.0 - smoothstep(0.0, r * 4.0, dist)), 0.86, fl) * (1.0 - smoothstep(r * 1.5, r * 6.0, dist)) * pop;
          float b = max(max(soak * 0.92, max(run, bead)), fleck * 0.85);
          gBlood = max(gBlood, b);
          gCore = max(gCore, (1.0 - smoothstep(r * 0.6, r * 2.4, dist + nz * r)) * pop);
          bloodTop = max(bloodTop, soak * 0.5 + run * 0.7 + bead);
          gHole = max(gHole, hole);
          float dry = smoothstep(25.0, 140.0, age);
          gDryW = max(gDryW, dry);
          gWetW = max(gWetW, b * (1.0 - dry));
        }
        #ifndef WOUND_CLOTH
          gWH += bloodTop * 0.18 * (1.0 - gDryW * 0.6);
        #endif
        vec3 base = diffuseColor.rgb;
        #ifdef WOUND_CLOTH
          vec3 soaked = base * vec3(0.36, 0.03, 0.027) + vec3(0.035, 0.0005, 0.0005);
          soaked = mix(soaked, soaked * vec3(0.55, 0.5, 0.5), gTide);
          vec3 col = mix(base, min(base * 1.35 + 0.04, vec3(1.0)), gFray * 0.6); // pale torn fibres
          col = mix(col, col * vec3(0.55, 0.1, 0.08), gFray * gBlood);
        #else
          vec3 soaked = mix(base * vec3(0.5, 0.06, 0.05), vec3(0.1, 0.003, 0.003), 0.9);
          // bruise: red-purple at first, bluer later
          vec3 bruiseC = mix(vec3(0.62, 0.32, 0.4), vec3(0.45, 0.4, 0.58), gDryW);
          vec3 col = mix(base, base * bruiseC + vec3(0.015, 0.0, 0.01), gBruise * 0.75);
          // abrasion collar: raw, reddish brown, darker when it dries
          col = mix(col, mix(vec3(0.3, 0.06, 0.04), vec3(0.16, 0.05, 0.03), gDryW), gAbr * 0.85);
        #endif
        soaked = mix(soaked, soaked * vec3(0.55, 0.62, 0.62), gDryW);
        soaked *= 1.0 - gCore * 0.45; // thickest, darkest around the hole
        col = mix(col, soaked, gBlood);
        // torn tissue: dark meat with brighter, wet red and pale fatty bits
        vec3 meat = mix(vec3(0.2, 0.012, 0.01), vec3(0.42, 0.04, 0.035), smoothstep(0.35, 0.75, nh));
        meat = mix(meat, vec3(0.55, 0.32, 0.22), smoothstep(0.82, 0.92, nf) * 0.6);
        col = mix(col, meat * (0.7 + nf * 0.5), gFlesh);
        col = mix(col, vec3(0.018, 0.0, 0.0), gHole);
        diffuseColor.rgb = col;
      }`
    )
    .replace(
      '#include <roughnessmap_fragment>',
      /* glsl */ `#include <roughnessmap_fragment>
      roughnessFactor = mix(roughnessFactor, mix(${cloth ? '0.34' : '0.16'}, 0.62, gDryW), gBlood * 0.9);
      roughnessFactor = mix(roughnessFactor, 0.12, gFlesh);
      roughnessFactor = mix(roughnessFactor, mix(0.25, 0.6, gDryW), gAbr);
      roughnessFactor = mix(roughnessFactor, 0.5, gHole);`
    )
    .replace(
      '#include <normal_fragment_maps>',
      /* glsl */ `#include <normal_fragment_maps>
      if (uWoundCount > 0) normal = woundBump(normal, -vViewPosition, gWH, 0.0025);
      ${normal}`
    )
    // the hole itself is a pit: no sheen or sky reflection comes back out of it
    .replace('#include <opaque_fragment>', 'outgoingLight = mix(outgoingLight, outgoingLight * vec3(0.16, 0.035, 0.03), gHole);\n#include <opaque_fragment>');
  sh.fragmentShader = `#define WOUND_LIFT ${cloth ? '4.5' : '1.6'}\n` + sh.fragmentShader;
  if (cloth) sh.fragmentShader = '#define WOUND_CLOTH\n' + sh.fragmentShader;
}

// Screen-space-derivative bump mapping helper (no UVs or tangents needed). Declares bumpBy(height, scale).
export const BUMP_PARS = /* glsl */ `
  // noise sampled on the three bind-space planes, blended by the bind normal (no streaking)
  float triNoise(vec3 p, float s) {
    vec3 w = abs(normalize(vBindNrm)); w *= w; w /= (w.x + w.y + w.z);
    return texture2D(uNoise, p.yz * s).r * w.x + texture2D(uNoise, p.xz * s + 0.37).g * w.y + texture2D(uNoise, p.xy * s + 0.71).b * w.z;
  }
  vec3 bumpBy(vec3 nrm, vec3 viewPos, float hgt, float scale) {
    vec3 dpdx = dFdx(viewPos), dpdy = dFdy(viewPos);
    float dhx = dFdx(hgt), dhy = dFdy(hgt);
    vec3 r1 = cross(dpdy, nrm), r2 = cross(nrm, dpdx);
    float det = dot(dpdx, r1);
    vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
    return normalize(abs(det) * nrm - scale * grad);
  }
`;
