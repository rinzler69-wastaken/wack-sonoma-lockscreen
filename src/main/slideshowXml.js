// Pure GNOME background slideshow XML parser. Shared by runtime wallpaper
// sampling and the preferences preview without pulling in shell-only modules.

/**
 * Parses a GNOME background XML slideshow and returns the active slide file path and transition metadata for the current time.
 * @param {string} xmlText The raw XML content of the slideshow
 * @param {number} [colorScheme] Optional color scheme enum (1=dark) for fallback
 * @param {number} [nowMs] Optional current epoch milliseconds (for tests/preview)
 * @returns {{filePath: string, isTransition: boolean, from: string, to: string, progress: number, duration: number, remainingDuration: number, totalCycleDuration: number}|null}
 */
export function resolveSlideshowXmlContent(xmlText, colorScheme = 0, nowMs = Date.now()) {
    if (!xmlText)
        return null;

    const yearMatch = xmlText.match(/<year>\s*(\d+)\s*<\/year>/);
    const monthMatch = xmlText.match(/<month>\s*(\d+)\s*<\/month>/);
    const dayMatch = xmlText.match(/<day>\s*(\d+)\s*<\/day>/);
    const hourMatch = xmlText.match(/<hour>\s*(\d+)\s*<\/hour>/);
    const minuteMatch = xmlText.match(/<minute>\s*(\d+)\s*<\/minute>/);
    const secondMatch = xmlText.match(/<second>\s*(\d+)\s*<\/second>/);

    const hasStartTime = yearMatch && monthMatch && dayMatch;
    if (!hasStartTime)
        return null;

    const year = parseInt(yearMatch[1], 10);
    const month = parseInt(monthMatch[1], 10) - 1;
    const day = parseInt(dayMatch[1], 10);
    const hour = hourMatch ? parseInt(hourMatch[1], 10) : 0;
    const minute = minuteMatch ? parseInt(minuteMatch[1], 10) : 0;
    const second = secondMatch ? parseInt(secondMatch[1], 10) : 0;

    const startDate = new Date(year, month, day, hour, minute, second);
    const startMs = startDate.getTime();
    const elapsedSeconds = Math.max(0, Math.floor((nowMs - startMs) / 1000));

    const items = [];
    const blockRegex = /<(static|transition)[^>]*>([\s\S]*?)<\/\1>/g;
    let match;
    while ((match = blockRegex.exec(xmlText)) !== null) {
        const type = match[1];
        const inner = match[2];
        const durationMatch = inner.match(/<duration>\s*([\d.]+)\s*<\/duration>/);
        const duration = durationMatch ? parseFloat(durationMatch[1]) : 0;

        if (type === 'static') {
            const fileMatch = inner.match(/<file>\s*([^<]+)\s*<\/file>/);
            if (fileMatch) {
                items.push({
                    type: 'static',
                    duration,
                    file: fileMatch[1].trim(),
                });
            }
        } else if (type === 'transition') {
            const fromMatch = inner.match(/<from>\s*([^<]+)\s*<\/from>/);
            const toMatch = inner.match(/<to>\s*([^<]+)\s*<\/to>/);
            if (fromMatch && toMatch) {
                items.push({
                    type: 'transition',
                    duration,
                    from: fromMatch[1].trim(),
                    to: toMatch[1].trim(),
                });
            }
        }
    }

    if (items.length === 0)
        return null;

    let totalCycleDuration = 0;
    for (const item of items)
        totalCycleDuration += item.duration;

    if (totalCycleDuration > 0) {
        const position = elapsedSeconds % totalCycleDuration;
        let accumulated = 0;
        for (const item of items) {
            if (position >= accumulated && position < accumulated + item.duration) {
                const elapsedInItem = position - accumulated;
                const remainingDuration = Math.max(0, item.duration - elapsedInItem);
                if (item.type === 'static') {
                    return {
                        filePath: item.file,
                        isTransition: false,
                        from: item.file,
                        to: item.file,
                        progress: 0.0,
                        duration: item.duration,
                        remainingDuration,
                        totalCycleDuration,
                    };
                } else {
                    const rawProgress = item.duration > 0 ? elapsedInItem / item.duration : 0;
                    const progress = Math.max(0.0, Math.min(1.0, rawProgress));
                    return {
                        filePath: progress < 0.5 ? item.from : item.to,
                        isTransition: true,
                        from: item.from,
                        to: item.to,
                        progress,
                        duration: item.duration,
                        remainingDuration,
                        totalCycleDuration,
                    };
                }
            }
            accumulated += item.duration;
        }
    }

    const files = [];
    for (const item of items) {
        if (item.file)
            files.push(item.file);
        else if (item.from)
            files.push(item.from);
    }
    if (files.length > 0) {
        const isDark = colorScheme === 1;
        const fallbackPath = isDark ? files[files.length - 1] : files[0];
        return {
            filePath: fallbackPath,
            isTransition: false,
            from: fallbackPath,
            to: fallbackPath,
            progress: 0.0,
            duration: 0,
            remainingDuration: 0,
            totalCycleDuration: 0,
        };
    }

    return null;
}

/**
 * Seconds until the displayed slide should change. Transitions flip at
 * midpoint; static slides flip at their end. Mirrors WallpaperManager.
 */
export function getSlideshowNextChangeSeconds(resolved) {
    if (!resolved)
        return null;

    if (resolved.isTransition && resolved.duration > 0 && resolved.progress < 0.5)
        return Math.max(0, (0.5 - resolved.progress) * resolved.duration);

    if (resolved.remainingDuration > 0)
        return resolved.remainingDuration;

    return null;
}
