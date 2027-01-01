import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { WackCupertinoRestPrompt } from '../main/cupertinoPrompt.js';
import { _log, _setActorVisible, GDM_CROSSFADE_DURATION } from './gdmUtils.js';
import { VERTICAL_BOX } from '../main/mainUtils.js';
import { syncPasswordEye } from '../main/passwordField.js';

export class GdmAnimationController {
    constructor(gdmManager) {
        this._gdm = gdmManager;
        this._legacySuccessFadeRunning = false;
    }

    setLegacyPromptChrome(visible, animate = true) {
        const clock = this._gdm._clockManager ? this._gdm._clockManager.clockWrapper : null;
        const clockInstance = this._gdm._clockManager ? this._gdm._clockManager.clock : null;
        const dateMenu = (Main.panel && Main.panel.statusArea) ? Main.panel.statusArea.dateMenu : null;
        this._gdm._legacyPromptChromeVisible = visible;

        const currentMeta = this._gdm._currentWallpaperMetadata;
        const isCupertino = this._gdm._selectedPromptMode === 'cupertino' ||
            (currentMeta && currentMeta.lockscreenMode !== 'wack');

        if (clock && !this._gdm._verificationSucceeded) {
            if (isCupertino && !visible && clock.opacity === 255 && clock.scale_x === 1.0 && clock.scale_y === 1.0) {
                // In Cupertino mode with clock already presented at rest, keep the clock
                // uninterrupted and ensure its blur stays enabled continuously.
                if (clockInstance && clockInstance.setBlurEnabled)
                    clockInstance.setBlurEnabled(true);
            } else {
                clock.remove_all_transitions();
                if (clockInstance && clockInstance.setBlurEnabled)
                    clockInstance.setBlurEnabled(isCupertino || (!visible && !animate));
                if (animate) {
                    clock.ease({
                        opacity: visible ? 0 : 255,
                        scale_x: visible ? 0.7 : 1.0,
                        scale_y: visible ? 0.7 : 1.0,
                        duration: GDM_CROSSFADE_DURATION,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        onComplete: () => {
                            if ((isCupertino || !visible) && clockInstance && clockInstance.setBlurEnabled)
                                clockInstance.setBlurEnabled(true);
                        },
                    });
                } else {
                    clock.opacity = visible ? 0 : 255;
                    clock.scale_x = visible ? 0.7 : 1.0;
                    clock.scale_y = visible ? 0.7 : 1.0;
                    if (clockInstance && clockInstance.setBlurEnabled)
                        clockInstance.setBlurEnabled(isCupertino || !visible);
                }
            }
        }

        if (!dateMenu)
            return;

        if (visible) {
            if (dateMenu.menu?.isOpen)
                dateMenu.menu.close();
            if (dateMenu.menu) {
                dateMenu.menu.sourceActor = dateMenu;
                if (dateMenu.menu._boxPointer) {
                    dateMenu.menu._boxPointer.setSourceAlignment(0.5);
                    dateMenu.menu._boxPointer.setPosition(dateMenu, 0.5);
                }
            }
        }

        dateMenu.remove_all_transitions();
        if (!animate) {
            dateMenu.opacity = visible ? 255 : 0;
            if (visible)
                dateMenu.show();
            else
                dateMenu.hide();
            return;
        }

        if (visible) {
            dateMenu.opacity = 0;
            dateMenu.show();
            dateMenu.ease({
                opacity: 255,
                duration: GDM_CROSSFADE_DURATION,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            dateMenu.ease({
                opacity: 0,
                duration: GDM_CROSSFADE_DURATION,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => dateMenu.hide(),
            });
        }
    }

    resetLegacyPromptTransform() {
        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt)
            return;

        if (!this._legacySuccessFadeRunning)
            authPrompt.remove_all_transitions();
        authPrompt.set_pivot_point(0.5, 0.5);
        authPrompt.scale_x = 1;
        authPrompt.scale_y = 1;
        authPrompt.translation_x = 0;
        authPrompt.translation_y = 0;
    }

    animateLegacyPromptSuccessFadeOut(onComplete) {
        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt) {
            if (onComplete) onComplete();
            return;
        }

        if (this._legacySuccessFadeRunning) {
            if (onComplete) onComplete();
            return;
        }

        this.resetLegacyPromptTransform();
        authPrompt.visible = true;
        this._legacySuccessFadeRunning = true;
        authPrompt.remove_all_transitions();
        authPrompt.ease({
            opacity: 0,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._legacySuccessFadeRunning = false;
                authPrompt.visible = false;
                if (onComplete) onComplete();
            },
        });
    }

    animateLegacyPromptIn() {
        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt)
            return;

        if (this._gdm._legacyPromptAnimationState !== 'selection') {
            this.resetLegacyPromptTransform();
            authPrompt.opacity = 255;
            authPrompt.visible = true;
            return;
        }

        authPrompt.remove_all_transitions();
        authPrompt.visible = true;
        authPrompt.set_pivot_point(0.5, 0.5);

        authPrompt.opacity = 0;
        authPrompt.scale_x = 0.5;
        authPrompt.scale_y = 0.5;
        authPrompt.translation_x = 0;
        authPrompt.translation_y = 200;
        this._gdm._promptStyling?.setPromptBlurLive(true);
        authPrompt.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            translation_y: 0,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._gdm._promptStyling?.settlePromptStaticBlur();
            },
        });
    }

    animateSessionMenuButtonIn() {
        const btn = this._gdm._dialog?._sessionMenuButton;
        if (!btn) return;

        if (!btn.visible && this._gdm._dialog?._shouldShowSessionMenuButton && this._gdm._dialog._shouldShowSessionMenuButton())
            btn.visible = true;
        if (!btn.visible) return;

        btn.remove_all_transitions();
        btn.opacity = 0;
        btn.ease({
            opacity: 255,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    animateSessionMenuButtonOut() {
        const btn = this._gdm._dialog?._sessionMenuButton;
        if (!btn || !btn.visible) return;

        if (btn.close) btn.close();
        btn.remove_all_transitions();
        btn.ease({
            opacity: 0,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                _setActorVisible(btn, false, 0);
            },
        });
    }

    animateLegacyPromptOut(onComplete) {
        _log('[WACK/GdmManager] _animateLegacyPromptOut called');
        _setActorVisible(this._gdm._getLockscreenMessageActor(), false, 0);
        this.animateSessionMenuButtonOut();
        if (this._gdm._verificationSucceeded || this._gdm._legacyPromptAnimationState === 'success') {
            this.animateLegacyPromptSuccessFadeOut(onComplete);
            return;
        }

        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt) {
            _log('[WACK/GdmManager] _animateLegacyPromptOut: no authPrompt, bailing');
            if (onComplete) onComplete();
            return;
        }

        authPrompt.remove_all_transitions();
        authPrompt.visible = true;
        authPrompt.set_pivot_point(0.5, 0.5);

        authPrompt.ease({
            opacity: 0,
            scale_x: 0.5,
            scale_y: 0.5,
            translation_y: 200,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                _log('[WACK/GdmManager] _animateLegacyPromptOut: animation complete');
                this.resetLegacyPromptTransform();
                authPrompt.visible = false;
                authPrompt.opacity = 255;
                this._gdm._promptStyling?.disposePromptStaticBlur();
                if (onComplete) onComplete();
            },
        });
    }

    animateLegacyReturnToPicker() {
        this.animateSessionMenuButtonOut();
        _setActorVisible(this._gdm._getLockscreenMessageActor(), false, 0);
        this.setLegacyPromptChrome(false, true);
        this._gdm._setPromptBackgroundBlur(false, true);
        this._gdm._applyWallpaper(null, true, true);
        this._gdm._promptStyling?.disposePromptStaticBlur();

        const userSelection = this._gdm._dialog?._userSelectionBox;
        if (!userSelection)
            return;

        userSelection.remove_all_transitions();
        userSelection.opacity = 0;
        userSelection.show();
        this._gdm._positionUserList();
        this._gdm._powerButtons?.syncQuickSettingsVisibility();
        userSelection.ease({
            opacity: 255,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    animateCupertinoPromptOut(onComplete) {
        _log('[WACK/GdmManager] _animateCupertinoPromptOut called');
        this.animateSessionMenuButtonOut();
        if (this._gdm._verificationSucceeded || this._gdm._legacyPromptAnimationState === 'success') {
            if (onComplete) onComplete();
            return;
        }

        const authPrompt = this._gdm._dialog?._authPrompt;
        const messageActor = this._gdm._getLockscreenMessageActor();

        if (messageActor && messageActor.visible) {
            messageActor.remove_all_transitions();
            messageActor.ease({
                opacity: 0,
                duration: GDM_CROSSFADE_DURATION,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    _setActorVisible(messageActor, false, 0);
                },
            });
        }

        if (!authPrompt) {
            if (onComplete) onComplete();
            return;
        }

        authPrompt.remove_all_transitions();
        authPrompt.visible = true;
        authPrompt.ease({
            opacity: 0,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                _log('[WACK/GdmManager] _animateCupertinoPromptOut: animation complete');
                authPrompt.visible = false;
                authPrompt.opacity = 255;
                this._gdm._promptStyling?.disposePromptStaticBlur();
                if (onComplete) onComplete();
            },
        });
    }

    animateCupertinoPromptIn() {
        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt)
            return;

        if (this._gdm._legacyPromptAnimationState !== 'selection') {
            authPrompt.opacity = 255;
            authPrompt.visible = true;
            return;
        }

        authPrompt.remove_all_transitions();
        authPrompt.visible = true;
        authPrompt.opacity = 0;
        this._gdm._promptStyling?.setPromptBlurLive(true);
        authPrompt.ease({
            opacity: 255,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._gdm._promptStyling?.settlePromptStaticBlur();
            },
        });
    }

    animateCupertinoReturnToPicker() {
        this._gdm._applyWallpaper(null, true, true);
        this._gdm._promptStyling?.disposePromptStaticBlur();

        const userSelection = this._gdm._dialog?._userSelectionBox;
        if (!userSelection)
            return;

        userSelection.remove_all_transitions();
        userSelection.opacity = 0;
        userSelection.show();
        this._gdm._positionUserList();
        this._gdm._powerButtons?.syncQuickSettingsVisibility();
        userSelection.ease({
            opacity: 255,
            duration: GDM_CROSSFADE_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    onUserSelected() {
        _log('[WACK/GdmManager] _onUserSelected called');
        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt) return;
        if (authPrompt._entryArea && !authPrompt.has_style_class_name?.('wack-has-entry-area'))
            authPrompt.add_style_class_name('wack-has-entry-area');
        this._gdm._authState.selectUser(this._gdm._authState.isNotListed);
        this.animateSessionMenuButtonIn();
        this._gdm._powerButtons?.syncQuickSettingsVisibility();

        const selectedUser = this._gdm._dialog._user ? this._gdm._dialog._user.get_user_name() : null;
        this._gdm._applyWallpaper(selectedUser, true, true);

        this._gdm._selectedPromptMode = this._gdm._currentWallpaperMetadata?.lockscreenMode === 'wack'
            ? 'wack'
            : 'cupertino';
        this._gdm._setPromptBackgroundBlur(this._gdm._selectedPromptMode === 'wack');

        if (this._gdm._selectedPromptMode === 'wack') {
            this._gdm._teardownGdmAvatarOverride();
            authPrompt.translation_x = 0;
            authPrompt.translation_y = 0;
            authPrompt.add_style_class_name('wack-gdm-legacy-prompt');
            authPrompt.remove_style_class_name('wack-cupertino-prompt');
            if (authPrompt._message)
                authPrompt._message.remove_style_class_name('wack-cupertino-message');
            if (authPrompt._capsLockWarningLabel)
                authPrompt._capsLockWarningLabel.remove_style_class_name('wack-cupertino-caps-lock-warning');
            syncPasswordEye(authPrompt, false);
            this._gdm._clearCupertinoPromptBackground();
            _setActorVisible(this._gdm._getLockscreenMessageActor(), false, 0);
            this.setLegacyPromptChrome(true);
            this.animateLegacyPromptIn();
            this._gdm._startCursorBlink();
            return;
        }

        this.setLegacyPromptChrome(false);
        this._gdm._setupGdmAvatarOverride();
        if (this._gdm._avatarManager)
            this._gdm._avatarManager.wrapGdmAvatar();
        authPrompt.remove_style_class_name('wack-gdm-legacy-prompt');

        if (this._gdm._cupertinoRestPromptContainer) {
            const container = this._gdm._cupertinoRestPromptContainer;
            this._gdm._cupertinoRestPromptContainer = null;
            this._gdm._cupertinoRestPrompt = null;
            container.destroy();
        }

        const container = new St.BoxLayout({
            ...VERTICAL_BOX,
            style_class: 'wack-cupertino-rest',
            opacity: 0,
            visible: true,
        });
        this._gdm._cupertinoRestPromptContainer = container;
        container.set_position(-1000, -1000);
        const restPrompt = new WackCupertinoRestPrompt(this._gdm._dialog._user, this._gdm._extension);
        this._gdm._cupertinoRestPrompt = restPrompt;

        container.connectObject('destroy', () => {
            if (this._gdm._cupertinoRestPromptContainer === container)
                this._gdm._cupertinoRestPromptContainer = null;
        }, this);
        restPrompt.connectObject('destroy', () => {
            if (this._gdm._cupertinoRestPrompt === restPrompt)
                this._gdm._cupertinoRestPrompt = null;
        }, this);

        if (this._gdm._avatarManager && this._gdm._avatarManager._lastAvatarColor) {
            restPrompt.updateVisuals(this._gdm._avatarManager._lastAvatarColor);
        }
        container.add_child(restPrompt);
        this._gdm._dialog.add_child(container);

        authPrompt.scale_x = 1;
        authPrompt.scale_y = 1;
        authPrompt.set_pivot_point(0, 0);
        authPrompt.add_style_class_name('wack-cupertino-prompt');
        syncPasswordEye(authPrompt, true);

        if (authPrompt._message) {
            authPrompt._message.add_style_class_name('wack-cupertino-message');
        }
        if (authPrompt._capsLockWarningLabel) {
            authPrompt._capsLockWarningLabel.add_style_class_name('wack-cupertino-caps-lock-warning');
        }

        const uw = authPrompt._userWell?.get_child();
        if (uw) {
            if (uw._avatar) uw._avatar.opacity = 255;
            if (uw._avatarButton) {
                uw._avatarButton.opacity = 255;
                uw._avatarButton.visible = true;
            }
        }

        // Apply theme synchronously to newly initialized prompt actors
        const theme = this._gdm._wallpaperManager?.themeStore?.peek(selectedUser) ?? null;
        if (theme && this._gdm._promptStyling) {
            this._gdm._promptStyling.applyTheme(theme);
        }

        this._gdm._updateLockscreenMessage();
        this._gdm._positionAuthPrompt();
        this._gdm._startCursorBlink();

        this.animateCupertinoPromptIn();
    }

    onReset() {
        this._legacySuccessFadeRunning = false;
        this._gdm._stopCursorBlink();
        _log('[WACK/GdmManager] _onReset called');
        this._gdm._isNotListed = false;

        const authPrompt = this._gdm._dialog?._authPrompt;
        if (!authPrompt) return;

        this._gdm._setPromptBackgroundBlur(false, false);
        if (this._gdm._selectedPromptMode === 'wack') {
            this.setLegacyPromptChrome(false, false);
            this._gdm._teardownGdmAvatarOverride();
        }
        this._gdm._selectedPromptMode = 'cupertino';

        if (this._gdm._cupertinoRestPromptContainer) {
            const container = this._gdm._cupertinoRestPromptContainer;
            this._gdm._cupertinoRestPromptContainer = null;
            this._gdm._cupertinoRestPrompt = null;
            container.destroy();
        }
        this._gdm._lastWellH = undefined;
        this._gdm._lastYCenterFraction = undefined;

        authPrompt.translation_x = 0;
        authPrompt.translation_y = 0;
        authPrompt.scale_x = 1;
        authPrompt.scale_y = 1;
        authPrompt.set_pivot_point(0, 0);
        authPrompt.opacity = 0;

        _setActorVisible(this._gdm._getLockscreenMessageActor(), false, 0);
        if (this._gdm._dialog?._sessionMenuButton)
            _setActorVisible(this._gdm._dialog._sessionMenuButton, false, 0);

        authPrompt.remove_style_class_name('wack-cupertino-prompt');
        authPrompt.remove_style_class_name('wack-gdm-legacy-prompt');
        syncPasswordEye(authPrompt, false);
        this._gdm._clearCupertinoPromptBackground();

        if (authPrompt._message) {
            authPrompt._message.remove_style_class_name('wack-cupertino-message');
        }
        if (authPrompt._capsLockWarningLabel) {
            authPrompt._capsLockWarningLabel.remove_style_class_name('wack-cupertino-caps-lock-warning');
        }

        this._gdm._applyWallpaper(null, true, true);
        this._gdm._authState.reset('onReset');
    }
}
