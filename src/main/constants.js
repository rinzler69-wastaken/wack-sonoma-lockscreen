import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import Clutter from 'gi://Clutter';
import { normalizeLocaleTag, getPrettyDate as formatPrettyDate } from './dateFormat.js';
import { resolveSlideshowXmlContent } from './slideshowXml.js';

export { normalizeLocaleTag, resolveSlideshowXmlContent };

let _cachedWallClock = null;

export const HINT_TIMEOUT = 4; // Seconds before the "swipe to unlock" hint appears
export const CROSSFADE_TIME = 500; // Animation duration for transitions

// Visual positioning constants
export const DATETIME_TOP_FRACTION = 0.09; // Date/Time offset from the top (percentage of screen height)
export const HINT_VERTICAL_FRACTION = 0.875; // Hint offset from the top
export const HINT_NOTIF_MARGIN = 16; // Minimum vertical gap between hint and notifications
export const FADE_OUT_SCALE = 0.3; // Scale factor when the clock shrinks during unlock transition

// Date label height/gap from the clock
export const DATE_LABEL_HEIGHT = 25;
export const TIME_LABEL_HEIGHT_FALLBACK = 128; // Fallback natural height for the time label in logical px

// Background blur settings when entering the password prompt
export const PROMPT_BLUR_RADIUS = 65;
export const PROMPT_BLUR_BRIGHTNESS = 1.0;
export const BACKGROUND_BLURRING_BRIGHTNESS = 0.85;

// Cancel button sampling constants (for lockscreen)
export const CANCEL_BUTTON_HOVER_OVERLAY_ALPHA = 0.12;
export const CANCEL_BUTTON_ACTIVE_OVERLAY_ALPHA = 0.24;
export const CANCEL_BUTTON_WIDTH = 34; // px
export const CANCEL_BUTTON_HEIGHT = 34; // px
export const CANCEL_BUTTON_X_OFFSET = 0; // px
export const CANCEL_BUTTON_Y_OFFSET = 0; // px

// Avatar button sampling constants (for lockscreen)
export const AVATAR_BUTTON_WIDTH = 56; // px
export const AVATAR_BUTTON_HEIGHT = 56; // px
export const AVATAR_BUTTON_X_OFFSET = 0; // px
export const AVATAR_BUTTON_Y_OFFSET = 0; // px

// Accessibility button sampling constants (for lockscreen)
export const A11Y_BUTTON_WIDTH = 34; // px
export const A11Y_BUTTON_HEIGHT = 34; // px
export const A11Y_BUTTON_X_OFFSET = 0; // px
export const A11Y_BUTTON_Y_OFFSET = 0; // px

// Desktop Environment / Session select button sampling constants (for lockscreen)
export const SESSION_BUTTON_WIDTH = 34; // px
export const SESSION_BUTTON_HEIGHT = 34; // px
export const SESSION_BUTTON_X_OFFSET = 0; // px
export const SESSION_BUTTON_Y_OFFSET = 0; // px


// Individual notification card blur settings
export const NOTIF_BLUR_RADIUS = 65;
export const NOTIF_BLUR_BRIGHTNESS = 1.0;
export const NOTIF_BLUR_NAME = 'wack-notif-blur';
export const NOTIF_CARD_RADIUS = 12;

// Cupertino mode prompt positioning
export const CUPERTINO_PROMPT_VERTICAL_FRACTION = 0.9575; // Prompt center Y as fraction of screen height
export const CUPERTINO_CHIP_VERTICAL_FRACTION = 0.9025; // Prompt chip actual center Y as fraction of screen height (offset lower than stack)
export { CUPERTINO_PROMPT_WHITE_BLEND_ALPHA } from './colorUtils.js';

// UI limits
export const MAX_VISIBLE_CARDS = 3; // Maximum number of notification cards to show simultaneously

// Cupertino unlock transition timings
export const CUPERTINO_UNLOCK_PANEL_FADE = 0;  // ms — panel fades out before the override fires
export const CUPERTINO_UNLOCK_TSO_DELAY = 0;   // ms — wait after panel fade before session mode override + slide-in
export const CUPERTINO_UNLOCK_FADE_DURATION = 400; // ms — duration of the actors fade-out + panel slide-in

// Crossfade speed presets (ms) for the unlock transition
export const CROSSFADE_SPEED_SLOW = 400;
export const CROSSFADE_SPEED_FAST = 300;

export function getPrettyDate(style = 'full', wallClock = null, explicitLocale = null) {
    const targetLocale = normalizeLocaleTag(explicitLocale) ??
        normalizeLocaleTag(GLib.getenv('LC_TIME')) ??
        normalizeLocaleTag(GLib.getenv('LANG')) ??
        undefined;

    if (style === 'short') {
        const clock = wallClock ?? (_cachedWallClock ??= new GnomeDesktop.WallClock({ time_only: false }));
        if (clock) {
            const now = GLib.DateTime.new_now_local();
            const full = clock.string_for_datetime(now, 0, true, true, false);
            // In GnomeDesktop.WallClock, the date part is separated from time by an en-space (\u2002)
            const datePart = full ? full.split('\u2002')[0].trim() : '';
            if (datePart)
                return datePart;
        }
    }

    return formatPrettyDate(style, explicitLocale, new Date());
}

/**
 * Centrally manages the horizontal centering constraint for clock labels.
 * @param {Clutter.Actor} label Clock label actor
 * @param {Clutter.Actor} wrapper Parent/source wrapper actor
 */
export function centerClockLabel(label, wrapper) {
    if (!label || !wrapper) return;
    const constraintName = 'wack-clock-center-x';
    const oldConstraint = label.get_constraint(constraintName);
    if (oldConstraint) {
        label.remove_constraint(constraintName);
    }
    label.add_constraint(new Clutter.AlignConstraint({
        name: constraintName,
        source: wrapper,
        align_axis: Clutter.AlignAxis.X_AXIS,
        factor: 0.5,
    }));
}


