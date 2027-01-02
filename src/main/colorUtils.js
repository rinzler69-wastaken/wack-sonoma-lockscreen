// Tuning range for the adaptive prompt-chip white-blend alpha.
// Calibrated against the real macOS Sonoma lockscreen:
//   At FLOOR (0.16): chip is 16% white on very dark wallpapers — keeps the chip dark.
//   At ROOF  (0.224): chip is 22.4% white on bright wallpapers — keeps the chip frosted-white.
export const PROMPT_ALPHA_FLOOR = 0.16;
export const PROMPT_ALPHA_ROOF = 0.224;
export const CUPERTINO_PROMPT_WHITE_BLEND_ALPHA = 0.16;

// Bright colorful samples should become a darker version of themselves, rather
// than getting muddied by blending toward black. This tunes the target lightness
// for that hue-preserving darken step.
export const PROMPT_BRIGHT_HUE_LIGHTNESS_FACTOR = 0.935;
export const PROMPT_BRIGHT_HUE_MIN_CHROMA = 0.08;
export const PROMPT_BRIGHT_HUE_LIGHTNESS_THRESHOLD = 0.72;
export const PROMPT_INVERSE_ALPHA_CEILING = 0.18;

// Minimum APCA separation between a bright-wallpaper prompt pill and the
// wallpaper behind it. Below this the translucent pill reads as part of the
// background instead of a distinct control.
export const PROMPT_PILL_VISIBILITY_APCA = 30;

// Tuning range for the dynamic password prompt box-shadow alpha.
//   At FLOOR (0.0175): subtle shadow on very dark wallpapers.
//   At ROOF  (0.1175): maximum shadow depth on bright wallpapers (like pink clouds).
export const PROMPT_SHADOW_FLOOR = 0.0175;
export const PROMPT_SHADOW_ROOF = 0.1175;

export const PROMPT_VISUAL_ALGORITHM_VERSION = 27;

export function clamp01(val) {
    if (typeof val !== 'number' || isNaN(val))
        return 0.0;
    return Math.max(0.0, Math.min(1.0, val));
}

export function clamp255(val) {
    if (typeof val !== 'number' || isNaN(val))
        return 0;
    return Math.max(0, Math.min(255, Math.round(val)));
}

export function rgbToHsl(r, g, b) {
    const rNorm = clamp01(r / 255);
    const gNorm = clamp01(g / 255);
    const bNorm = clamp01(b / 255);

    const max = Math.max(rNorm, gNorm, bNorm);
    const min = Math.min(rNorm, gNorm, bNorm);
    let h, s, l = (max + min) / 2;

    if (max === min) {
        h = s = 0; // achromatic
    } else {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case rNorm: h = (gNorm - bNorm) / d + (gNorm < bNorm ? 6 : 0); break;
            case gNorm: h = (bNorm - rNorm) / d + 2; break;
            case bNorm: h = (rNorm - gNorm) / d + 4; break;
        }
        h /= 6;
    }

    return {
        h: h * 360,
        s: clamp01(s),
        l: clamp01(l),
    };
}

export function hslToRgb(h, s, l) {
    const hue = ((h % 360) + 360) % 360 / 360;
    const sat = clamp01(s);
    const light = clamp01(l);

    if (sat === 0) {
        const value = clamp255(light * 255);
        return { r: value, g: value, b: value };
    }

    const hueToRgb = (p, q, t) => {
        let channel = t;
        if (channel < 0)
            channel += 1;
        if (channel > 1)
            channel -= 1;
        if (channel < 1 / 6)
            return p + (q - p) * 6 * channel;
        if (channel < 1 / 2)
            return q;
        if (channel < 2 / 3)
            return p + (q - p) * (2 / 3 - channel) * 6;
        return p;
    };

    const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
    const p = 2 * light - q;

    return {
        r: clamp255(hueToRgb(p, q, hue + 1 / 3) * 255),
        g: clamp255(hueToRgb(p, q, hue) * 255),
        b: clamp255(hueToRgb(p, q, hue - 1 / 3) * 255),
    };
}

export function blendOverOpaque(base, overlay, alpha) {
    const a = clamp01(alpha);
    const invA = 1 - a;
    return {
        r: clamp255((base?.r ?? 0) * invA + (overlay?.r ?? 0) * a),
        g: clamp255((base?.g ?? 0) * invA + (overlay?.g ?? 0) * a),
        b: clamp255((base?.b ?? 0) * invA + (overlay?.b ?? 0) * a),
    };
}

export function parseHexColor(hex) {
    if (!hex)
        return { r: 0, g: 0, b: 0 };
    const cleaned = hex.replace('#', '');
    if (cleaned.length === 3) {
        return {
            r: parseInt(cleaned[0] + cleaned[0], 16) || 0,
            g: parseInt(cleaned[1] + cleaned[1], 16) || 0,
            b: parseInt(cleaned[2] + cleaned[2], 16) || 0,
        };
    } else if (cleaned.length === 6) {
        return {
            r: parseInt(cleaned.substring(0, 2), 16) || 0,
            g: parseInt(cleaned.substring(2, 4), 16) || 0,
            b: parseInt(cleaned.substring(4, 6), 16) || 0,
        };
    }
    return { r: 0, g: 0, b: 0 };
}

export function rgbToHex(r, g, b) {
    const toHex = c => clamp255(c).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function getRelativeLuminance(color) {
    const r = clamp255(color?.r ?? 0);
    const g = clamp255(color?.g ?? 0);
    const b = clamp255(color?.b ?? 0);

    const channelLum = (val) => {
        const s = val / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return clamp01(0.2126 * channelLum(r) +
        0.7152 * channelLum(g) +
        0.0722 * channelLum(b));
}

// WCAG relative luminance is gamma-linear, not perceptually linear (mid-gray sits
// at ~0.18-0.22 relative luminance, not 0.5). Convert to CIE L* so the adaptive
// alpha responds to how bright the sample actually LOOKS, not the raw light value.
export function getPerceptualLightness(luminance) {
    const lum = clamp01(luminance);
    const lStar = lum <= 0.008856
        ? lum * 9.033
        : Math.pow(lum, 1 / 3) * 1.16 - 0.16;
    return clamp01(lStar);
}

export function getApcaContrast(txtR, txtG, txtB, bgR, bgG, bgB) {
    const simpleExp = (chan) => Math.pow(clamp255(chan) / 255.0, 2.4);

    let txtY = 0.2126729 * simpleExp(txtR) +
        0.7151522 * simpleExp(txtG) +
        0.0721750 * simpleExp(txtB);

    let bgY = 0.2126729 * simpleExp(bgR) +
        0.7151522 * simpleExp(bgG) +
        0.0721750 * simpleExp(bgB);

    const blkThrs = 0.022;
    const blkClmp = 1.414;
    txtY = (txtY > blkThrs) ? txtY : txtY + Math.pow(blkThrs - txtY, blkClmp);
    bgY = (bgY > blkThrs) ? bgY : bgY + Math.pow(blkThrs - bgY, blkClmp);

    if (Math.abs(bgY - txtY) < 0.0005)
        return 0.0;

    let sapc = 0.0;
    if (bgY > txtY) {
        sapc = (Math.pow(bgY, 0.56) - Math.pow(txtY, 0.57)) * 1.14;
        return (sapc < 0.1) ? 0.0 : (sapc - 0.027) * 100.0;
    } else {
        sapc = (Math.pow(bgY, 0.65) - Math.pow(txtY, 0.62)) * 1.14;
        return (sapc > -0.1) ? 0.0 : (sapc + 0.027) * 100.0;
    }
}

/**
 * Canonical perceptual analysis of a sampled color region.
 * Single source of truth for color metrics across the extension.
 *
 * @param {{r: number, g: number, b: number}} color
 * @param {number} [noise=0.0]
 * @returns {{r: number, g: number, b: number, luminance: number, perceptualLightness: number, chroma: number, noise: number}}
 */
export function analyzePerceptualColor(color, noise = 0.0) {
    const r = clamp255(color?.r ?? 0);
    const g = clamp255(color?.g ?? 0);
    const b = clamp255(color?.b ?? 0);
    const safeNoise = Math.max(0.0, typeof noise === 'number' && !isNaN(noise) ? noise : 0.0);

    const luminance = getRelativeLuminance({ r, g, b });
    const perceptualLightness = getPerceptualLightness(luminance);
    const maxVal = Math.max(r, g, b);
    const minVal = Math.min(r, g, b);
    const chroma = clamp01((maxVal - minVal) / 255.0);

    return {
        r,
        g,
        b,
        luminance,
        perceptualLightness,
        chroma,
        noise: safeNoise,
    };
}

/**
 * Computes the adaptive white-blend alpha for the Cupertino prompt chip based on
 * the sampled backdrop color's perceptual lightness and saturation.
 *
 * @param {{r: number, g: number, b: number}} sampled
 * @returns {number} alpha between PROMPT_ALPHA_FLOOR and PROMPT_ALPHA_ROOF
 */
export function getPromptBlendAlpha(sampled) {
    const analysis = analyzePerceptualColor(sampled);
    let alpha = PROMPT_ALPHA_FLOOR + (PROMPT_ALPHA_ROOF - PROMPT_ALPHA_FLOOR) * analysis.perceptualLightness;
    const vibrancyProduct = Math.min(0.75, analysis.chroma * analysis.perceptualLightness);
    alpha = alpha + (PROMPT_ALPHA_ROOF - alpha) * vibrancyProduct;

    return Math.max(PROMPT_ALPHA_FLOOR, Math.min(PROMPT_ALPHA_ROOF, alpha));
}

export function getPromptDarkenedHueColor(sampled) {
    const r = clamp255(sampled?.r ?? 0);
    const g = clamp255(sampled?.g ?? 0);
    const b = clamp255(sampled?.b ?? 0);
    const hsl = rgbToHsl(r, g, b);
    return hslToRgb(
        hsl.h,
        hsl.s,
        clamp01(hsl.l * PROMPT_BRIGHT_HUE_LIGHTNESS_FACTOR)
    );
}

/**
 * Resolves the base visual policy from perceptual analysis.
 *
 * @param {object} analysis Analyzed perceptual characteristics
 * @param {object} [options]
 * @param {number|null} [options.whiteBlendAlpha=null]
 * @returns {object} Base visual policy decision
 */
export function resolveBaseVisualPolicy(analysis, options = {}) {
    const whiteBlendAlpha = options.whiteBlendAlpha ?? null;
    const { r, g, b, luminance, perceptualLightness, chroma, noise } = analysis;

    const isBrightSample = perceptualLightness > PROMPT_BRIGHT_HUE_LIGHTNESS_THRESHOLD;
    const isBrightHue = isBrightSample && chroma >= PROMPT_BRIGHT_HUE_MIN_CHROMA;
    const useInverse = isBrightSample;

    const adaptiveAlpha = getPromptBlendAlpha({ r, g, b });
    const baseAlpha = whiteBlendAlpha !== null && whiteBlendAlpha !== undefined
        ? clamp01(whiteBlendAlpha)
        : adaptiveAlpha;

    let overlayR, overlayG, overlayB, blendAlpha, treatment;

    if (isBrightHue) {
        treatment = 'darkened-hue';
        const darkened = getPromptDarkenedHueColor({ r, g, b });
        overlayR = darkened.r;
        overlayG = darkened.g;
        overlayB = darkened.b;
        blendAlpha = 0.55;
    } else if (isBrightSample) {
        treatment = 'inverse-neutral';
        overlayR = 0;
        overlayG = 0;
        overlayB = 0;
        const t = clamp01(
            (perceptualLightness - PROMPT_BRIGHT_HUE_LIGHTNESS_THRESHOLD) /
            (1.0 - PROMPT_BRIGHT_HUE_LIGHTNESS_THRESHOLD)
        );
        blendAlpha = PROMPT_INVERSE_ALPHA_CEILING * t;
    } else {
        treatment = 'normal';
        overlayR = 255;
        overlayG = 255;
        overlayB = 255;
        blendAlpha = baseAlpha;
    }

    const overlay = {
        r: overlayR,
        g: overlayG,
        b: overlayB,
        alpha: blendAlpha,
        rgba: `rgba(${overlayR}, ${overlayG}, ${overlayB}, ${blendAlpha.toFixed(4)})`,
    };

    const finalColor = isBrightHue
        ? getPromptDarkenedHueColor({ r, g, b })
        : blendOverOpaque({ r, g, b }, { r: overlayR, g: overlayG, b: overlayB }, blendAlpha);

    const shadowAlpha = getPromptShadowAlpha(analysis);

    return {
        treatment,
        isBrightSample,
        isBrightHue,
        useInverse,
        overlay,
        finalColor,
        shadowAlpha,
        blendAlpha,
    };
}

/**
 * Single authoritative owner of password-prompt and button visual decisions.
 * Sampled wallpaper color in -> complete PromptVisualState out.
 *
 * @param {{r: number, g: number, b: number, noise?: number}} sampledColor
 * @param {number|null} [whiteBlendAlpha=null] Optional override used by the prompt chip path
 * @returns {object} PromptVisualState
 */
export function resolvePromptVisualState(sampledColor, whiteBlendAlpha = null) {
    const analysis = analyzePerceptualColor(sampledColor, sampledColor?.noise ?? 0.0);
    const policy = resolveBaseVisualPolicy(analysis, { whiteBlendAlpha });

    const sourceColor = {
        r: analysis.r,
        g: analysis.g,
        b: analysis.b,
    };

    return {
        sourceColor,
        r: policy.finalColor.r,
        g: policy.finalColor.g,
        b: policy.finalColor.b,
        luminance: analysis.luminance,
        perceptualL: analysis.perceptualLightness,
        perceptualLightness: analysis.perceptualLightness,
        chroma: analysis.chroma,
        noise: analysis.noise,
        treatment: policy.treatment,
        isBrightSample: policy.isBrightSample,
        isBrightHue: policy.isBrightHue,
        useInverse: policy.useInverse,
        isInverse: policy.useInverse,
        overlay: policy.overlay,
        finalColor: policy.finalColor,
        shadowAlpha: policy.shadowAlpha,
        blendAlpha: policy.blendAlpha,
    };
}

export function ensurePromptVisualState(color, whiteBlendAlpha = CUPERTINO_PROMPT_WHITE_BLEND_ALPHA) {
    if (color?.visualState?.overlay)
        return color.visualState;
    return resolvePromptVisualState(
        { r: color?.r ?? 0, g: color?.g ?? 0, b: color?.b ?? 0, noise: color?.noise ?? color?.visualState?.noise ?? 0.0 },
        whiteBlendAlpha
    );
}

/**
 * Apply an already-resolved prompt visual policy to a locally sampled base color.
 *
 * @param {{r: number, g: number, b: number, noise?: number}} sourceColor
 * @param {object} visualState
 * @param {{preblend?: boolean}} [options]
 */
export function applyPromptVisualState(sourceColor, visualState, options = {}) {
    const overlay = visualState.overlay;
    const isSameColor = sourceColor.r === visualState.sourceColor?.r &&
        sourceColor.g === visualState.sourceColor?.g &&
        sourceColor.b === visualState.sourceColor?.b;

    let blended;
    if (isSameColor && visualState.finalColor) {
        blended = visualState.finalColor;
    } else if (visualState.isBrightHue) {
        blended = getPromptDarkenedHueColor(sourceColor);
    } else {
        blended = blendOverOpaque(
            sourceColor,
            { r: overlay.r, g: overlay.g, b: overlay.b },
            overlay.alpha
        );
    }
    const display = options.preblend ? blended : sourceColor;

    return {
        r: display.r,
        g: display.g,
        b: display.b,
        rawR: sourceColor.r,
        rawG: sourceColor.g,
        rawB: sourceColor.b,
        noise: visualState?.noise ?? sourceColor?.noise ?? 0.0,
        rgba: `rgba(${display.r}, ${display.g}, ${display.b}, 1.0)`,
        hex: rgbToHex(display.r, display.g, display.b),
        overlayR: overlay.r,
        overlayG: overlay.g,
        overlayB: overlay.b,
        overlayAlpha: overlay.alpha,
        overlayRgba: overlay.rgba,
        shadowAlpha: visualState.shadowAlpha,
        useInverse: visualState.useInverse,
        isBrightSample: visualState.isBrightSample,
        isBrightHue: visualState.isBrightHue,
        visualState,
    };
}

export function getPromptBlendOverlay(sampledColor, whiteBlendAlpha = null) {
    const state = resolvePromptVisualState(sampledColor, whiteBlendAlpha);
    return {
        overlayR: state.overlay.r,
        overlayG: state.overlay.g,
        overlayB: state.overlay.b,
        blendAlpha: state.overlay.alpha,
        perceptualL: state.perceptualL,
        isBrightSample: state.isBrightSample,
        isBrightHue: state.isBrightHue,
        useInverse: state.useInverse,
    };
}

/**
 * Computes dynamic shadow alpha for the User Label based on backdrop lightness and texture noisiness.
 * Consistently stronger than hint shadow alpha to maintain clear visual hierarchy.
 * Range: 0.15 (dark smooth wallpapers) to 0.675 (bright/noisy wallpapers).
 *
 * @param {number|object} visualStateOrLightness
 * @returns {number}
 */
export function getUserLabelShadowAlpha(visualStateOrLightness) {
    let pL = 0.5;
    let noise = 0.0;
    if (typeof visualStateOrLightness === 'number') {
        pL = visualStateOrLightness <= 1.0 && visualStateOrLightness >= 0.0
            ? visualStateOrLightness
            : clamp01((visualStateOrLightness - 0.60) / 0.25);
    } else if (visualStateOrLightness) {
        pL = visualStateOrLightness.visualState?.perceptualL ??
            visualStateOrLightness.visualState?.perceptualLightness ??
            visualStateOrLightness.perceptualL ??
            visualStateOrLightness.perceptualLightness ??
            (visualStateOrLightness.luminance != null ? getPerceptualLightness(visualStateOrLightness.luminance) : 0.5);
        noise = visualStateOrLightness.visualState?.noise ??
            visualStateOrLightness.noise ??
            0.0;
    }
    const clampedL = clamp01(pL);
    let shadowAlpha = 0.10 + 0.70 * clampedL;
    if (noise > 0.0) {
        const noiseBoost = Math.min(1.0, noise * 25.0) * 0.10;
        shadowAlpha += noiseBoost;
    }
    return clamp01(Math.max(0.10, Math.min(0.80, shadowAlpha)));
}

/**
 * Computes dynamic shadow alpha for the password prompt chip derived from the user label shadow decision-making.
 * Uses a two-zone curve:
 *   - Zone 1 (t <= 0.5): subtle ambient occlusion for dark wallpapers (0.0175 to 0.045)
 *   - Zone 2 (t > 0.5): gentle elevation lift for bright / textured wallpapers (0.045 to 0.1175)
 *
 * @param {number|object} visualStateOrLightness
 * @returns {number}
 */
export function getPromptShadowAlpha(visualStateOrLightness) {
    const userLabelAlpha = getUserLabelShadowAlpha(visualStateOrLightness);
    const t = clamp01((userLabelAlpha - 0.10) / 0.70);

    const midAlpha = 0.045;
    let shadowAlpha;
    if (t <= 0.5) {
        shadowAlpha = PROMPT_SHADOW_FLOOR + (midAlpha - PROMPT_SHADOW_FLOOR) * (t / 0.5);
    } else {
        shadowAlpha = midAlpha + (PROMPT_SHADOW_ROOF - midAlpha) * ((t - 0.5) / 0.5);
    }

    return clamp01(Math.max(PROMPT_SHADOW_FLOOR, Math.min(PROMPT_SHADOW_ROOF, shadowAlpha)));
}

export function getUserLabelStyle(visualStateOrLightness, foregroundPalette = null, options = {}) {
    if (foregroundPalette?.useDarkForeground) {
        const color = foregroundPalette.primary ?? CLOCK_DARK_TEXT;
        const shadow = foregroundPalette.shadowAlpha > 0.02
            ? `text-shadow: 0 1px 9px rgba(${foregroundPalette.shadowColor.r}, ${foregroundPalette.shadowColor.g}, ${foregroundPalette.shadowColor.b}, ${(foregroundPalette.shadowAlpha * 0.75).toFixed(3)}) !important;`
            : 'text-shadow: none !important;';
        return `color: rgba(${color.r}, ${color.g}, ${color.b}, 0.94) !important; ${shadow}`;
    }
    const shadowAlpha = getUserLabelShadowAlpha(visualStateOrLightness);
    const lightColor = options?.explicitLightColor
        ? 'color: rgba(255, 255, 255, 0.9) !important; '
        : '';
    return `${lightColor}text-shadow: 0 1px 10px rgba(0, 0, 0, ${shadowAlpha.toFixed(3)}) !important;`;
}

/**
 * Computes dynamic shadow alpha for hint text based on backdrop lightness and texture noisiness.
 * Range: 0.10 (dark smooth wallpapers) to 0.50 (bright/noisy wallpapers).
 *
 * @param {number|object} visualStateOrLightness
 * @returns {number}
 */
export function getHintTextShadowAlpha(visualStateOrLightness) {
    let pL = 0.5;
    let noise = 0.0;
    if (typeof visualStateOrLightness === 'number') {
        pL = visualStateOrLightness <= 1.0 && visualStateOrLightness >= 0.0
            ? visualStateOrLightness
            : clamp01((visualStateOrLightness - 0.60) / 0.25);
    } else if (visualStateOrLightness) {
        pL = visualStateOrLightness.visualState?.perceptualL ??
            visualStateOrLightness.visualState?.perceptualLightness ??
            visualStateOrLightness.perceptualL ??
            visualStateOrLightness.perceptualLightness ??
            (visualStateOrLightness.luminance != null ? getPerceptualLightness(visualStateOrLightness.luminance) : 0.5);
        noise = visualStateOrLightness.visualState?.noise ??
            visualStateOrLightness.noise ??
            0.0;
    }
    const clampedL = clamp01(pL);
    let shadowAlpha = 0.10 + 0.275 * clampedL;
    if (noise > 0.0) {
        const noiseBoost = Math.min(1.0, noise * 25.0) * 0.15;
        shadowAlpha += noiseBoost;
    }
    return clamp01(Math.max(0.10, Math.min(0.375, shadowAlpha)));
}

/**
 * Computes dynamic color alpha for hint text based on backdrop lightness / wallpaper alpha and noisiness.
 * Range: 0.60 (dark smooth wallpapers) to 0.95 (bright/noisy wallpapers).
 *
 * @param {number|object} visualStateOrLightness
 * @param {number|null} [wallpaperAlpha=null]
 * @returns {number}
 */
export function getHintTextColorAlpha(visualStateOrLightness, wallpaperAlpha = null) {
    let noise = 0.0;
    if (visualStateOrLightness && typeof visualStateOrLightness === 'object') {
        noise = visualStateOrLightness.visualState?.noise ??
            visualStateOrLightness.noise ??
            0.0;
    }

    let baseAlpha = 0.60;
    if (wallpaperAlpha != null && typeof wallpaperAlpha === 'number') {
        const t = clamp01((wallpaperAlpha - 0.60) / 0.25);
        baseAlpha = 0.60 + 0.30 * t;
    } else {
        let pL = 0.5;
        if (typeof visualStateOrLightness === 'number') {
            pL = visualStateOrLightness <= 1.0 && visualStateOrLightness >= 0.0
                ? visualStateOrLightness
                : clamp01((visualStateOrLightness - 0.60) / 0.25);
        } else if (visualStateOrLightness) {
            pL = visualStateOrLightness.visualState?.perceptualL ??
                visualStateOrLightness.perceptualL ??
                (visualStateOrLightness.luminance != null ? getPerceptualLightness(visualStateOrLightness.luminance) : 0.5);
        }
        const clampedL = clamp01(pL);
        baseAlpha = 0.60 + 0.30 * clampedL;
    }

    if (noise > 0.0) {
        const noiseBoost = Math.min(1.0, noise * 25.0) * 0.30;
        baseAlpha = Math.max(baseAlpha, 0.60 + noiseBoost);
    }

    return clamp01(Math.max(0.60, Math.min(0.95, baseAlpha)));
}

export function getHintTextStyle(visualStateOrLightness, wallpaperAlpha = null, foregroundPalette = null) {
    if (foregroundPalette?.useDarkForeground) {
        const color = foregroundPalette.secondary ?? CLOCK_DARK_DATE;
        const shadow = foregroundPalette.shadowAlpha > 0.02
            ? `text-shadow: 0 1px 7px rgba(${foregroundPalette.shadowColor.r}, ${foregroundPalette.shadowColor.g}, ${foregroundPalette.shadowColor.b}, ${(foregroundPalette.shadowAlpha * 0.75).toFixed(3)}) !important;`
            : 'text-shadow: none !important;';
        return `color: rgba(${color.r}, ${color.g}, ${color.b}, 0.82) !important; ${shadow}`;
    }
    const colorAlpha = getHintTextColorAlpha(visualStateOrLightness, wallpaperAlpha);
    const shadowAlpha = getHintTextShadowAlpha(visualStateOrLightness);
    return `color: rgba(255, 255, 255, ${colorAlpha.toFixed(3)}) !important; text-shadow: 0 1px 7px rgba(0, 0, 0, ${shadowAlpha.toFixed(3)}) !important;`;
}

// macOS-style adaptive semantic label colors: white on dark wallpapers,
// graphite (not pure black) on bright wallpapers.
export const CLOCK_LIGHT_TEXT = Object.freeze({ r: 255, g: 255, b: 255 });
export const CLOCK_LIGHT_DATE = Object.freeze({ r: 238, g: 238, b: 238 });
export const CLOCK_DARK_TEXT = Object.freeze({ r: 29, g: 29, b: 31 });
export const CLOCK_DARK_DATE = Object.freeze({ r: 58, g: 58, b: 62 });

function extractSampleColor(color) {
    const source = color?.visualState?.sourceColor ?? color;
    return {
        r: clamp255(source?.r ?? 40),
        g: clamp255(source?.g ?? 40),
        b: clamp255(source?.b ?? 40),
    };
}

/**
 * Light (or deep, for bright wallpapers) hue-preserving tint for the clock.
 * @param {object|null} promptColor Wallpaper sample or prompt color result
 * @param {{dark?: boolean, darkBackground?: boolean}|boolean} [options]
 * @returns {{r: number, g: number, b: number}|null}
 */
export function getClockTintColor(promptColor, options = {}) {
    if (!promptColor)
        return null;
    const dark = typeof options === 'boolean'
        ? options
        : Boolean(options.dark ?? options.darkBackground);
    // Raw wallpaper sample; promptColor.r/g/b is already blended for the chip.
    const source = extractSampleColor(promptColor);
    const { h, s } = rgbToHsl(source.r, source.g, source.b);
    const tint = dark
        ? hslToRgb(h, Math.min(s, 0.38), 0.24)
        : hslToRgb(h, Math.min(s, 0.55), 0.88);
    return { r: Math.round(tint.r), g: Math.round(tint.g), b: Math.round(tint.b) };
}

/**
 * Resolves a readable macOS-like clock palette for a background sample:
 * picks white vs graphite using APCA contrast, applies an optional
 * hue-preserving tint (pastel on dark, deep on bright), and adds a subtle
 * shadow hint only when neither polarity has strong contrast.
 */
export function resolveClockForegroundPalette(sampleColor, { tinted = false } = {}) {
    const bg = extractSampleColor(sampleColor);
    const whiteContrast = Math.abs(getApcaContrast(255, 255, 255, bg.r, bg.g, bg.b));
    const darkContrast = Math.abs(getApcaContrast(29, 29, 31, bg.r, bg.g, bg.b));
    // Prefer the existing light-on-dark look unless dark is clearly better.
    const useDarkForeground = darkContrast > whiteContrast + 1.0;

    let timeColor = useDarkForeground ? { ...CLOCK_DARK_TEXT } : { ...CLOCK_LIGHT_TEXT };
    if (tinted) {
        const tint = getClockTintColor(bg, { dark: useDarkForeground });
        if (tint)
            timeColor = tint;
    }

    let dateColor;
    if (tinted) {
        // Dim the date slightly toward the sampled backdrop while keeping the
        // same hue identity and polarity.
        dateColor = blendOverOpaque(bg, timeColor, 0.82);
    } else {
        dateColor = useDarkForeground ? { ...CLOCK_DARK_DATE } : { ...CLOCK_LIGHT_DATE };
    }

    const bestContrast = Math.max(whiteContrast, darkContrast);
    const shadowAlpha = bestContrast < 45
        ? clamp01((45 - bestContrast) / 45) * 0.35
        : 0;

    return {
        useDarkForeground,
        timeColor,
        dateColor,
        whiteContrast,
        darkContrast,
        shadowAlpha,
        shadowColor: useDarkForeground ? { r: 255, g: 255, b: 255 } : { r: 0, g: 0, b: 0 },
    };
}

export function getAlertTextStyle(visualStateOrLightness, foregroundPalette = null) {
    if (foregroundPalette?.useDarkForeground) {
        const color = foregroundPalette.warning ?? { r: 155, g: 28, b: 24 };
        const shadow = foregroundPalette.shadowAlpha > 0.02
            ? `text-shadow: 0 1px 7px rgba(${foregroundPalette.shadowColor.r}, ${foregroundPalette.shadowColor.g}, ${foregroundPalette.shadowColor.b}, ${(foregroundPalette.shadowAlpha * 0.75).toFixed(3)}) !important;`
            : 'text-shadow: none !important;';
        return `color: rgba(${color.r}, ${color.g}, ${color.b}, 0.960) !important; ${shadow}`;
    }
    const shadowAlpha = getHintTextShadowAlpha(visualStateOrLightness);
    return `color: rgba(255, 180, 171, 0.960) !important; text-shadow: 0 1px 7px rgba(0, 0, 0, ${shadowAlpha.toFixed(3)}) !important;`;
}

export function getPromptMessageStyle(visualStateOrLightness, wallpaperAlpha = null, foregroundPalette = null) {
    return getHintTextStyle(visualStateOrLightness, wallpaperAlpha, foregroundPalette);
}

/**
 * Resolve foreground polarity and role colors from an already-sampled
 * background. Deliberately pure arithmetic: no pixel sampling, no Clutter
 * objects, suitable for per-focus updates and cached by the caller helpers.
 */
function resolveForegroundPaletteFromBackgrounds(backgrounds) {
    let whiteContrast = Infinity;
    let darkContrast = Infinity;

    for (const bg of backgrounds) {
        const r = clamp255(bg?.r ?? 0);
        const g = clamp255(bg?.g ?? 0);
        const b = clamp255(bg?.b ?? 0);
        whiteContrast = Math.min(whiteContrast, Math.abs(getApcaContrast(255, 255, 255, r, g, b)));
        darkContrast = Math.min(darkContrast, Math.abs(getApcaContrast(29, 29, 31, r, g, b)));
    }

    if (!Number.isFinite(whiteContrast))
        whiteContrast = 0;
    if (!Number.isFinite(darkContrast))
        darkContrast = 0;

    // Same polarity threshold as the clock/date so both widgets agree.
    const useDarkForeground = darkContrast > whiteContrast + 1.0;
    const bestContrast = Math.max(whiteContrast, darkContrast);
    const shadowAlpha = bestContrast < 45
        ? clamp01((45 - bestContrast) / 45) * 0.35
        : 0;

    return {
        useDarkForeground,
        primary: useDarkForeground ? { ...CLOCK_DARK_TEXT } : { ...CLOCK_LIGHT_TEXT },
        secondary: useDarkForeground ? { ...CLOCK_DARK_DATE } : { ...CLOCK_LIGHT_DATE },
        warning: useDarkForeground ? { r: 155, g: 28, b: 24 } : { r: 255, g: 180, b: 171 },
        shadowAlpha,
        shadowColor: useDarkForeground ? { ...CLOCK_LIGHT_TEXT } : { r: 0, g: 0, b: 0 },
        whiteContrast,
        darkContrast,
    };
}

const _backdropForegroundCache = new WeakMap();
const _chipForegroundCache = new WeakMap();

function getCachedForegroundPalette(cache, color, key, compute) {
    if (!color || typeof color !== 'object')
        return compute();
    let byKey = cache.get(color);
    if (!byKey) {
        byKey = new Map();
        cache.set(color, byKey);
    }
    if (byKey.has(key))
        return byKey.get(key);
    const palette = compute();
    byKey.set(key, palette);
    return palette;
}

/**
 * Foreground palette for text directly over the lockscreen wallpaper
 * (username, unlock hint, messages, Caps Lock/PAM labels).
 */
export function resolveBackdropForegroundPalette(color) {
    return getCachedForegroundPalette(_backdropForegroundCache, color, 'backdrop', () => {
        const bg = extractSampleColor(color);
        return resolveForegroundPaletteFromBackgrounds([bg]);
    });
}

/** Foreground palette for a single concrete surface color (e.g. button fill). */
export function resolveSolidForegroundPalette(color) {
    return resolveForegroundPaletteFromBackgrounds([{
        r: clamp255(color?.r ?? 0),
        g: clamp255(color?.g ?? 0),
        b: clamp255(color?.b ?? 0),
    }]);
}

/**
 * Effective surfaces behind the password pill. Matches PromptStyling's
 * tonal/acrylic compositing so contrast is calculated against what is visible,
 * not the raw wallpaper sample.
 */
function getPromptChipSurfaces(color, { isFocused = false, vibrancyMode = null, live = false } = {}) {
    if (!color)
        return [{ r: 40, g: 40, b: 40 }];

    const mode = vibrancyMode ?? color.vibrancyMode ?? 'tonal';
    const isSolid = !live && (mode === 'tonal' || mode === 'less');
    const visualState = color.visualState ?? color;

    if (isSolid) {
        const veilAlpha = getPromptDimVeilAlpha(visualState);
        const dimFactor = isFocused ? 1.0 : (1.0 - veilAlpha);
        const dim = c => ({
            r: clamp255((c?.r ?? 0) * dimFactor),
            g: clamp255((c?.g ?? 0) * dimFactor),
            b: clamp255((c?.b ?? 0) * dimFactor),
        });

        if (color.start && color.end && color.direction && color.direction !== 'none') {
            const start = dim(color.start);
            const end = dim(color.end);
            if (start.r !== end.r || start.g !== end.g || start.b !== end.b)
                return [start, end];
            return [start];
        }
        return [dim(color)];
    }

    // Acrylic/live: raw sampled backdrop + adaptive tint overlay, then the
    // unfocused inset veil used by PromptStyling's box-shadow.
    const raw = extractSampleColor(color);
    const tint = resolveAdaptiveAcrylicChipTint(color, isFocused);
    let surface = blendOverOpaque(raw, tint, tint.alpha);
    if (!isFocused) {
        const veilAlpha = getPromptDimVeilAlpha(visualState);
        surface = blendOverOpaque(surface, { r: 0, g: 0, b: 0 }, veilAlpha);
    }
    return [surface];
}

function composePillSurface(raw, tint, veilAlpha = 0) {
    let surface = blendOverOpaque(raw, tint, tint.alpha);
    if (veilAlpha > 0)
        surface = blendOverOpaque(surface, { r: 0, g: 0, b: 0 }, veilAlpha);
    return surface;
}

function getPillVisibility(surface, raw) {
    return Math.abs(getApcaContrast(
        surface.r, surface.g, surface.b,
        raw.r, raw.g, raw.b
    ));
}

/**
 * Strengthens a bright-wallpaper pill tint only as far as needed to keep the
 * pill distinguishable from the wallpaper. Dark-wallpaper callers never reach
 * this path, so their existing translucent style stays byte-identical.
 */
function ensurePillVisibility(raw, baseTint, { veilAlpha = 0, minContrast = PROMPT_PILL_VISIBILITY_APCA } = {}) {
    if (!baseTint)
        return null;

    const evaluate = (r, g, b, alpha) => {
        const tint = {
            r: clamp255(r),
            g: clamp255(g),
            b: clamp255(b),
            alpha: clamp01(alpha),
        };
        const surface = composePillSurface(raw, tint, veilAlpha);
        return {
            tint,
            contrast: getPillVisibility(surface, raw),
        };
    };

    const base = evaluate(baseTint.r, baseTint.g, baseTint.b, baseTint.alpha);
    if (base.contrast >= minContrast)
        return base.tint;

    // First deepen the existing hue-preserving tint. If even black at the
    // base alpha is not enough (neutral bright wallpapers), raise the alpha.
    const darkAtBaseAlpha = evaluate(0, 0, 0, baseTint.alpha);
    if (darkAtBaseAlpha.contrast >= minContrast) {
        let lo = 0;
        let hi = 1;
        for (let i = 0; i < 10; i++) {
            const mid = (lo + hi) / 2;
            const candidate = evaluate(
                baseTint.r * (1 - mid),
                baseTint.g * (1 - mid),
                baseTint.b * (1 - mid),
                baseTint.alpha
            );
            if (candidate.contrast >= minContrast)
                hi = mid;
            else
                lo = mid;
        }
        return evaluate(
            baseTint.r * (1 - hi),
            baseTint.g * (1 - hi),
            baseTint.b * (1 - hi),
            baseTint.alpha
        ).tint;
    }

    const max = evaluate(0, 0, 0, 1);
    if (max.contrast < minContrast)
        return max.tint;

    let lo = baseTint.alpha;
    let hi = 1;
    for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) / 2;
        const candidate = evaluate(0, 0, 0, mid);
        if (candidate.contrast >= minContrast)
            hi = mid;
        else
            lo = mid;
    }
    return evaluate(0, 0, 0, hi).tint;
}

/**
 * Lockscreen-only adaptive acrylic tint. Keeps the original tint on dark
 * wallpapers and strengthens bright-wallpaper pills just enough to remain
 * visible. GDM's getAcrylicChipBackground() intentionally keeps using the
 * unmodified legacy tint.
 */
export function resolveAdaptiveAcrylicChipTint(color, isFocused = false) {
    const key = `adaptiveAcrylicTint|${isFocused ? 1 : 0}`;
    return getCachedForegroundPalette(_chipForegroundCache, color, key, () => {
        const baseTint = getAcrylicChipTint(color, isFocused);
        const visualState = color?.visualState ?? color;
        const isBright = visualState?.useInverse ?? visualState?.isBrightSample ?? false;
        if (!isBright)
            return baseTint;

        // Evaluate the fill itself rather than the inset edge shadow: the
        // shadow only accents the rim and must not hide a pill that is
        // effectively transparent across its center.
        const raw = extractSampleColor(color);
        const minContrast = PROMPT_PILL_VISIBILITY_APCA + (isFocused ? 6 : 0);
        return ensurePillVisibility(raw, baseTint, { minContrast });
    });
}

export function getAdaptiveAcrylicChipBackground(color, isFocused = false) {
    const tint = resolveAdaptiveAcrylicChipTint(color, isFocused);
    return `rgba(${tint.r}, ${tint.g}, ${tint.b}, ${tint.alpha.toFixed(3)})`;
}

/**
 * Lockscreen-only adaptive fill for the classic WACK pill. Returns null on
 * dark wallpapers so the stylesheet's existing translucent white pill remains
 * untouched. On bright wallpapers returns a tint that keeps the pill visible.
 */
export function resolveAdaptiveWackPillTint(color, options = {}) {
    const isFocused = Boolean(options.isFocused);
    const key = `wackFill|${isFocused ? 1 : 0}`;
    return getCachedForegroundPalette(_chipForegroundCache, color, key, () => {
        const visualState = color?.visualState ?? color;
        const isBright = visualState?.useInverse ?? visualState?.isBrightSample ?? false;
        if (!isBright)
            return null;

        const raw = extractSampleColor(color);
        const baseTint = getAcrylicChipTint(color, isFocused);
        const minContrast = PROMPT_PILL_VISIBILITY_APCA + (isFocused ? 6 : 0);
        return ensurePillVisibility(raw, baseTint, { minContrast });
    });
}

export function getAdaptiveWackPillBackground(color, options = {}) {
    const tint = resolveAdaptiveWackPillTint(color, options);
    if (!tint)
        return null;
    return `rgba(${tint.r}, ${tint.g}, ${tint.b}, ${tint.alpha.toFixed(3)})`;
}

/**
 * Foreground palette for the password pill itself (entry text, placeholder,
 * indicators, eye control). Cached per color object and visual state.
 */
export function resolveChipForegroundPalette(color, options = {}) {
    const isFocused = Boolean(options.isFocused);
    const live = Boolean(options.live);
    const vibrancyMode = options.vibrancyMode ?? color?.vibrancyMode ?? 'tonal';
    const key = `chip|${isFocused ? 1 : 0}|${live ? 1 : 0}|${vibrancyMode}`;
    return getCachedForegroundPalette(_chipForegroundCache, color, key, () => {
        const surfaces = getPromptChipSurfaces(color, { isFocused, vibrancyMode, live });
        return resolveForegroundPaletteFromBackgrounds(surfaces);
    });
}

export function getPromptEntryTextStyle(foregroundPalette, isFocused = false) {
    if (!foregroundPalette?.useDarkForeground)
        return '';
    const color = CLOCK_DARK_TEXT;
    const alpha = isFocused ? 1.0 : 0.92;
    return ` color: rgba(${color.r}, ${color.g}, ${color.b}, ${alpha.toFixed(2)}) !important;`;
}

/**
 * Foreground palette for the classic (WACK) password pill, whose surface is
 * the stylesheet's translucent light tint over the wallpaper rather than the
 * sampled tonal/acrylic chip used by Cupertino.
 */
export function resolveWackPromptForegroundPalette(color, options = {}) {
    const isFocused = Boolean(options.isFocused);
    const key = `wack|${isFocused ? 1 : 0}`;
    return getCachedForegroundPalette(_chipForegroundCache, color, key, () => {
        const raw = extractSampleColor(color);
        const adaptiveTint = resolveAdaptiveWackPillTint(color, { isFocused });
        const surface = adaptiveTint
            ? composePillSurface(raw, adaptiveTint)
            : blendOverOpaque(
                raw,
                { r: 236, g: 236, b: 236 },
                isFocused ? 0.18 : 0.12
            );
        return resolveForegroundPaletteFromBackgrounds([surface]);
    });
}

export function getPromptPlaceholderStyle(foregroundPalette) {
    if (!foregroundPalette?.useDarkForeground)
        return '';
    const color = foregroundPalette.secondary ?? CLOCK_DARK_DATE;
    return `color: rgba(${color.r}, ${color.g}, ${color.b}, 0.82) !important;`;
}

export function getPromptIndicatorStyle(foregroundPalette, role = 'icon') {
    if (!foregroundPalette?.useDarkForeground)
        return '';
    const color = foregroundPalette.secondary ?? CLOCK_DARK_DATE;
    if (role === 'badge') {
        return `color: rgba(${color.r}, ${color.g}, ${color.b}, 0.86) !important; border-color: rgba(${color.r}, ${color.g}, ${color.b}, 0.45) !important;`;
    }
    const alpha = role === 'eye' ? 0.85 : 0.88;
    return `color: rgba(${color.r}, ${color.g}, ${color.b}, ${alpha.toFixed(2)}) !important;`;
}


/**
 * Calculates adaptive white chrome alpha for Lockscreen interactive controls
 * (Cancel, Accessibility, Session selector) based on the resolved visual state.
 *
 * Fundamental invariant:
 * - The interaction chrome is ALWAYS strictly WHITE.
 * - Darker / more inverted visual backdrops -> higher/stronger white chrome alpha.
 * - Lighter / softer backdrops -> lower/subtler chrome alpha.
 * - Continuous, bounded, monotonic mapping with zero discontinuities.
 *
 * @param {object|number} visualStateOrLightness
 * @param {'base'|'hover'|'focus'|'active'} state
 * @returns {number} alpha value between 0.0 and 1.0
 */
export function getChromeAlpha(visualStateOrLightness, state = 'base') {
    let pL = 0.5;
    let noise = 0.0;

    if (typeof visualStateOrLightness === 'number') {
        pL = visualStateOrLightness <= 1.0 && visualStateOrLightness >= 0.0
            ? visualStateOrLightness
            : clamp01((visualStateOrLightness - 0.60) / 0.25);
    } else if (visualStateOrLightness) {
        const vs = visualStateOrLightness.visualState ?? visualStateOrLightness;
        pL = vs.perceptualLightness ?? vs.perceptualL ??
            (vs.luminance != null ? getPerceptualLightness(vs.luminance) : 0.5);
        noise = vs.noise ?? 0.0;
    }

    const clampedL = clamp01(pL);

    switch (state) {
        case 'hover':
            return clamp01(0.18 - 0.04 * clampedL);

        case 'focus':
            return clamp01(0.20 - 0.04 * clampedL);

        case 'active':
            return clamp01(0.28 - 0.04 * clampedL);

        case 'base':
        default: {
            let baseAlpha = 0.18 - 0.05 * clampedL;
            if (noise > 0.0) {
                baseAlpha += Math.min(0.04, noise * 2.0);
            }
            return clamp01(Math.max(0.12, Math.min(0.25, baseAlpha)));
        }
    }
}

/**
 * Calculates adaptive dim veil alpha for unfocused prompt background (Acrylic & Tonal)
 * based on APCA / perceptual lightness sensibilities.
 *
 * Sensibilities:
 * - On dark backdrops: slightly deeper dark veil (0.25 - 0.35) creates distinct unfocused depth.
 * - On bright/inverse backdrops: gentle, subtle dark veil (0.10 - 0.16) avoids muddy black blotches
 *   and maintains clean macOS-style frosted aesthetic.
 * - Monotonic mapping bounded between 0.10 and 0.35.
 *
 * @param {object|number} visualStateOrLightness
 * @returns {number} veil alpha between 0.10 and 0.35
 */
export function getPromptDimVeilAlpha(visualStateOrLightness) {
    let pL = 0.5;
    let isInverse = false;
    let noise = 0.0;

    if (typeof visualStateOrLightness === 'number') {
        pL = visualStateOrLightness <= 1.0 && visualStateOrLightness >= 0.0
            ? visualStateOrLightness
            : clamp01((visualStateOrLightness - 0.60) / 0.25);
    } else if (visualStateOrLightness) {
        const vs = visualStateOrLightness.visualState ?? visualStateOrLightness;
        pL = vs.perceptualLightness ?? vs.perceptualL ??
            (vs.luminance != null ? getPerceptualLightness(vs.luminance) : 0.5);
        isInverse = vs.useInverse ?? vs.isBrightSample ?? false;
        noise = vs.noise ?? 0.0;
    }

    const clampedL = clamp01(pL);

    let veilAlpha;
    if (isInverse) {
        // Reduced by 25%: range 0.075 - 0.1125
        veilAlpha = 0.1125 - 0.0375 * clampedL;
    } else {
        // Reduced by 50%: range 0.100 - 0.175
        veilAlpha = 0.175 - 0.075 * clampedL;
    }

    if (noise > 0.0) {
        veilAlpha += Math.min(0.02, noise * 1.0);
    }

    return clamp01(Math.max(0.075, Math.min(0.175, veilAlpha)));
}

/**
 * Calculates adaptive background styling for notification and media cards on the lockscreen.
 * Adapts opacity and hue overlay to match prompt vibrancy and prevent wash-out on bright wallpapers.
 *
 * @param {object|null} color
 * @param {boolean} [useInverse=false]
 * @returns {{style: string, isInverseClass: boolean}}
 */
export function getNotifCardBackground(color, useInverse = false, progress = 0) {
    if (!color) {
        return { style: '', isInverseClass: useInverse };
    }

    const vs = color.visualState ?? color;
    const isBrightHue = color.isBrightHue ?? vs.isBrightHue ?? false;
    const isInv = useInverse || (vs.useInverse ?? vs.isBrightSample ?? false);
    const darkened = vs.finalColor ?? color.start ?? (color.r != null ? color : null);

    const pL = vs.perceptualLightness ?? vs.perceptualL ??
        (vs.luminance != null ? getPerceptualLightness(vs.luminance) : 0.5);
    const noise = vs.noise ?? 0.0;
    const clampedL = clamp01(pL);

    // Crossfade factor: t = 1 at progress = 0 (full inverse), t = 0 at progress = 1 (inverse crossfaded out)
    const t = Math.max(0, Math.min(1, 1 - progress));

    if (isInv && isBrightHue && darkened && darkened.r != null) {
        let alpha = 0.58 + 0.12 * clampedL;
        if (noise > 0.0) {
            alpha += Math.min(0.025, noise * 1.5);
        }
        alpha = clamp01(Math.max(0.55, Math.min(0.70, alpha)));

        // Non-inverse card background in stylesheet.css is rgba(255, 255, 255, 0.1125)
        const baseR = 255, baseG = 255, baseB = 255, baseA = 0.1125;
        const curR = Math.round(baseR + (darkened.r - baseR) * t);
        const curG = Math.round(baseG + (darkened.g - baseG) * t);
        const curB = Math.round(baseB + (darkened.b - baseB) * t);
        const curA = baseA + (alpha - baseA) * t;

        return {
            style: `background-color: rgba(${curR}, ${curG}, ${curB}, ${curA.toFixed(3)}) !important;`,
            isInverseClass: false,
        };
    } else if (isInv) {
        let blendAlpha = vs.overlay?.alpha ?? vs.blendAlpha;
        if (blendAlpha == null) {
            const ratio = clamp01((clampedL - PROMPT_BRIGHT_HUE_LIGHTNESS_THRESHOLD) / (1.0 - PROMPT_BRIGHT_HUE_LIGHTNESS_THRESHOLD));
            blendAlpha = PROMPT_INVERSE_ALPHA_CEILING * ratio;
        }
        let darkAlpha = Math.max(0.04, Math.min(PROMPT_INVERSE_ALPHA_CEILING, blendAlpha));
        if (noise > 0.0) {
            darkAlpha += Math.min(0.02, noise * 1.0);
        }

        // Neutral inverse (rgba(0, 0, 0, darkAlpha)) crossfades to non-inverse
        const baseR = 255, baseG = 255, baseB = 255, baseA = 0.1125;
        const curR = Math.round(baseR + (0 - baseR) * t);
        const curG = Math.round(baseG + (0 - baseG) * t);
        const curB = Math.round(baseB + (0 - baseB) * t);
        const curA = baseA + (darkAlpha - baseA) * t;

        return {
            style: `background-color: rgba(${curR}, ${curG}, ${curB}, ${curA.toFixed(3)}) !important;`,
            isInverseClass: false,
        };
    }

    return {
        style: '',
        isInverseClass: false,
    };
}

/**
 * Calculates the exact Acrylic glass tint color string for prompt chip surfaces,
 * guaranteeing 100% mathematical parity with notification cards for both
 * hue-preserve inverse and regular neutral inverse paths.
 *
 * @param {object|null} color
 * @param {boolean} [isFocused=false]
 * @returns {string} e.g. "rgba(r, g, b, a)"
 */
export function getAcrylicChipTint(color, isFocused = false) {
    if (!color) {
        return { r: 255, g: 255, b: 255, alpha: isFocused ? 0.16 : 0.1125 };
    }

    const vs = color.visualState ?? color;
    const isBrightHue = color.isBrightHue ?? vs.isBrightHue ?? false;
    const isInv = vs.useInverse ?? vs.isBrightSample ?? false;
    const darkened = vs.finalColor ?? color.start ?? (color.r != null ? color : null);

    const pL = vs.perceptualLightness ?? vs.perceptualL ??
        (vs.luminance != null ? getPerceptualLightness(vs.luminance) : 0.5);
    const noise = vs.noise ?? 0.0;
    const clampedL = clamp01(pL);

    if (isInv && isBrightHue && darkened && darkened.r != null) {
        let alpha = 0.58 + 0.12 * clampedL;
        if (noise > 0.0)
            alpha += Math.min(0.025, noise * 1.5);
        alpha = clamp01(Math.max(0.55, Math.min(0.70, alpha)));
        if (isFocused)
            alpha = Math.min(0.75, alpha + 0.05);

        return { r: darkened.r, g: darkened.g, b: darkened.b, alpha };
    } else if (isInv) {
        let blendAlpha = vs.overlay?.alpha ?? vs.blendAlpha;
        if (blendAlpha == null) {
            const ratio = clamp01((clampedL - PROMPT_BRIGHT_HUE_LIGHTNESS_THRESHOLD) / (1.0 - PROMPT_BRIGHT_HUE_LIGHTNESS_THRESHOLD));
            blendAlpha = PROMPT_INVERSE_ALPHA_CEILING * ratio;
        }
        let darkAlpha = Math.max(0.04, Math.min(PROMPT_INVERSE_ALPHA_CEILING, blendAlpha));
        if (noise > 0.0)
            darkAlpha += Math.min(0.02, noise * 1.0);
        if (isFocused)
            darkAlpha = Math.min(PROMPT_INVERSE_ALPHA_CEILING + 0.05, darkAlpha + 0.04);

        return { r: 0, g: 0, b: 0, alpha: darkAlpha };
    }

    const baseAlpha = isFocused ? 0.16 : 0.1125;
    return { r: 255, g: 255, b: 255, alpha: baseAlpha };
}

export function getAcrylicChipBackground(color, isFocused = false) {
    const tint = getAcrylicChipTint(color, isFocused);
    return `rgba(${tint.r}, ${tint.g}, ${tint.b}, ${tint.alpha.toFixed(3)})`;
}

/**
 * Calculates the exact Acrylic glass tint color string for Cancel buttons,
 * maintaining identical hue-preserve and regular inverse behavior with state boosts.
 *
 * @param {object|null} color
 * @param {boolean} [isPressed=false]
 * @param {boolean} [isHovered=false]
 * @returns {string} e.g. "rgba(r, g, b, a)"
 */
export function getAcrylicCancelButtonBackground(color, isPressed = false, isHovered = false) {
    if (!color) {
        const baseA = isPressed ? 0.28 : (isHovered ? 0.22 : 0.14);
        return `rgba(255, 255, 255, ${baseA.toFixed(3)})`;
    }

    const vs = color.visualState ?? color;
    const isBrightHue = color.isBrightHue ?? vs.isBrightHue ?? false;
    const isInv = vs.useInverse ?? vs.isBrightSample ?? false;
    const darkened = vs.finalColor ?? color.start ?? (color.r != null ? color : null);

    const pL = vs.perceptualLightness ?? vs.perceptualL ??
        (vs.luminance != null ? getPerceptualLightness(vs.luminance) : 0.5);
    const noise = vs.noise ?? 0.0;
    const clampedL = clamp01(pL);

    const boost = isPressed ? 0.14 : (isHovered ? 0.08 : 0.0);

    if (isInv && isBrightHue && darkened && darkened.r != null) {
        let alpha = 0.58 + 0.12 * clampedL;
        if (noise > 0.0)
            alpha += Math.min(0.025, noise * 1.5);
        alpha = clamp01(Math.max(0.55, Math.min(0.70, alpha)));
        alpha = Math.min(0.85, alpha + boost);

        return `rgba(${darkened.r}, ${darkened.g}, ${darkened.b}, ${alpha.toFixed(3)})`;
    } else if (isInv) {
        let blendAlpha = vs.overlay?.alpha ?? vs.blendAlpha;
        if (blendAlpha == null) {
            const ratio = clamp01((clampedL - PROMPT_BRIGHT_HUE_LIGHTNESS_THRESHOLD) / (1.0 - PROMPT_BRIGHT_HUE_LIGHTNESS_THRESHOLD));
            blendAlpha = PROMPT_INVERSE_ALPHA_CEILING * ratio;
        }
        let darkAlpha = Math.max(0.04, Math.min(PROMPT_INVERSE_ALPHA_CEILING, blendAlpha));
        if (noise > 0.0)
            darkAlpha += Math.min(0.02, noise * 1.0);
        darkAlpha = Math.min(0.60, darkAlpha + boost);

        return `rgba(0, 0, 0, ${darkAlpha.toFixed(3)})`;
    }

    const baseA = isPressed ? 0.28 : (isHovered ? 0.22 : 0.14);
    return `rgba(255, 255, 255, ${baseA.toFixed(3)})`;
}


