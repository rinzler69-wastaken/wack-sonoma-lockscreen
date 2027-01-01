import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Gettext from 'gettext';

import { HINT_TIMEOUT, CROSSFADE_TIME, getPrettyDate } from './constants.js';
import { getClockWeight } from './clockWeights.js';
import { VERTICAL_BOX, getClutterBackend } from './mainUtils.js';
import {
    resolveClockForegroundPalette,
    resolveBackdropForegroundPalette,
    getHintTextStyle,
} from './colorUtils.js';
import { createKawaseBlurEffect } from './kawaseBlurEffect.js';

const shellGettext = Gettext.domain('gnome-shell').gettext.bind(Gettext.domain('gnome-shell'));

/**
 * WackClock handles the custom clock widget for the lock screen.
 * It manages the time, date, and the interaction hint (e.g., "Swipe up to unlock").
 */
export const WackClock = GObject.registerClass(
    class WackClock extends St.BoxLayout {
        _init() {
            super._init({
                style_class: 'unlock-dialog-clock',
                ...VERTICAL_BOX,
                y_align: Clutter.ActorAlign.CENTER,
            });

            // Initialize UI components for the clock
            this._dateOutput = new St.Label({
                style_class: 'wack-date',
                x_align: Clutter.ActorAlign.CENTER,
            });
            this._dateOutput.connectObject('destroy', () => {
                this._dateBlurEffect = null;
            }, this);

            this._time = new St.Label({
                style_class: 'unlock-dialog-clock-time wack-time',
                x_align: Clutter.ActorAlign.CENTER,
            });
            this._time.connectObject('destroy', () => {
                this._timeBlurEffect = null;
            }, this);

            this._timeBlurEffect = null;
            this._dateBlurEffect = null;
            this._blurEnabled = true;
            this._blurLive = false;
            this._destroyed = false;

            this._hint = new St.Label({
                style_class: 'unlock-dialog-clock-hint',
                x_align: Clutter.ActorAlign.CENTER,
                opacity: 0,
                visible: true,
            });

            this.add_child(this._dateOutput);
            this.add_child(this._time);

            // Setup the wall clock to update every minute
            this._wallClock = new GnomeDesktop.WallClock({ time_only: true });
            this._wallClock.connectObject('notify::clock',
                this._updateTime.bind(this), this);

            // 12h/24h preference — may be overridden externally via setClockFormat()
            this._clockFormatOverride = null;
            this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
            this._interfaceSettings.connectObject(
                'changed::clock-format', () => this._updateTime(), this);

            // Update the hint based on whether the device is in touch mode
            const backend = getClutterBackend(this);
            this._seat = backend.get_default_seat();
            this._seat.connectObject('notify::touch-mode',
                this._updateHint.bind(this), this);

            // Handle power save mode changes to prevent flicker
            this._monitorManager = global.backend.get_monitor_manager();
            this._monitorManager.connectObject('power-save-mode-changed',
                () => (this._hint.opacity = 0), this);

            // Show the hint only after a period of user inactivity
            this._idleMonitor = global.backend.get_core_idle_monitor();
            this._idleWatchId = this._idleMonitor.add_idle_watch(HINT_TIMEOUT * 1000, () => {
                if (!this._destroyed && this._hint && this._hint.get_stage())
                    this._hint.ease({ opacity: 255, duration: CROSSFADE_TIME });
            });

            // Periodically refresh the date string
            this._dateTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60,
                () => {
                    if (this._destroyed)
                        return GLib.SOURCE_CONTINUE;
                    this._updateDate();
                    return GLib.SOURCE_CONTINUE;
                });

            this._dateStyle = 'full';

            this._updateTime();
            this._updateDate();
            this._updateHint();
        }

        /**
         * Override the 12h/24h format independently of the system gsettings.
         * Pass null to revert to the system setting.
         * @param {'12h'|'24h'|null} format
         */
        setClockFormat(format) {
            this._clockFormatOverride = format;
            this._updateTime();
        }

        /**
         * Set the date style ('short' or 'full').
         * @param {'short'|'full'} style
         */
        setDateStyle(style) {
            if (this._dateStyle === style)
                return;
            this._dateStyle = style ?? 'full';
            this._updateDate();
        }

        /**
         * Set the locale override for date formatting.
         * Pass null or undefined to follow the system/environment default.
         * @param {string|null} locale
         */
        setLocale(locale) {
            if (this._locale === locale)
                return;
            this._locale = locale ?? null;
            this._updateDate();
            this._updateHint();
        }

        _updateTime() {
            const clockFormat = this._clockFormatOverride
                ?? this._interfaceSettings.get_string('clock-format');

            const now = GLib.DateTime.new_now_local();

            if (clockFormat === '12h') {
                // %-I strips leading zero on hour (Linux only)
                this._time.text = now.format('%-I:%M');
            } else {
                this._time.text = now.format('%H:%M');
            }
            if (this._timeBlurEffect)
                this._timeBlurEffect.invalidate();
        }

        _updateDate() {
            this._dateOutput.text = getPrettyDate(this._dateStyle, this._wallClock, this._locale);
            if (this._dateBlurEffect)
                this._dateBlurEffect.invalidate();
        }

        /**
         * Compatibility with GNOME 51's UnlockDialog._selectAuthMechanism(),
         * which calls this on the dialog clock whenever auth mechanisms change.
         * WACK keeps its own hint text, so only accept the notification.
         * @param {string|null} _hint
         */
        selectAuthHint(_hint) {}

        /**
         * Standardizes the unlock hint text for desktop and touch devices.
         */
        _updateHint() {
            this._hint.text = this._seat.touch_mode
                ? shellGettext('Swipe up to unlock')
                : shellGettext('Click or press a key to unlock');
        }

        /**
         * Gets the relative luminance of the clock's current base text color.
         * @returns {number}
         */
        getTextLuminance() {
            return 1.0; // Statically white text
        }

        setWallpaperAlpha(alpha, promptColor = null, clockSample = null) {
            this._alpha = alpha;
            this._promptColor = promptColor;
            this._clockSample = clockSample;
            this._applyTextStyle();
            if (this._hint) {
                const palette = promptColor ? resolveBackdropForegroundPalette(promptColor) : null;
                this._hint.set_style(getHintTextStyle(promptColor, alpha, palette));
            }
        }

        _getClockSample() {
            if (this._clockSample)
                return this._clockSample;
            return this._promptColor?.visualState?.sourceColor ?? this._promptColor;
        }

        /**
         * @param {string} weight A key of CLOCK_WEIGHTS; unknown values keep the stylesheet weight.
         */
        setWeight(weight) {
            this._weight = getClockWeight(weight);
            this._applyTextStyle();
        }

        /**
         * Tint the time and date with a light shade of the sampled wallpaper colour.
         * @param {boolean} enabled
         */
        setTint(enabled) {
            this._tint = enabled;
            this._applyTextStyle();
        }

        _applyTextStyle() {
            const palette = resolveClockForegroundPalette(this._getClockSample(), {
                tinted: Boolean(this._tint),
            });
            const alpha = this._alpha == null
                ? null
                : (palette.useDarkForeground ? Math.max(this._alpha, 0.88) : this._alpha);
            const timeColor = alpha == null
                ? ''
                : `color: rgba(${palette.timeColor.r}, ${palette.timeColor.g}, ${palette.timeColor.b}, ${alpha});`;
            const dateColor = alpha == null
                ? ''
                : `color: rgba(${palette.dateColor.r}, ${palette.dateColor.g}, ${palette.dateColor.b}, ${alpha});`;
            const weight = this._weight ? `font-weight: ${this._weight};` : '';
            const shadow = alpha != null && palette.shadowAlpha > 0.02
                ? `text-shadow: 0 1px 6px rgba(${palette.shadowColor.r}, ${palette.shadowColor.g}, ${palette.shadowColor.b}, ${palette.shadowAlpha.toFixed(3)});`
                : 'text-shadow: none;';
            this._time.set_style((timeColor + weight + shadow) || null);
            this._dateOutput.set_style((dateColor + shadow) || null);
            this._updateClockBlur();
        }

        _updateClockBlur() {
            const palette = resolveClockForegroundPalette(this._getClockSample(), {
                tinted: Boolean(this._tint),
            });
            const tint = palette.timeColor;
            const tintAlpha = this._alpha != null
                ? (palette.useDarkForeground ? Math.max(this._alpha, 0.88) : this._alpha)
                : 0.4;
            const blurParams = {
                mode: 2,
                radius: 20,
                brightness: 1.0,
                tint_r: tint.r / 255.0,
                tint_g: tint.g / 255.0,
                tint_b: tint.b / 255.0,
                tint_alpha: tintAlpha,
            };

            if (!this._timeBlurEffect) {
                this._timeBlurEffect = createKawaseBlurEffect({
                    name: 'wack-clock-time-glyph-blur',
                    ...blurParams,
                    live: this._blurLive,
                });
                this._timeBlurEffect.set_enabled(this._blurEnabled);
                this._time.add_effect(this._timeBlurEffect);
            } else {
                this._timeBlurEffect.set({
                    ...blurParams,
                    live: this._blurLive,
                });
                this._timeBlurEffect.invalidate();
            }

            if (!this._dateBlurEffect) {
                this._dateBlurEffect = createKawaseBlurEffect({
                    name: 'wack-clock-date-glyph-blur',
                    ...blurParams,
                    live: this._blurLive,
                });
                this._dateBlurEffect.set_enabled(this._blurEnabled);
                this._dateOutput.add_effect(this._dateBlurEffect);
            } else {
                this._dateBlurEffect.set({
                    ...blurParams,
                    live: this._blurLive,
                });
                this._dateBlurEffect.invalidate();
            }
        }

        /**
         * Toggle clock blur on/off during motion/swipe transitions.
         * @param {boolean} enabled
         */
        setBlurEnabled(enabled) {
            const boolVal = Boolean(enabled);
            if (this._blurEnabled === boolVal)
                return;
            this._blurEnabled = boolVal;
            if (this._timeBlurEffect) {
                this._timeBlurEffect.set_enabled(boolVal);
                if (boolVal)
                    this._timeBlurEffect.invalidate();
            }
            if (this._dateBlurEffect) {
                this._dateBlurEffect.set_enabled(boolVal);
                if (boolVal)
                    this._dateBlurEffect.invalidate();
            }
        }

        /**
         * Set whether the clock blur effects dynamically re-sample each frame (live mode).
         * Used during crossfades to continuously follow animated backgrounds.
         * @param {boolean} live
         */
        setBlurLive(live) {
            const boolVal = Boolean(live);
            this._blurLive = boolVal;
            if (this._timeBlurEffect)
                this._timeBlurEffect.live = boolVal;
            if (this._dateBlurEffect)
                this._dateBlurEffect.live = boolVal;
        }

        /**
         * Clean up timers, monitors, and signal handlers.
         */
        destroy() {
            if (this._destroyed)
                return;
            this._destroyed = true;
            if (this._hint)
                this._hint.remove_all_transitions();
            if (this._timeBlurEffect) {
                if (this._time)
                    this._time.remove_effect(this._timeBlurEffect);
                this._timeBlurEffect = null;
            }
            if (this._dateBlurEffect) {
                if (this._dateOutput)
                    this._dateOutput.remove_effect(this._dateBlurEffect);
                this._dateBlurEffect = null;
            }

            this._wallClock.disconnectObject(this);
            this._wallClock = null;

            this._interfaceSettings.disconnectObject(this);
            this._interfaceSettings = null;
            this._clockFormatOverride = null;

            this._seat.disconnectObject(this);
            this._seat = null;

            this._monitorManager.disconnectObject(this);
            this._monitorManager = null;

            if (this._idleMonitor && this._idleWatchId) {
                this._idleMonitor.remove_watch(this._idleWatchId);
                this._idleWatchId = null;
            }
            this._idleMonitor = null;

            if (this._dateTimeoutId) {
                GLib.source_remove(this._dateTimeoutId);
                this._dateTimeoutId = null;
            }

            super.destroy();
        }
    });
