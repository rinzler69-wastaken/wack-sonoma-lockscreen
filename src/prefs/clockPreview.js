// Preferences-side preview helpers. Keep this module free of Clutter/St/Shell:
// it is imported by prefs.js, which runs outside GNOME Shell's JS environment.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import { getClockTintColor } from '../main/colorUtils.js';
import {
    resolveSlideshowXmlContent,
    getSlideshowNextChangeSeconds,
} from '../main/slideshowXml.js';

export const PREVIEW_WIDTH = 480;
export const PREVIEW_HEIGHT = 270;
export const PREVIEW_CARD_HEIGHT = 270;

function loadContentsText(filePath) {
    return new Promise((resolve) => {
        const file = Gio.File.new_for_path(filePath);
        file.load_contents_async(null, (obj, res) => {
            try {
                const [success, contents] = file.load_contents_finish(res);
                if (success && contents) {
                    resolve(new TextDecoder('utf-8').decode(contents));
                    return;
                }
            } catch (_) {
                // Fall through to null.
            }
            resolve(null);
        });
    });
}

function normalizeSlideFilePath(slidePath, xmlPath) {
    if (!slidePath)
        return null;

    if (slidePath.startsWith('file://')) {
        try {
            return Gio.File.new_for_uri(slidePath).get_path();
        } catch (_) {
            return slidePath;
        }
    }
    if (slidePath.startsWith('/'))
        return slidePath;

    const relative = GLib.build_filenamev([GLib.path_get_dirname(xmlPath), slidePath]);
    if (Gio.File.new_for_path(relative).query_exists(null))
        return relative;
    return slidePath;
}

async function resolveSlideshowFile(xmlPath, colorScheme, nowMs) {
    const xmlText = await loadContentsText(xmlPath);
    if (!xmlText)
        return null;

    const resolved = resolveSlideshowXmlContent(xmlText, colorScheme, nowMs);
    if (!resolved || !resolved.filePath)
        return null;

    const filePath = normalizeSlideFilePath(resolved.filePath, xmlPath);
    if (!filePath || !Gio.File.new_for_path(filePath).query_exists(null))
        return null;

    return {
        filePath,
        slideshow: resolved,
        nextChangeSec: getSlideshowNextChangeSeconds(resolved),
    };
}

function uriToPath(uri) {
    if (!uri)
        return null;
    if (uri.startsWith('/'))
        return uri;
    if (uri.startsWith('file://')) {
        try {
            return Gio.File.new_for_uri(uri).get_path();
        } catch (_) {
            return null;
        }
    }
    try {
        return Gio.File.new_for_uri(uri).get_path();
    } catch (_) {
        return null;
    }
}

async function resolveWallpaperFile(filePath, colorScheme, nowMs) {
    if (!filePath)
        return null;

    const isXml = filePath.toLowerCase().endsWith('.xml');
    if (isXml) {
        const slide = await resolveSlideshowFile(filePath, colorScheme, nowMs);
        if (!slide)
            return null;
        return {
            filePath: slide.filePath,
            isXml: true,
            slideshow: slide.slideshow,
            nextChangeSec: slide.nextChangeSec,
        };
    }

    return {
        filePath,
        isXml: false,
        slideshow: null,
        nextChangeSec: null,
    };
}

export function parseBackgroundColor(colorString) {
    if (!colorString)
        return { r: 0, g: 0, b: 0 };

    const cleaned = String(colorString).replace('#', '');
    if (cleaned.length === 12) {
        // GSettings stores colours as #rrrrggggbbbb.
        return {
            r: parseInt(cleaned.slice(0, 4), 16) >> 8,
            g: parseInt(cleaned.slice(4, 8), 16) >> 8,
            b: parseInt(cleaned.slice(8, 12), 16) >> 8,
        };
    }
    if (cleaned.length === 6) {
        return {
            r: parseInt(cleaned.slice(0, 2), 16) || 0,
            g: parseInt(cleaned.slice(2, 4), 16) || 0,
            b: parseInt(cleaned.slice(4, 6), 16) || 0,
        };
    }
    if (cleaned.length === 3) {
        return {
            r: parseInt(cleaned[0] + cleaned[0], 16) || 0,
            g: parseInt(cleaned[1] + cleaned[1], 16) || 0,
            b: parseInt(cleaned[2] + cleaned[2], 16) || 0,
        };
    }
    return { r: 0, g: 0, b: 0 };
}

export function createSolidPreviewPixbuf(source, width = PREVIEW_WIDTH, height = PREVIEW_HEIGHT) {
    const primary = parseBackgroundColor(source?.primaryColor);
    const secondary = parseBackgroundColor(source?.secondaryColor);
    const shadingType = source?.shadingType ?? 0;
    const channels = 4;
    const bytes = new Uint8Array(width * height * channels);

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let t = 0;
            if (shadingType === 1)
                t = height > 1 ? y / (height - 1) : 0;
            else if (shadingType === 2)
                t = width > 1 ? x / (width - 1) : 0;

            const off = (y * width + x) * channels;
            bytes[off] = Math.round(primary.r + (secondary.r - primary.r) * t);
            bytes[off + 1] = Math.round(primary.g + (secondary.g - primary.g) * t);
            bytes[off + 2] = Math.round(primary.b + (secondary.b - primary.b) * t);
            bytes[off + 3] = 255;
        }
    }

    return GdkPixbuf.Pixbuf.new_from_bytes(
        GLib.Bytes.new(bytes),
        GdkPixbuf.Colorspace.RGB,
        true,
        8,
        width,
        height,
        width * channels
    );
}

/**
 * Resolve the wallpaper that the lockscreen would actually show right now:
 * custom lockscreen wallpaper first, otherwise the desktop wallpaper. XML
 * slideshows resolve to the currently active slide.
 */
export async function resolvePreviewWallpaperSource({
    extensionSettings = null,
    backgroundSettings = null,
    interfaceSettings = null,
    monitorConnector = null,
    nowMs = Date.now(),
} = {}) {
    const colorScheme = interfaceSettings ? interfaceSettings.get_enum('color-scheme') : 0;

    if (extensionSettings) {
        const enabled = extensionSettings.get_boolean('lockscreen-wallpaper-enable');
        if (enabled) {
            const perMonitor = extensionSettings.get_value('lockscreen-wallpaper-monitors').deepUnpack();
            let customPath = monitorConnector ? perMonitor?.[monitorConnector] : '';
            if (!customPath)
                customPath = extensionSettings.get_string('lockscreen-wallpaper-path');

            if (customPath && Gio.File.new_for_path(customPath).query_exists(null)) {
                const resolved = await resolveWallpaperFile(customPath, colorScheme, nowMs);
                const usable = resolved && (resolved.isXml || await getPixbufFileInfo(resolved.filePath));
                if (usable) {
                    return {
                        source: 'custom',
                        colorScheme,
                        ...resolved,
                    };
                }
            }
        }
    }

    if (!backgroundSettings)
        return null;

    const pictureOptions = backgroundSettings.get_string('picture-options') || 'zoom';
    if (pictureOptions === 'none') {
        return {
            source: 'desktop-color',
            colorScheme,
            filePath: null,
            isXml: false,
            slideshow: null,
            nextChangeSec: null,
            isColor: true,
            primaryColor: backgroundSettings.get_string('primary-color'),
            secondaryColor: backgroundSettings.get_string('secondary-color'),
            shadingType: backgroundSettings.get_enum('color-shading-type') ?? 0,
        };
    }

    const pictureUri = backgroundSettings.get_string(
        colorScheme === 1 ? 'picture-uri-dark' : 'picture-uri'
    );
    const desktopPath = uriToPath(pictureUri);
    if (!desktopPath || !Gio.File.new_for_path(desktopPath).query_exists(null))
        return null;

    const resolved = await resolveWallpaperFile(desktopPath, colorScheme, nowMs);
    if (!resolved)
        return null;

    return {
        source: 'desktop',
        colorScheme,
        ...resolved,
    };
}

/**
 * Computes the center cover crop used by the 16:9 full-screen preview. Wide
 * images crop horizontally at the centre; taller images crop vertically at the
 * centre, matching the lockscreen's cover/center wallpaper rendering.
 */
export function getCoverCropRect(srcWidth, srcHeight, targetWidth = PREVIEW_WIDTH, targetHeight = PREVIEW_HEIGHT) {
    if (!(srcWidth > 0 && srcHeight > 0 && targetWidth > 0 && targetHeight > 0))
        return { x: 0, y: 0, width: targetWidth, height: targetHeight };

    const srcAspect = srcWidth / srcHeight;
    const targetAspect = targetWidth / targetHeight;

    if (srcAspect > targetAspect) {
        const width = Math.round(srcHeight * targetAspect);
        return {
            x: Math.round((srcWidth - width) / 2),
            y: 0,
            width,
            height: srcHeight,
        };
    }

    const height = Math.round(srcWidth / targetAspect);
    return {
        x: 0,
        y: Math.round((srcHeight - height) / 2),
        width: srcWidth,
        height,
    };
}

export function getCoverScalePlan(srcWidth, srcHeight, targetWidth = PREVIEW_WIDTH, targetHeight = PREVIEW_HEIGHT) {
    if (!(srcWidth > 0 && srcHeight > 0 && targetWidth > 0 && targetHeight > 0)) {
        return {
            scaledWidth: targetWidth,
            scaledHeight: targetHeight,
            cropX: 0,
            cropY: 0,
            cropWidth: targetWidth,
            cropHeight: targetHeight,
        };
    }

    const srcAspect = srcWidth / srcHeight;
    const targetAspect = targetWidth / targetHeight;

    if (srcAspect > targetAspect) {
        const scaledHeight = targetHeight;
        const scaledWidth = Math.max(targetWidth, Math.round(srcWidth * targetHeight / srcHeight));
        return {
            scaledWidth,
            scaledHeight,
            cropX: Math.floor((scaledWidth - targetWidth) / 2),
            cropY: 0,
            cropWidth: targetWidth,
            cropHeight: targetHeight,
        };
    }

    const scaledWidth = targetWidth;
    const scaledHeight = Math.max(targetHeight, Math.round(srcHeight * targetWidth / srcWidth));
    return {
        scaledWidth,
        scaledHeight,
        cropX: 0,
        cropY: Math.floor((scaledHeight - targetHeight) / 2),
        cropWidth: targetWidth,
        cropHeight: targetHeight,
    };
}

function getPixbufFileInfo(filePath) {
    return new Promise((resolve) => {
        GdkPixbuf.Pixbuf.get_file_info_async(filePath, null, (source, result) => {
            try {
                const [, width, height] = GdkPixbuf.Pixbuf.get_file_info_finish(result);
                resolve(width > 0 && height > 0 ? { width, height } : null);
            } catch (_) {
                resolve(null);
            }
        });
    });
}

function loadStreamAtScale(filePath, width, height, preserveAspectRatio = false) {
    return new Promise((resolve, reject) => {
        const file = Gio.File.new_for_path(filePath);
        file.read_async(GLib.PRIORITY_DEFAULT, null, (fileObj, readRes) => {
            let stream = null;
            try {
                stream = file.read_finish(readRes);
            } catch (e) {
                reject(e);
                return;
            }

            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
                stream,
                width,
                height,
                preserveAspectRatio,
                null,
                (streamObj, pixRes) => {
                    try {
                        const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(pixRes);
                        try {
                            stream.close(null);
                        } catch (_) {
                            // Ignore close errors.
                        }
                        resolve(pixbuf);
                    } catch (e) {
                        try {
                            stream.close(null);
                        } catch (_) {
                            // Ignore close errors.
                        }
                        reject(e);
                    }
                }
            );
        });
    });
}

/**
 * Load the exact visible full-screen crop (cover, centred horizontally and
 * vertically) of a wallpaper file.
 */
export async function loadPreviewPixbuf(filePath, targetWidth = PREVIEW_WIDTH, targetHeight = PREVIEW_HEIGHT) {
    const info = await getPixbufFileInfo(filePath);
    if (!info)
        return loadStreamAtScale(filePath, targetWidth, targetHeight, false);

    const plan = getCoverScalePlan(info.width, info.height, targetWidth, targetHeight);
    const pixbuf = await loadStreamAtScale(filePath, plan.scaledWidth, plan.scaledHeight, false);

    const pbWidth = pixbuf.get_width();
    const pbHeight = pixbuf.get_height();
    const cropX = Math.max(0, Math.min(pbWidth - plan.cropWidth, plan.cropX));
    const cropY = Math.max(0, Math.min(pbHeight - plan.cropHeight, plan.cropY));

    if (pbWidth === plan.cropWidth && pbHeight === plan.cropHeight && cropX === 0 && cropY === 0)
        return pixbuf;

    const usableW = Math.max(1, Math.min(plan.cropWidth, pbWidth - cropX));
    const usableH = Math.max(1, Math.min(plan.cropHeight, pbHeight - cropY));
    if (usableW === targetWidth && usableH === targetHeight)
        return pixbuf.new_subpixbuf(cropX, cropY, usableW, usableH);

    const cropped = pixbuf.new_subpixbuf(cropX, cropY, usableW, usableH);
    return cropped.scale_simple(targetWidth, targetHeight, GdkPixbuf.InterpType.BILINEAR);
}

export function samplePixbufAverageColor(pixbuf) {
    if (!pixbuf)
        return { r: 40, g: 40, b: 40 };

    const width = pixbuf.get_width();
    const height = pixbuf.get_height();
    const channels = pixbuf.get_n_channels();
    const stride = pixbuf.get_rowstride();
    const pixels = pixbuf.get_pixels();

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let weight = 0;

    for (let y = 0; y < height; y++) {
        const row = y * stride;
        for (let x = 0; x < width; x++) {
            const off = row + x * channels;
            const alpha = channels === 4 ? pixels[off + 3] / 255 : 1;
            if (alpha <= 0)
                continue;
            sumR += pixels[off] * alpha;
            sumG += pixels[off + 1] * alpha;
            sumB += pixels[off + 2] * alpha;
            weight += alpha;
        }
    }

    if (weight <= 0)
        return { r: 40, g: 40, b: 40 };

    return {
        r: Math.round(sumR / weight),
        g: Math.round(sumG / weight),
        b: Math.round(sumB / weight),
    };
}

/**
 * Average color of the upper-centre region behind the clock/date, mirroring
 * the runtime clock-region sampler (x 25-75%, y 5-35%).
 */
export function samplePixbufClockColor(pixbuf) {
    if (!pixbuf)
        return { r: 40, g: 40, b: 40 };

    const width = pixbuf.get_width();
    const height = pixbuf.get_height();
    const channels = pixbuf.get_n_channels();
    const stride = pixbuf.get_rowstride();
    const pixels = pixbuf.get_pixels();

    const xStart = Math.max(0, Math.min(width - 1, Math.floor(width * 0.25)));
    const xEnd = Math.max(xStart + 1, Math.min(width, Math.ceil(width * 0.75)));
    const yStart = Math.max(0, Math.min(height - 1, Math.floor(height * 0.05)));
    const yEnd = Math.max(yStart + 1, Math.min(height, Math.ceil(height * 0.35)));

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let weight = 0;

    for (let y = yStart; y < yEnd; y++) {
        const row = y * stride;
        for (let x = xStart; x < xEnd; x++) {
            const off = row + x * channels;
            const alpha = channels === 4 ? pixels[off + 3] / 255 : 1;
            if (alpha <= 0)
                continue;
            sumR += pixels[off] * alpha;
            sumG += pixels[off + 1] * alpha;
            sumB += pixels[off + 2] * alpha;
            weight += alpha;
        }
    }

    if (weight <= 0)
        return { r: 40, g: 40, b: 40 };

    return {
        r: Math.round(sumR / weight),
        g: Math.round(sumG / weight),
        b: Math.round(sumB / weight),
    };
}

export function samplePreviewTint(pixbuf) {
    if (!pixbuf)
        return null;
    return getClockTintColor(samplePixbufAverageColor(pixbuf));
}

export function getPreviewClockTint(pixbuf) {
    return samplePreviewTint(pixbuf);
}
