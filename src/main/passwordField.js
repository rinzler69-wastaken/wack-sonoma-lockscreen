import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Gettext from 'gettext';
import { getInputSourceManager } from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import { getClutterBackend } from './mainUtils.js';
import { getPromptIndicatorStyle } from './colorUtils.js';

// Indicator slot grows/shrinks so the placeholder slides instead of jumping.
const INDICATOR_SLIDE_MS = 180;
// StEntry always puts this fixed gap between a primary icon and the text,
// even when the icon is hidden or zero-width (measured on GNOME 50).
const ENTRY_ICON_GAP = 6;

// Damped macOS-style shake, in px. Each step is one ease of SHAKE_STEP_MS.
const SHAKE_OFFSETS = [-12, 10, -7, 4, -2, 0];
const SHAKE_STEP_MS = 55;

/**
 * Eases an actor's width from an explicit start value. actor.ease() takes its
 * start from the current allocation, which a freshly slotted actor lacks.
 * Honours "Reduce Animation" and the shell slow-down factor like ease().
 */
function easeWidth(actor, from, to, duration, onComplete) {
    actor.remove_transition('width');
    const settings = St.Settings.get();
    duration = settings.enable_animations ? duration * settings.slow_down_factor : 0;
    if (duration === 0) {
        actor.width = to;
        onComplete();
        return;
    }
    const transition = new Clutter.PropertyTransition({
        property_name: 'width',
        interval: new Clutter.Interval({ value_type: actor.find_property('width').value_type }),
        duration,
        progress_mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        remove_on_complete: true,
    });
    transition.set_from(from);
    transition.set_to(to);
    transition.connect('stopped', (_t, finished) => {
        if (finished)
            onComplete();
    });
    actor.add_transition('width', transition);
}

/**
 * Replaces GNOME's wrong-password wiggle with a damped macOS-style shake.
 * Only runs if GNOME already started its own wiggle on the actor, so it follows
 * GNOME's decision (password failure, animations enabled).
 * @param {Clutter.Actor} actor
 */
export function replaceWiggleWithShake(actor) {
    if (!actor || !actor.get_transition('translation-x'))
        return;

    // Cancels GNOME's wiggle; its awaited ease rejects as cancelled and stops.
    actor.remove_transition('translation-x');
    actor.translation_x = 0;

    const step = i => {
        if (i >= SHAKE_OFFSETS.length)
            return;
        if (!actor.get_stage || !actor.get_stage())
            return;
        actor.ease({
            translation_x: SHAKE_OFFSETS[i],
            duration: SHAKE_STEP_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => step(i + 1),
        });
    };
    step(0);
}

/**
 * Hooks an AuthPrompt so a failed password plays the macOS shake.
 * The handler is tied to `owner`; disconnect with authPrompt._userVerifier.disconnectObject(owner).
 */
export function connectFailureShake(authPrompt, owner, shouldShake = () => true) {
    // Connected after GNOME's own handler, so its wiggle is already running.
    if (authPrompt._userVerifier) {
        authPrompt._userVerifier.connectObject('verification-failed', () => {
            if (shouldShake()) {
                // GNOME 51+ wiggles _entryArea; older releases wiggle _entry.
                const target = authPrompt._entryArea && authPrompt._entryArea.get_transition('translation-x')
                    ? authPrompt._entryArea
                    : authPrompt._entry;
                replaceWiggleWithShake(target);
            }
        }, owner);
    }
}

/**
 * Caps Lock icon and keyboard-layout badge inside the password entry
 * (primary icon slot; the secondary slot holds GNOME's peek-password icon).
 * Hides GNOME's "Caps lock is on" text label while active.
 *
 * NOTE FOR EXTENSIONS.GNOME.ORG REVIEWERS:
 * This component DOES NOT inspect, log, or monitor password text or keystrokes.
 * It only provides visual state indicators identical in purpose to GNOME's own
 * AuthPrompt._capsLockWarningLabel:
 * 1. Caps Lock icon: reads modifier state via Clutter.Keymap.get_caps_lock_state().
 * 2. Keyboard layout badge: reads active source shortName from status/keyboard.js (e.g. 'EN').
 * 3. notify::mapped on the entry actor is used purely for resource efficiency:
 *    connecting the keymap modifier listener only while the entry is visible.
 */
function actorIsOnStage(actor) {
    return Boolean(actor && actor.get_stage && actor.get_stage());
}

export class PasswordIndicators {
    constructor(authPrompt, options = {}) {
        this._authPrompt = authPrompt;
        this._entry = authPrompt._passwordEntry;
        this._destroyed = false;
        this._compactShift = Boolean(options.compactShift && authPrompt._entryArea);
        this._lastCapsStyle = null;
        this._lastLayoutStyle = null;
        if (!this._entry)
            return;

        // Only placed in the entry's primary-icon slot while an indicator is
        // shown, so the text and placeholder sit flush left otherwise. Clipped
        // so its width can ease from 0 and the text slides instead of jumping.
        this._box = new St.BoxLayout({
            style_class: this._compactShift
                ? 'wack-password-indicators wack-compact-indicators'
                : 'wack-password-indicators',
            y_align: Clutter.ActorAlign.CENTER,
            clip_to_allocation: true,
        });
        this._capsIcon = new St.Icon({
            style_class: 'wack-caps-lock-icon',
            icon_name: 'osk-caps-lock-symbolic',
            accessible_name: _gs('Caps lock is on'),
        });
        this._layoutLabel = new St.Label({
            style_class: 'wack-input-source-badge',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._box.add_child(this._capsIcon);
        this._box.add_child(this._layoutLabel);

        const backend = getClutterBackend(this._entry);
        this._keymap = backend.get_default_seat().get_keymap();
        this._inputSources = getInputSourceManager();

        // GNOME's warning label re-syncs itself through this._sync on map and
        // keymap changes; shadow it so the label stays collapsed.
        const warning = authPrompt._capsLockWarningLabel;
        if (warning && warning._sync) {
            this._warning = warning;
            warning._sync = () => {
                warning.remove_all_transitions();
                warning.add_style_class_name('wack-caps-warning-hidden');
                warning.set({ height: 0, opacity: 0 });
            };
            warning._sync();
        }

        this._entry.connectObject('notify::mapped', () => {
            if (this._entry.is_mapped()) {
                this._keymap.connectObject('state-changed', () => this._syncCaps(true), this);
                this._inputSources.connectObject(
                    'current-source-changed', () => this._syncLayout(true),
                    'sources-changed', () => this._syncLayout(true),
                    this);
            } else {
                this._keymap.disconnectObject(this);
                this._inputSources.disconnectObject(this);
            }

            this._sync(false, true);
        }, this);

        // The entry (and our box inside it) dies with the prompt; only release our own refs.
        authPrompt.connectObject('destroy', () => this._onAuthPromptDestroyed(), this);

        if (this._entry.is_mapped()) {
            this._keymap.connectObject('state-changed', () => this._syncCaps(true), this);
            this._inputSources.connectObject(
                'current-source-changed', () => this._syncLayout(true),
                'sources-changed', () => this._syncLayout(true),
                this);
        }

        this._sync(false, true);
    }

    setForegroundStyle(foregroundPalette) {
        if (this._destroyed)
            return;
        const capsStyle = foregroundPalette?.useDarkForeground
            ? (getPromptIndicatorStyle(foregroundPalette, 'icon') || null)
            : null;
        const layoutStyle = foregroundPalette?.useDarkForeground
            ? (getPromptIndicatorStyle(foregroundPalette, 'badge') || null)
            : null;
        if (capsStyle === this._lastCapsStyle && layoutStyle === this._lastLayoutStyle)
            return;
        this._lastCapsStyle = capsStyle;
        this._lastLayoutStyle = layoutStyle;
        if (this._capsIcon)
            this._capsIcon.set_style(capsStyle);
        if (this._layoutLabel)
            this._layoutLabel.set_style(layoutStyle);
    }

    _sync(animate = true, force = false) {
        if (this._destroyed)
            return;
        this._syncCaps(animate, force);
        this._syncLayout(animate, force);
    }

    _syncCaps(animate = true, force = false) {
        if (this._destroyed || !this._keymap || !this._capsIcon)
            return;
        this._setShown(this._capsIcon, this._keymap.get_caps_lock_state(), animate, force);
    }

    _syncLayout(animate = true, force = false) {
        if (this._destroyed || !this._inputSources || !this._layoutLabel)
            return;
        const inputSources = this._inputSources.inputSources || {};
        const count = Object.keys(inputSources).length;
        const currentSource = this._inputSources.currentSource;
        const shortName = currentSource && currentSource.shortName ? currentSource.shortName : '';
        this._layoutLabel.text = shortName.toUpperCase();
        this._setShown(this._layoutLabel, count > 1 && shortName !== '', animate, force);
    }

    // `_wackShown` is the wanted state of each indicator.
    _setShown(indicator, shown, animate, force = false) {
        if (this._destroyed)
            return;
        // Keymap state-changed also fires on unrelated modifier changes.
        if (!force && indicator._wackShown === shown)
            return;
        indicator._wackShown = shown;
        const indicators = [this._capsIcon, this._layoutLabel];
        const anyShown = indicators.some(i => i._wackShown);
        const slotted = this._entry && this._entry.get_primary_icon && this._entry.get_primary_icon() === this._box;
        if (!anyShown && !slotted)
            return;

        // Last laid-out width, so an interrupted slide continues from where it is.
        const fromWidth = slotted ? Math.max(0, this._box.get_allocation_box().get_width()) : 0;
        if (!slotted && anyShown) {
            // Opening adds StEntry's fixed gap at once; start the text shifted
            // back by it so the slide begins exactly where the text was.
            this._entry.set_primary_icon(this._box);
            if (animate)
                this._textActors().forEach(a => (a.translation_x = -ENTRY_ICON_GAP));
        }

        indicators.forEach(i => (i.visible = !!i._wackShown));

        let targetWidth = 0;
        if (anyShown) {
            // Measured once in the stage, so the stylesheet applies.
            this._box.natural_width_set = false;
            targetWidth = this._box.get_preferred_width(-1)[1];
        }

        const duration = animate ? INDICATOR_SLIDE_MS : 0;
        // On GNOME 51 the shown-state text keeps the same negative gap as the
        // opening compensation, so it only moves by the indicator's own width
        // instead of also jumping by StEntry's fixed spacing.
        const textShift = anyShown
            ? (this._compactShift ? -ENTRY_ICON_GAP : 0)
            : -ENTRY_ICON_GAP;

        if (duration > 0 && actorIsOnStage(this._box)) {
            this._textActors().forEach(a => {
                if (actorIsOnStage(a)) {
                    a.ease({
                        translation_x: textShift,
                        duration,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                } else {
                    a.remove_transition('translation-x');
                    a.translation_x = textShift;
                }
            });
            easeWidth(this._box, fromWidth, targetWidth, duration, () => {
                if (this._destroyed || !this._box || !this._entry)
                    return;
                if (anyShown) {
                    this._box.width = -1;
                    return;
                }
                this._entry.set_primary_icon(null);
                this._resetText();
                indicators.forEach(i => (i.visible = false));
            });
        } else {
            this._box.remove_transition('width');
            this._resetText();
            if (anyShown) {
                this._box.width = targetWidth > 0 ? -1 : 0;
                if (this._compactShift)
                    this._textActors().forEach(a => (a.translation_x = -ENTRY_ICON_GAP));
            } else {
                this._box.width = 0;
                this._entry.set_primary_icon(null);
                indicators.forEach(i => (i.visible = false));
            }
        }
    }

    // The typed text and the placeholder (hint) are separate actors.
    _textActors() {
        if (this._destroyed || !this._entry)
            return [];
        return [this._entry.clutter_text, this._entry.get_hint_actor()].filter(Boolean);
    }

    _resetText() {
        if (this._destroyed)
            return;
        this._textActors().forEach(a => {
            a.remove_transition('translation-x');
            a.translation_x = 0;
        });
    }

    _onAuthPromptDestroyed() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        if (this._keymap)
            this._keymap.disconnectObject(this);
        if (this._inputSources)
            this._inputSources.disconnectObject(this);
        this._authPrompt = null;
        this._entry = null;
        this._box = null;
        this._capsIcon = null;
        this._layoutLabel = null;
        this._warning = null;
        this._keymap = null;
        this._inputSources = null;
        this._lastCapsStyle = null;
        this._lastLayoutStyle = null;
    }

    destroy(restoreEntry = true) {
        if (this._destroyed)
            return;
        this._destroyed = true;
        // Always disconnect signals regardless of _box state to prevent leaks.
        if (this._entry)
            this._entry.disconnectObject(this);
        if (this._keymap)
            this._keymap.disconnectObject(this);
        if (this._inputSources)
            this._inputSources.disconnectObject(this);
        if (this._authPrompt)
            this._authPrompt.disconnectObject(this);

        if (restoreEntry && this._box) {
            if (this._warning) {
                this._warning.remove_style_class_name('wack-caps-warning-hidden');
                delete this._warning._sync;
                this._warning._sync(false);
            }
            if (this._entry && this._entry.get_primary_icon() === this._box)
                this._entry.set_primary_icon(null);
            this._resetText();
            this._box.remove_transition('width');
            this._box.destroy();
        }
        this._warning = null;
        this._box = null;
        this._entry = null;
        this._authPrompt = null;
        this._keymap = null;
        this._inputSources = null;
    }
}

/**
 * Replaces GNOME 51's in-pill submit chevron with a password visibility eye
 * when Cupertino mode is active. The native spinner shares the same
 * default-button-well slot, so loading replaces the eye in place.
 */
export class PasswordEyeControl {
    constructor(authPrompt) {
        this._authPrompt = authPrompt;
        this._passwordEntry = authPrompt._passwordEntry ?? null;
        this._nativeButton = authPrompt._nextButton ?? null;
        this._defaultButtonWell = authPrompt._defaultButtonWell ?? null;
        this._spinner = authPrompt._spinner ?? null;
        this._eyeButton = null;
        this._active = false;
        this._destroyed = false;
        this._lastForegroundStyle = null;
        this._originalPeekIcon = this._passwordEntry ? this._passwordEntry.show_peek_icon : true;
        this._origUpdateEntry = null;
        this._wrappedUpdateEntry = null;
        this._install();
    }

    _install() {
        const authPrompt = this._authPrompt;
        if (!this._passwordEntry || !this._nativeButton || !this._defaultButtonWell || !this._spinner)
            return;

        if (typeof authPrompt.updateEntry === 'function') {
            this._origUpdateEntry = authPrompt.updateEntry;
            this._wrappedUpdateEntry = (...args) => {
                const result = this._origUpdateEntry.apply(authPrompt, args);
                if (!this._destroyed)
                    this._syncEntryMode();
                return result;
            };
            authPrompt.updateEntry = this._wrappedUpdateEntry;
        }

        this._passwordEntry.connectObject('notify::password-visible', () => this._syncEyeState(), this);
    }

    _ensureEyeButton() {
        if (this._eyeButton)
            return this._eyeButton;

        const eye = new St.Button({
            style_class: 'wack-cupertino-eye',
            style: this._lastForegroundStyle || null,
            accessible_name: _gs('Show password'),
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY,
            reactive: true,
            can_focus: false,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                style_class: 'wack-cupertino-eye-icon',
                icon_name: 'view-reveal-symbolic',
            }),
        });
        eye.connect('clicked', () => this._togglePasswordVisibility());
        eye.visible = false;
        eye.opacity = 0;
        this._defaultButtonWell.add_child(eye);
        this._eyeButton = eye;
        return eye;
    }

    setForegroundPalette(foregroundPalette) {
        if (this._destroyed)
            return;
        const style = foregroundPalette?.useDarkForeground
            ? (getPromptIndicatorStyle(foregroundPalette, 'eye') || null)
            : null;
        if (style === this._lastForegroundStyle)
            return;
        this._lastForegroundStyle = style;
        if (this._eyeButton)
            this._eyeButton.set_style(style);
    }

    _togglePasswordVisibility() {
        if (!this._active || this._destroyed || !this._passwordEntry)
            return;
        if (this._authPrompt._entry !== this._passwordEntry)
            return;

        this._passwordEntry.password_visible = !this._passwordEntry.password_visible;
    }

    _syncEyeState() {
        if (!this._eyeButton || !this._passwordEntry)
            return;

        const visible = Boolean(this._passwordEntry.password_visible);
        this._eyeButton.child.icon_name = visible
            ? 'view-conceal-symbolic'
            : 'view-reveal-symbolic';
        this._eyeButton.accessible_name = _gs(visible ? 'Hide password' : 'Show password');
    }

    setActive(active) {
        if (this._destroyed)
            return;

        active = Boolean(active);
        if (this._active === active) {
            if (active)
                this._syncEntryMode();
            return;
        }

        this._active = active;
        if (active) {
            if (this._passwordEntry)
                this._passwordEntry.show_peek_icon = false;
            this._ensureEyeButton();
            this._syncEntryMode();
        } else {
            this._restoreNativeButton();
            if (this._passwordEntry)
                this._passwordEntry.show_peek_icon = this._originalPeekIcon;
        }
    }

    _syncEntryMode() {
        if (!this._active ||
            this._authPrompt._entry !== this._passwordEntry) {
            this._restoreNativeButton();
            return;
        }

        this._showEyeButton();
    }

    _showEyeButton() {
        const authPrompt = this._authPrompt;
        const native = this._nativeButton;
        if (!authPrompt || !native)
            return;

        const eye = this._ensureEyeButton();
        if (authPrompt._nextButton !== eye) {
            eye.reactive = native.reactive;
            eye.visible = true;
            native.visible = false;
            native.reactive = false;
            authPrompt._nextButton = eye;

            if (authPrompt._defaultButtonWellActor === this._spinner) {
                eye.remove_all_transitions();
                eye.opacity = 0;
            } else {
                authPrompt.setActorInDefaultButtonWell?.(eye, false);
            }
        } else {
            eye.visible = true;
            if (authPrompt._defaultButtonWellActor !== this._spinner &&
                authPrompt._defaultButtonWellActor !== eye)
                authPrompt.setActorInDefaultButtonWell?.(eye, false);
        }

        this._syncEyeState();
    }

    _restoreNativeButton() {
        const authPrompt = this._authPrompt;
        const native = this._nativeButton;
        const eye = this._eyeButton;
        if (!authPrompt || !native)
            return;

        const wasEye = eye !== null && authPrompt._nextButton === eye;
        if (wasEye) {
            native.reactive = eye.reactive;
            authPrompt._nextButton = native;
        }

        if (eye) {
            eye.remove_all_transitions();
            eye.visible = false;
            eye.reactive = false;
            eye.opacity = 0;
        }

        native.visible = true;
        if (authPrompt._defaultButtonWellActor === this._spinner) {
            native.opacity = 0;
        } else if (wasEye) {
            authPrompt.setActorInDefaultButtonWell?.(native, false);
        } else if (authPrompt._defaultButtonWellActor === native) {
            native.opacity = 255;
        }

        if (this._passwordEntry && this._passwordEntry.password_visible)
            this._passwordEntry.password_visible = false;
    }

    destroy() {
        if (this._destroyed)
            return;

        this._active = false;
        if (this._nativeButton && this._nativeButton.get_parent())
            this._restoreNativeButton();
        else if (this._authPrompt)
            this._authPrompt._nextButton = this._nativeButton;

        if (this._passwordEntry) {
            this._passwordEntry.disconnectObject(this);
            if (this._passwordEntry.get_parent())
                this._passwordEntry.show_peek_icon = this._originalPeekIcon;
        }

        const authPrompt = this._authPrompt;
        if (authPrompt && this._wrappedUpdateEntry &&
            authPrompt.updateEntry === this._wrappedUpdateEntry)
            authPrompt.updateEntry = this._origUpdateEntry;

        if (this._eyeButton) {
            if (this._eyeButton.get_parent())
                this._eyeButton.destroy();
            this._eyeButton = null;
        }

        this._destroyed = true;
        this._lastForegroundStyle = null;
        this._origUpdateEntry = null;
        this._wrappedUpdateEntry = null;
        this._passwordEntry = null;
        this._nativeButton = null;
        this._spinner = null;
        this._defaultButtonWell = null;
        this._authPrompt = null;
    }
}

export function syncPasswordEye(authPrompt, active) {
    if (!authPrompt ||
        !authPrompt._entryArea ||
        !authPrompt._defaultButtonWell ||
        !authPrompt._nextButton ||
        !authPrompt._passwordEntry ||
        !authPrompt._spinner)
        return;

    if (!authPrompt._wackPasswordEye)
        authPrompt._wackPasswordEye = new PasswordEyeControl(authPrompt);
    authPrompt._wackPasswordEye.setActive(active);
}

export function destroyPasswordEye(authPrompt) {
    if (!authPrompt || !authPrompt._wackPasswordEye)
        return;

    authPrompt._wackPasswordEye.destroy();
    delete authPrompt._wackPasswordEye;
}

// Reuse gnome-shell's existing translation of the label we replace.
function _gs(msg) {
    return Gettext.domain('gnome-shell').gettext(msg);
}
