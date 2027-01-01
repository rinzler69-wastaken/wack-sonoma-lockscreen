// Keep this module free of shell/GI imports: prefs.js loads it too.
export const CLOCK_WEIGHT_OPTIONS = [
    { value: 'light', label: 'Light', weight: 300 },
    { value: 'regular', label: 'Regular', weight: 400 },
    { value: 'medium', label: 'Medium', weight: 500 },
    { value: 'semibold', label: 'Semibold', weight: 600 },
    { value: 'bold', label: 'Bold', weight: 700 },
    { value: 'heavy', label: 'Heavy', weight: 800 },
];

export const CLOCK_WEIGHTS = Object.freeze(
    Object.fromEntries(CLOCK_WEIGHT_OPTIONS.map(({ value, weight }) => [value, weight]))
);

export function getClockWeight(weightKey) {
    return CLOCK_WEIGHTS[weightKey] ?? null;
}

export function getClockWeightIndex(weightKey) {
    const index = CLOCK_WEIGHT_OPTIONS.findIndex(({ value }) => value === weightKey);
    return index >= 0 ? index : CLOCK_WEIGHT_OPTIONS.findIndex(({ value }) => value === 'semibold');
}
