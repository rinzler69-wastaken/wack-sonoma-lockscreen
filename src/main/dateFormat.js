// Pure date/time formatting helpers shared by the lockscreen clock and prefs
// preview. Do not import Clutter/St/Shell/GnomeDesktop here.
import GLib from 'gi://GLib';

export function normalizeLocaleTag(rawLocale) {
    if (!rawLocale || typeof rawLocale !== 'string')
        return undefined;

    const trimmed = rawLocale.trim();
    if (!trimmed || trimmed === 'C' || trimmed === 'POSIX')
        return undefined;

    const tag = trimmed.split('.')[0].replace('_', '-');
    try {
        const supported = Intl.DateTimeFormat.supportedLocalesOf([tag]);
        return supported.length > 0 ? supported[0] : undefined;
    } catch {
        return undefined;
    }
}

export function resolveLocaleTag(explicitLocale = null) {
    return normalizeLocaleTag(explicitLocale) ??
        normalizeLocaleTag(GLib.getenv('LC_TIME')) ??
        normalizeLocaleTag(GLib.getenv('LANG')) ??
        undefined;
}

export function resolveClockFormat(clockFormatOverride, systemClockFormat = '24h') {
    if (clockFormatOverride === '12h' || clockFormatOverride === '24h')
        return clockFormatOverride;
    return systemClockFormat === '12h' ? '12h' : '24h';
}

export function formatClockTime(date = new Date(), clockFormat = '24h') {
    const hours = date.getHours();
    const minutes = String(date.getMinutes()).padStart(2, '0');
    if (clockFormat === '12h') {
        const hour12 = hours % 12 || 12;
        return `${hour12}:${minutes}`;
    }
    return `${String(hours).padStart(2, '0')}:${minutes}`;
}

export function getPrettyDate(style = 'full', explicitLocale = null, date = new Date()) {
    const targetLocale = resolveLocaleTag(explicitLocale);
    const targetDate = date instanceof Date ? date : new Date(date);

    if (style === 'short') {
        const dtf = new Intl.DateTimeFormat(targetLocale, {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
        });
        return dtf.format(targetDate);
    }

    // Full style: verbose date presentation (e.g. "Wednesday, September 16" /
    // "Mittwoch, 16. September").
    const dtf = new Intl.DateTimeFormat(targetLocale, {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
    });
    const parts = dtf.formatToParts(targetDate);
    let result = '';
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        result += part.value;
        if (part.type === 'weekday') {
            const next = parts[i + 1];
            if (next && next.type === 'literal' && !next.value.includes(',') && !next.value.includes('،') && !next.value.includes('、'))
                result += ',';
        }
    }
    return result;
}
