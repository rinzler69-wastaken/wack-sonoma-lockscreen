import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { WackClock } from '../main/wackClock.js';
import {
    DATE_LABEL_HEIGHT,
    centerClockLabel,
} from '../main/constants.js';
import { GDM_DATETIME_TOP_FRACTION } from './gdmUtils.js';
import { resolveClockForegroundPalette } from '../main/colorUtils.js';

export class GdmClockManager {
    constructor(gdmManager) {
        this._gdm = gdmManager;
        this.clock = null;
        this.clockWrapper = null;
        this.clockGlowDate = null;
        this.clockGlowTime = null;
        this.timeLabel = null;
        this.clockPressed = false;
        this.menuWasOpenOnPress = false;
        this.dateMenuOpenStateId = 0;
        this._alphaTransitionActive = false;
        this._targetTint = null;
        this._clockSample = null;
    }

    setup(dialog, dialogParent) {
        this.clock = new WackClock();
        const metadata = this._gdm._currentWallpaperMetadata;
        const dateStyle = metadata?.dateStyle ?? 'full';
        const userLocale = dialog?._user?.get_language() || metadata?.userLocale || null;
        this.clock.setDateStyle(dateStyle);
        this.clock.setLocale(userLocale);
        if (metadata?.clockWeight !== undefined)
            this.clock.setWeight(metadata.clockWeight);
        if (metadata?.clockFormat !== undefined)
            this.clock.setClockFormat(metadata.clockFormat);
        if (metadata?.clockTint !== undefined)
            this.clock.setTint(metadata.clockTint);
        if (metadata?.clockSample)
            this._clockSample = metadata.clockSample;
        if (metadata?.clockAlpha !== undefined && metadata?.clockAlpha !== null)
            this.clock.setWallpaperAlpha(metadata.clockAlpha, metadata?.promptColor ?? null, metadata?.clockSample ?? null);

        const dateLabel = this.clock._dateOutput;
        const timeLabel = this.clock._time;
        this.timeLabel = timeLabel;
        this.clock.remove_child(dateLabel);
        this.clock.remove_child(timeLabel);

        this.clockGlowDate = new St.Label({
            style_class: 'wack-date wack-clock-glow-date',
            text: dateLabel.text,
            reactive: false,
            opacity: 0,
        });
        this.clockGlowTime = new St.Label({
            style_class: 'unlock-dialog-clock-time wack-time wack-clock-glow-time',
            text: timeLabel.text,
            reactive: false,
            opacity: 0,
        });
        this._syncClockGlowWeight();

        this.clockWrapper = new St.Widget({
            style_class: 'wack-gdm-clock-wrapper',
            reactive: true,
            track_hover: false,
        });
        this.clockWrapper._delegate = this;
        this.clockWrapper.set_pivot_point(0.5, 0.5);
        this.clockWrapper.add_child(this.clockGlowDate);
        this.clockWrapper.add_child(this.clockGlowTime);
        this.clockWrapper.add_child(dateLabel);
        this.clockWrapper.add_child(timeLabel);

        dialogParent.add_child(this.clockWrapper);
        dialogParent.set_child_above_sibling(this.clockWrapper, null);

        this._gdm._connectAllocation(dialog, () => this.positionClock());
        this._gdm._connectAllocation(this.clockWrapper, () => this.positionClock());

        centerClockLabel(this.clockGlowDate, this.clockWrapper);
        centerClockLabel(this.clockGlowTime, this.clockWrapper);
        centerClockLabel(dateLabel, this.clockWrapper);
        centerClockLabel(timeLabel, this.clockWrapper);

        this.timeLabel.connectObject('notify::text', () => {
            if (this.clockGlowTime)
                this.clockGlowTime.text = this.timeLabel.text;
            this.positionClock();
        }, this);

        this.clock._dateOutput.connectObject('notify::text', () => {
            if (this.clockGlowDate)
                this.clockGlowDate.text = this.clock._dateOutput.text;
        }, this);

        this.positionClock();

        this.clockWrapper.connectObject(
            'button-press-event', (actor, event) => {
                if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                    return Clutter.EVENT_PROPAGATE;

                if (this._gdm._selectedPromptMode === 'wack' &&
                    (this._gdm._legacyPromptChromeVisible || this._gdm._legacyPromptAnimationState === 'selection'))
                    return Clutter.EVENT_PROPAGATE;

                if (this.clockWrapper.opacity < 10 || !this.clockWrapper.visible)
                    return Clutter.EVENT_PROPAGATE;

                const [stageX, stageY] = event.get_coords();
                if (this.isPointInsideClock(stageX, stageY)) {
                    const dateMenu = Main.panel?.statusArea?.dateMenu;
                    this.menuWasOpenOnPress = dateMenu?.menu?.isOpen ?? false;
                    this.clockPressed = true;
                    this.clockWrapper.add_style_pseudo_class('active');
                    this.clockWrapper.add_style_class_name('wack-gdm-clock-active');
                    this.syncClockGlowState(true);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            },
            'button-release-event', (actor, event) => {
                if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                    return Clutter.EVENT_PROPAGATE;

                if (this.clockPressed) {
                    this.clockPressed = false;
                    this.clockWrapper.remove_style_pseudo_class('active');
                    this.clockWrapper.remove_style_class_name('wack-gdm-clock-active');
                    const [stageX, stageY] = event.get_coords();
                    const inside = this.isPointInsideClock(stageX, stageY);
                    if (inside && !this.menuWasOpenOnPress) {
                        this.toggleDateMenu();
                    }
                    this.menuWasOpenOnPress = false;
                    this.syncClockGlowState(true);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            },
            'touch-event', (actor, event) => {
                if (this._gdm._selectedPromptMode === 'wack' &&
                    (this._gdm._legacyPromptChromeVisible || this._gdm._legacyPromptAnimationState === 'selection'))
                    return Clutter.EVENT_PROPAGATE;

                if (this.clockWrapper.opacity < 10 || !this.clockWrapper.visible)
                    return Clutter.EVENT_PROPAGATE;

                const type = event.type();
                const [stageX, stageY] = event.get_coords();
                if (type === Clutter.EventType.TOUCH_BEGIN) {
                    if (this.isPointInsideClock(stageX, stageY)) {
                        const dateMenu = Main.panel?.statusArea?.dateMenu;
                        this.menuWasOpenOnPress = dateMenu?.menu?.isOpen ?? false;
                        this.clockPressed = true;
                        this.clockWrapper.add_style_pseudo_class('active');
                        this.clockWrapper.add_style_class_name('wack-gdm-clock-active');
                        this.syncClockGlowState(true);
                        return Clutter.EVENT_STOP;
                    }
                } else if (type === Clutter.EventType.TOUCH_END) {
                    if (this.clockPressed) {
                        this.clockPressed = false;
                        this.clockWrapper.remove_style_pseudo_class('active');
                        this.clockWrapper.remove_style_class_name('wack-gdm-clock-active');
                        const inside = this.isPointInsideClock(stageX, stageY);
                        if (inside && !this.menuWasOpenOnPress) {
                            this.toggleDateMenu();
                        }
                        this.menuWasOpenOnPress = false;
                        this.syncClockGlowState(true);
                        return Clutter.EVENT_STOP;
                    }
                }
                return Clutter.EVENT_PROPAGATE;
            },
            this
        );

        if (Main.panel?.statusArea?.dateMenu) {
            const dateMenuBtn = Main.panel.statusArea.dateMenu;
            dateMenuBtn.hide();
            if (dateMenuBtn.menu) {
                dateMenuBtn.menu.sourceActor = this.clockWrapper;
                dateMenuBtn.menu._arrowAlignment = 0.5;
                if (dateMenuBtn.menu._boxPointer) {
                    dateMenuBtn.menu._boxPointer.updateArrowSide(St.Side.TOP);
                    dateMenuBtn.menu._boxPointer.setSourceAlignment(0.5);
                    dateMenuBtn.menu._boxPointer.setPosition(this.clockWrapper, 0.5);
                }

                this.dateMenuOpenStateId = dateMenuBtn.menu.connect('open-state-changed', (menu, isOpen) => {
                    if (!this.clockWrapper) return;
                    if (isOpen) {
                        this.clockWrapper.add_style_pseudo_class('checked');
                        this.clockWrapper.add_style_class_name('wack-gdm-clock-checked');
                    } else {
                        this.clockWrapper.remove_style_pseudo_class('checked');
                        this.clockWrapper.remove_style_class_name('wack-gdm-clock-checked');
                        this.clockWrapper.remove_style_pseudo_class('active');
                        this.clockWrapper.remove_style_class_name('wack-gdm-clock-active');
                    }
                    this.syncClockGlowState(true);
                });
            }
        }

        this.clockWrapper.opacity = 255;
    }

    teardown() {
        this._stopAlphaTransition();
        if (this.timeLabel) {
            this.timeLabel.disconnectObject(this);
            this.timeLabel = null;
        }

        if (this.clock && this.clock._dateOutput) {
            this.clock._dateOutput.disconnectObject(this);
        }

        if (this.dateMenuOpenStateId && Main.panel?.statusArea?.dateMenu?.menu) {
            Main.panel.statusArea.dateMenu.menu.disconnect(this.dateMenuOpenStateId);
            this.dateMenuOpenStateId = 0;
        }

        if (Main.panel?.statusArea?.dateMenu) {
            const dateMenuBtn = Main.panel.statusArea.dateMenu;
            if (dateMenuBtn.menu) {
                if (dateMenuBtn.menu.sourceActor === this.clockWrapper)
                    dateMenuBtn.menu.sourceActor = dateMenuBtn;
                if (dateMenuBtn.menu._boxPointer) {
                    dateMenuBtn.menu._boxPointer.updateArrowSide(St.Side.TOP);
                    dateMenuBtn.menu._boxPointer.setSourceAlignment(0.5);
                    dateMenuBtn.menu._boxPointer.setPosition(dateMenuBtn, 0.5);
                }
                if (dateMenuBtn.menu.actor)
                    dateMenuBtn.menu.actor.style = null;
            }
            dateMenuBtn.show();
        }

        if (this.clockWrapper) {
            this.clockWrapper.disconnectObject(this);
            this.clockWrapper.destroy();
            this.clockWrapper = null;
        }

        if (this.clock) {
            this.clock.destroy();
            this.clock = null;
        }

        this.clockGlowDate = null;
        this.clockGlowTime = null;
        this.clockPressed = false;
        this.menuWasOpenOnPress = false;
    }

    positionClock(dialogBox = null) {
        if (!this.clock || !this.clockWrapper || !this._gdm._dialog) return;
        const alloc = dialogBox || this._gdm._dialog.get_allocation_box();
        const w = alloc.x2 - alloc.x1;
        const h = alloc.y2 - alloc.y1;

        const topY = Math.floor(h * GDM_DATETIME_TOP_FRACTION);
        const [, timeHeight] = this.clock._time.get_preferred_height(-1);
        this.clockWrapper.set_size(w, DATE_LABEL_HEIGHT + timeHeight);
        this.clockWrapper.set_position(alloc.x1, topY);
        this.clockWrapper.set_pivot_point(0.5, 0.5);

        if (this.clockGlowDate)
            this.clockGlowDate.set_y(0);
        if (this.clockGlowTime)
            this.clockGlowTime.set_y(DATE_LABEL_HEIGHT);
        this.clock._dateOutput.set_y(0);
        this.clock._time.set_y(DATE_LABEL_HEIGHT);

        const dateMenuBtn = Main.panel?.statusArea?.dateMenu;
        if (dateMenuBtn?.menu?.sourceActor === this.clockWrapper) {
            if (dateMenuBtn.menu._boxPointer) {
                dateMenuBtn.menu._boxPointer.updateArrowSide(St.Side.TOP);
                dateMenuBtn.menu._boxPointer.setSourceAlignment(0.5);
                dateMenuBtn.menu._boxPointer.setPosition(this.clockWrapper, 0.5);
            }
            if (dateMenuBtn.menu.actor) {
                const workArea = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
                const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                const bottomY = topY + DATE_LABEL_HEIGHT + timeHeight;
                const availableHeight = Math.round((workArea.height - bottomY - 30) / scaleFactor);
                if (availableHeight > 200) {
                    dateMenuBtn.menu.actor.style = `max-height: ${availableHeight}px;`;
                }
            }
        }
    }

    isPointInsideClock(stageX, stageY) {
        if (!this.clock || !this.clockWrapper) return false;
        const [success, localX, localY] = this.clockWrapper.transform_stage_point(stageX, stageY);
        if (!success) return false;

        const h = this.clockWrapper.height;
        if (localY < 0 || localY > h) return false;

        const w = this.clockWrapper.width;
        const [, dateW] = this.clock._dateOutput.get_preferred_width(-1);
        const [, timeW] = this.clock._time.get_preferred_width(-1);
        const clockW = Math.max(dateW || 0, timeW || 0);
        const halfW = (clockW / 2) + 40;
        const centerX = w / 2;

        return (localX >= centerX - halfW && localX <= centerX + halfW);
    }

    syncClockGlowState(animate = true) {
        if (!this.clockGlowDate || !this.clockGlowTime) return;

        let targetOpacity = 0;
        let duration = 250;

        const dateMenu = Main.panel?.statusArea?.dateMenu;
        const isMenuOpen = dateMenu?.menu?.isOpen ?? false;

        if (this.clockPressed) {
            targetOpacity = 255;
            duration = 150;
        } else if (isMenuOpen) {
            targetOpacity = 100;
            duration = 250;
        } else {
            targetOpacity = 0;
            duration = 250;
        }

        for (const actor of [this.clockGlowDate, this.clockGlowTime]) {
            if (animate) {
                actor.ease({
                    opacity: targetOpacity,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            } else {
                actor.remove_all_transitions();
                actor.opacity = targetOpacity;
            }
        }
    }

    toggleDateMenu() {
        const dateMenu = Main.panel?.statusArea?.dateMenu;
        if (!dateMenu?.menu || !this.clockWrapper) return;

        if (this._gdm._selectedPromptMode === 'wack' &&
            (this._gdm._legacyPromptChromeVisible || this._gdm._legacyPromptAnimationState === 'selection')) {
            return;
        }

        if (this.clockWrapper.opacity < 10 || !this.clockWrapper.visible) return;

        if (dateMenu.menu.sourceActor !== this.clockWrapper) {
            dateMenu.menu.sourceActor = this.clockWrapper;
            dateMenu.menu._arrowAlignment = 0.5;
            if (dateMenu.menu._boxPointer) {
                dateMenu.menu._boxPointer.updateArrowSide(St.Side.TOP);
                dateMenu.menu._boxPointer.setSourceAlignment(0.5);
                dateMenu.menu._boxPointer.setPosition(this.clockWrapper, 0.5);
            }
        }

        dateMenu.menu.toggle();
    }

    setUserLocale(locale) {
        if (this.clock) {
            this.clock.setLocale(locale);
        }
    }

    setBlurLive(live) {
        if (this.clock && this.clock.setBlurLive)
            this.clock.setBlurLive(live);
    }

    settleStaticBlur() {
        if (this.clock && this.clock.setBlurLive)
            this.clock.setBlurLive(false);
        if (this.clock && this.clock._timeBlurEffect)
            this.clock._timeBlurEffect.invalidate();
        if (this.clock && this.clock._dateBlurEffect)
            this.clock._dateBlurEffect.invalidate();
    }

    setWallpaperAlpha(alpha, promptColor = null, tintEnabled = null, animate = false, duration = 250, clockSample = null) {
        if (!this.clock)
            return;

        if (clockSample)
            this._clockSample = clockSample;
        const effectiveClockSample = this._clockSample
            ?? promptColor?.visualState?.sourceColor
            ?? promptColor
            ?? null;

        const timeEffect = this.clock._timeBlurEffect;
        const dateEffect = this.clock._dateBlurEffect;

        let targetTintEnabled = false;
        if (tintEnabled !== null && tintEnabled !== undefined)
            targetTintEnabled = Boolean(tintEnabled);
        else if (this._targetTint !== null && this._targetTint !== undefined)
            targetTintEnabled = Boolean(this._targetTint);
        else if (this.clock._tint)
            targetTintEnabled = true;

        this._targetTint = targetTintEnabled;

        let targetR = 1.0;
        let targetG = 1.0;
        let targetB = 1.0;
        if (effectiveClockSample) {
            const palette = resolveClockForegroundPalette(effectiveClockSample, {
                tinted: targetTintEnabled,
            });
            targetR = palette.timeColor.r / 255.0;
            targetG = palette.timeColor.g / 255.0;
            targetB = palette.timeColor.b / 255.0;
        }

        const startAlpha = (timeEffect && timeEffect.tint_alpha !== undefined)
            ? timeEffect.tint_alpha
            : this.clock._alpha;
        const startR = (timeEffect && timeEffect.tint_r !== undefined) ? timeEffect.tint_r : 1.0;
        const startG = (timeEffect && timeEffect.tint_g !== undefined) ? timeEffect.tint_g : 1.0;
        const startB = (timeEffect && timeEffect.tint_b !== undefined) ? timeEffect.tint_b : 1.0;

        const diffAlpha = startAlpha !== null ? Math.abs(startAlpha - alpha) : 1.0;
        const diffR = Math.abs(startR - targetR);
        const diffG = Math.abs(startG - targetG);
        const diffB = Math.abs(startB - targetB);
        const needsAnimation = animate && timeEffect && dateEffect && startAlpha !== null &&
            (diffAlpha >= 0.001 || diffR >= 0.001 || diffG >= 0.001 || diffB >= 0.001);

        if (!needsAnimation) {
            this._stopAlphaTransition();
            this.clock.setTint(targetTintEnabled);
            this.clock.setWallpaperAlpha(alpha, promptColor, clockSample ?? this._clockSample);
            return;
        }

        this._stopAlphaTransition();
        this._alphaTransitionActive = true;
        this.clock._promptColor = promptColor;
        this.clock._clockSample = clockSample ?? this._clockSample;

        timeEffect.connectObject('notify::tint-alpha', () => {
            this.clock._alpha = timeEffect.tint_alpha;
        }, this);

        const easeParams = {
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        };

        if (this.timeLabel) {
            this.timeLabel.remove_transition('@effects.wack-clock-time-glyph-blur.tint-alpha');
            this.timeLabel.remove_transition('@effects.wack-clock-time-glyph-blur.tint-r');
            this.timeLabel.remove_transition('@effects.wack-clock-time-glyph-blur.tint-g');
            this.timeLabel.remove_transition('@effects.wack-clock-time-glyph-blur.tint-b');

            this.timeLabel.ease_property('@effects.wack-clock-time-glyph-blur.tint-alpha', alpha, {
                duration,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    this._stopAlphaTransition();
                    this.clock.setTint(targetTintEnabled);
                    this.clock.setWallpaperAlpha(alpha, promptColor, this._clockSample);
                },
            });
            this.timeLabel.ease_property('@effects.wack-clock-time-glyph-blur.tint-r', targetR, easeParams);
            this.timeLabel.ease_property('@effects.wack-clock-time-glyph-blur.tint-g', targetG, easeParams);
            this.timeLabel.ease_property('@effects.wack-clock-time-glyph-blur.tint-b', targetB, easeParams);
        }

        const dateLabel = this.clock._dateOutput;
        if (dateLabel) {
            dateLabel.remove_transition('@effects.wack-clock-date-glyph-blur.tint-alpha');
            dateLabel.remove_transition('@effects.wack-clock-date-glyph-blur.tint-r');
            dateLabel.remove_transition('@effects.wack-clock-date-glyph-blur.tint-g');
            dateLabel.remove_transition('@effects.wack-clock-date-glyph-blur.tint-b');

            dateLabel.ease_property('@effects.wack-clock-date-glyph-blur.tint-alpha', alpha, easeParams);
            dateLabel.ease_property('@effects.wack-clock-date-glyph-blur.tint-r', targetR, easeParams);
            dateLabel.ease_property('@effects.wack-clock-date-glyph-blur.tint-g', targetG, easeParams);
            dateLabel.ease_property('@effects.wack-clock-date-glyph-blur.tint-b', targetB, easeParams);
        }
    }

    _stopAlphaTransition() {
        this._alphaTransitionActive = false;
        if (this.clock && this.clock._timeBlurEffect)
            this.clock._timeBlurEffect.disconnectObject(this);
        if (this.timeLabel) {
            this.timeLabel.remove_transition('@effects.wack-clock-time-glyph-blur.tint-alpha');
            this.timeLabel.remove_transition('@effects.wack-clock-time-glyph-blur.tint-r');
            this.timeLabel.remove_transition('@effects.wack-clock-time-glyph-blur.tint-g');
            this.timeLabel.remove_transition('@effects.wack-clock-time-glyph-blur.tint-b');
        }
        const dateLabel = this.clock ? this.clock._dateOutput : null;
        if (dateLabel) {
            dateLabel.remove_transition('@effects.wack-clock-date-glyph-blur.tint-alpha');
            dateLabel.remove_transition('@effects.wack-clock-date-glyph-blur.tint-r');
            dateLabel.remove_transition('@effects.wack-clock-date-glyph-blur.tint-g');
            dateLabel.remove_transition('@effects.wack-clock-date-glyph-blur.tint-b');
        }
    }

    setClockFormat(format) {
        if (this.clock) {
            this.clock.setClockFormat(format);
        }
    }

    setWeight(weight) {
        if (this.clock) {
            this.clock.setWeight(weight);
            this._syncClockGlowWeight();
        }
    }

    // The glow label is shown above the real time label for the pressed and
    // checked DateMenu states. Keep its inline weight in lockstep so it does
    // not briefly fall back to .wack-time's default (semibold) weight.
    _syncClockGlowWeight() {
        if (!this.clockGlowTime)
            return;
        const weight = this.clock ? this.clock._weight : null;
        this.clockGlowTime.set_style(weight ? `font-weight: ${weight};` : null);
    }

    setTint(tint) {
        this._targetTint = Boolean(tint);
        if (this._alphaTransitionActive)
            return;
        if (this.clock) {
            this.clock.setTint(tint);
        }
    }

    setDateStyle(style) {
        if (this.clock) {
            this.clock.setDateStyle(style);
        }
    }
}
