import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Gettext from 'gettext';
import { getPromptIndicatorStyle } from './colorUtils.js';

// Damped macOS-style shake, in px. Each step is one ease of SHAKE_STEP_MS.
const SHAKE_OFFSETS = [-12, 10, -7, 4, -2, 0];
const SHAKE_STEP_MS = 55;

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
