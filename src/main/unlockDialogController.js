import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    PROMPT_BLUR_RADIUS,
    BACKGROUND_BLURRING_BRIGHTNESS,
    NOTIF_BLUR_RADIUS,
    NOTIF_BLUR_NAME,
    CUPERTINO_UNLOCK_PANEL_FADE,
    CUPERTINO_UNLOCK_TSO_DELAY,
} from './constants.js';
import { UnlockSequenceState } from './unlockState.js';
import { applyClockAnimation, applyPromptAnimation } from './anims.js';
import { _setActorVisible } from './mainUtils.js';
import { PasswordIndicators, connectFailureShake, syncPasswordEye, destroyPasswordEye } from './passwordField.js';
import { createKawaseBlurEffect, KawaseBlurEffect } from './kawaseBlurEffect.js';
import { isLiveLockscreenVideoActive } from './liveLockscreenHelper.js';
import { _setShellMain } from './liveLockscreenHelper.js';

export { UnlockSequenceState };

class UnlockSequenceController {
    constructor(extension) {
        this._extension = extension;
        this.state = UnlockSequenceState.IDLE;
        this._sessionModeOverridden = false;
        this.preparationTimeoutId = null;
        this.finishTimeoutId = null;
        this.finishFallbackId = null;
        this.windowFadeContainer = null;
    }

    start(onComplete, origFinish, dialog, lockDialogGroup) {
        // Capture snapshots immediately before any timeouts or session mode changes.
        // Splicing removes them from global so they cannot be reused or race with wack-shell.
        const capturedSnapshots = Array.isArray(global.wack_window_snapshots)
            ? global.wack_window_snapshots.splice(0)
            : [];

        this._cancelPendingTimers();

        if (this.windowFadeContainer) {
            this.windowFadeContainer.destroy();
            this.windowFadeContainer = null;
        }

        this.state = UnlockSequenceState.PREPARING;

        if (Main.panel && Main.panel.get_stage()) {
            Main.panel.remove_all_transitions();
            Main.panel.ease({
                opacity: 0,
                duration: CUPERTINO_UNLOCK_PANEL_FADE,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        this.preparationTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CUPERTINO_UNLOCK_TSO_DELAY, () => {
            this.preparationTimeoutId = null;
            this._runSnapshotAnimation(capturedSnapshots, onComplete, origFinish, dialog, lockDialogGroup);
            return GLib.SOURCE_REMOVE;
        });
    }

    _runSnapshotAnimation(capturedSnapshots, onComplete, origFinish, dialog, lockDialogGroup) {
        this.state = UnlockSequenceState.SNAPSHOT_ANIMATING;
        this._extension._themeManager.tempSessionModeOverride();
        this._sessionModeOverridden = true;

        const duration = this._extension._cupertinoUnlockFadeDuration;
        const mode = Clutter.AnimationMode.EASE_OUT_QUAD;
        const panel = Main.panel;

        if (panel && panel.get_stage()) {
            panel.remove_all_transitions();
            const panelHeight = panel.height || 60;
            panel.translation_y = -panelHeight;
            panel.opacity = 255;
            panel.ease({ translation_y: 0, duration, mode });
        }

        if (capturedSnapshots.length > 0 && lockDialogGroup)
            this._createWindowFadeActors(capturedSnapshots, dialog, lockDialogGroup, duration, mode);

        const clockLayoutMgr = this._extension._clockLayoutManager;
        const clockWrapper = clockLayoutMgr ? clockLayoutMgr.clockWrapper : null;
        const hintContainer = clockLayoutMgr ? clockLayoutMgr.hintContainer : null;
        const wallpaperMgr = this._extension._wallpaperManager;
        const customOverlay = wallpaperMgr ? wallpaperMgr.customWallpaperOverlay : null;
        const liveWrappers = this._collectLiveWrappers(dialog);

        const actorsToFade = [clockWrapper, hintContainer, this._extension._mainBox, customOverlay, ...liveWrappers].filter(a => a != null);
        actorsToFade.forEach(actor => {
            if (actor.get_stage && actor.get_stage())
                actor.ease({ opacity: 0, duration, mode });
        });

        this.finishTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration, () => {
            this.finishTimeoutId = null;
            this._beginFinish(onComplete, origFinish);
            return GLib.SOURCE_REMOVE;
        });
    }

    _createWindowFadeActors(capturedSnapshots, dialog, lockDialogGroup, duration, mode) {
        const stageWidth = global.stage.width;
        const stageHeight = global.stage.height;

        this.windowFadeContainer = new Clutter.Actor({
            width: stageWidth,
            height: stageHeight,
        });

        lockDialogGroup.add_child(this.windowFadeContainer);
        lockDialogGroup.set_child_above_sibling(this.windowFadeContainer, dialog);

        const STAGGER_MS = 16;
        capturedSnapshots.forEach((snapshot, index) => {
            const actor = new Clutter.Actor({
                content: snapshot.content,
                x: snapshot.rect.x,
                y: snapshot.rect.y,
                width: snapshot.rect.width,
                height: snapshot.rect.height,
                opacity: 0,
            });

            const w = Math.max(1, snapshot.rect.width);
            const h = Math.max(1, snapshot.rect.height);
            const pivotX = (stageWidth / 2 - snapshot.rect.x) / w;
            const pivotY = (stageHeight / 2 - snapshot.rect.y) / h;
            actor.set_pivot_point(pivotX, pivotY);

            actor.scale_x = 0.92;
            actor.scale_y = 0.92;

            this.windowFadeContainer.add_child(actor);

            const revIndex = capturedSnapshots.length - 1 - index;
            const delay = revIndex * STAGGER_MS;

            actor.ease({
                scale_x: 1.0,
                scale_y: 1.0,
                opacity: 255,
                duration: duration - delay,
                delay,
                mode,
            });
        });
    }

    _collectLiveWrappers(dialog) {
        // Collect LiveLockScreen video wrapper actors from _backgroundGroup.
        // Detection: actors that carry 'lockscreen-extension-blur' (LLS's own effect name)
        // or whose window children are titled 'LLS-Player-*'.
        // We only fade opacity — GNOME session mode switching triggers LLS's disable()
        // which kills the player process and removes the actors itself.
        const liveWrappers = [];
        if (!dialog || !dialog._backgroundGroup)
            return liveWrappers;

        for (const widget of dialog._backgroundGroup) {
            if (widget.get_effect('lockscreen-extension-blur') ||
                widget.get_children().some(child => {
                    const metaWin = child.get_meta_window ? child.get_meta_window() : null;
                    return metaWin && metaWin.get_title &&
                        metaWin.get_title().startsWith('LLS-Player-');
                })) {
                liveWrappers.push(widget);
            }
        }
        return liveWrappers;
    }

    _beginFinish(onComplete, origFinish) {
        this.state = UnlockSequenceState.FINISHING;

        let completed = false;
        const completeOnce = () => {
            if (completed)
                return;
            completed = true;
            this._completeFinish(onComplete);
        };

        origFinish(completeOnce);

        if (!completed) {
            this.finishFallbackId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                this.finishFallbackId = null;
                completeOnce();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _completeFinish(onComplete) {
        if (this.finishFallbackId) {
            GLib.source_remove(this.finishFallbackId);
            this.finishFallbackId = null;
        }

        if (this._sessionModeOverridden) {
            this._extension._themeManager.restoreSessionMode();
            this._sessionModeOverridden = false;
        }

        if (this.windowFadeContainer) {
            this.windowFadeContainer.remove_all_transitions();
            this.windowFadeContainer.destroy();
            this.windowFadeContainer = null;
        }

        if ((!this._extension._dialogUnavailable && this._extension._dialog) &&
            this._extension._wallpaperManager && this._extension._wallpaperManager.customWallpaperOverlay) {
            this._extension._wallpaperManager.customWallpaperOverlay.remove_all_transitions();
            this._extension._wallpaperManager.customWallpaperOverlay.destroy();
            this._extension._wallpaperManager.customWallpaperOverlay = null;
        }

        if (global.wack_window_snapshots)
            delete global.wack_window_snapshots;

        this.state = UnlockSequenceState.COMPLETED;
        onComplete();
        this.state = UnlockSequenceState.IDLE;
    }

    abort() {
        this._cancelPendingTimers();

        if (this._sessionModeOverridden) {
            this._extension._themeManager.restoreSessionMode();
            this._sessionModeOverridden = false;
        }

        if (this.windowFadeContainer) {
            this.windowFadeContainer.remove_all_transitions();
            this.windowFadeContainer.destroy();
            this.windowFadeContainer = null;
        }

        this.state = UnlockSequenceState.IDLE;
    }

    _cancelPendingTimers() {
        if (this.preparationTimeoutId) {
            GLib.source_remove(this.preparationTimeoutId);
            this.preparationTimeoutId = null;
        }

        if (this.finishTimeoutId) {
            GLib.source_remove(this.finishTimeoutId);
            this.finishTimeoutId = null;
        }

        if (this.finishFallbackId) {
            GLib.source_remove(this.finishFallbackId);
            this.finishFallbackId = null;
        }
    }
}

export class UnlockDialogController {
    constructor(extension) {
        this._extension = extension;
        _setShellMain(Main);
        this.origUpdateBgEffects = null;
        this.origUpdateBackgrounds = null;
        this.origUpdateUserSwitchVisibility = null;
        this.origFinish = null;
        this.origSetTransitionProgress = null;
        this.origEnsureAuthPrompt = null;
        this._unlockSequence = new UnlockSequenceController(extension);
    }

    _setupBackgroundGroupKawase(dialog) {
        if (!dialog || !dialog._backgroundGroup)
            return;

        _setShellMain(Main);
        const isLive = isLiveLockscreenVideoActive(dialog, this._extension);

        for (const widget of dialog._backgroundGroup) {
            for (const effectName of ['blur', 'lockscreen-extension-blur']) {
                const effect = widget.get_effect(effectName);
                if (effect && !(effect instanceof KawaseBlurEffect)) {
                    widget.remove_effect(effect);
                    const kawase = createKawaseBlurEffect({
                        radius: 0,
                        brightness: 1.0,
                        live: effectName === 'lockscreen-extension-blur' ? isLive : false,
                    });
                    kawase.name = effectName;
                    widget.add_effect(kawase);
                }
            }

            if (!widget.get_effect('blur') && !widget.get_effect('lockscreen-extension-blur')) {
                const hasPlayerWin = typeof widget.get_children === 'function' &&
                    widget.get_children().some(child => {
                        const metaWin = child.get_meta_window ? child.get_meta_window() : null;
                        const title = metaWin && metaWin.get_title ? metaWin.get_title() : '';
                        return title.startsWith('LLS-Player-');
                    });
                if (hasPlayerWin) {
                    const kawase = createKawaseBlurEffect({
                        radius: 0,
                        brightness: 1.0,
                        live: isLive,
                    });
                    kawase.name = 'lockscreen-extension-blur';
                    widget.add_effect(kawase);
                }
            }
        }
    }

    _onBackgroundGroupChildAdded(dialog) {
        this._setupBackgroundGroupKawase(dialog);
        this.syncLiveBlur(dialog);
        const adjustment = dialog._adjustment;
        const progress = adjustment ? adjustment.value : 0;
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const isCupertino = this._extension._lockscreenMode === 'cupertino';
        const globalBlur = isCupertino ? 0 : PROMPT_BLUR_RADIUS * scaleFactor * progress;
        const globalBrightness = isCupertino ? 1.0 : 1.0 - (1.0 - BACKGROUND_BLURRING_BRIGHTNESS) * progress;
        for (const widget of dialog._backgroundGroup) {
            for (const effectName of ['blur', 'lockscreen-extension-blur']) {
                const effect = widget.get_effect(effectName);
                if (effect) effect.set({ radius: globalBlur, brightness: globalBrightness });
            }
        }
    }

    syncLiveBlur(dialog, forceVal = null) {
        _setShellMain(Main);
        const resolvedDialog = dialog !== null && dialog !== undefined
            ? dialog
            : this._extension._dialog;
        const isLive = forceVal !== null
            ? Boolean(forceVal)
            : isLiveLockscreenVideoActive(resolvedDialog, this._extension);

        const currentDialog = resolvedDialog;
        if (currentDialog && currentDialog._backgroundGroup) {
            for (const widget of currentDialog._backgroundGroup) {
                const effect = widget.get_effect('lockscreen-extension-blur');
                if (effect instanceof KawaseBlurEffect)
                    effect.live = isLive;
            }
        }

        const clock = (dialog && dialog._clock) ||
            (this._extension._dialog && this._extension._dialog._clock) ||
            this._extension._clock;
        if (clock && clock.setBlurLive)
            clock.setBlurLive(isLive);

        if (this._extension._promptStyling && this._extension._promptStyling.setBlurLive)
            this._extension._promptStyling.setBlurLive(isLive);

        if (this._extension._notifManager && this._extension._notifManager.setBlurLive)
            this._extension._notifManager.setBlurLive(isLive);
    }

    get finishTimeoutId() { return this._unlockSequence.finishTimeoutId; }
    get finishFallbackId() { return this._unlockSequence.finishFallbackId; }
    get windowFadeContainer() { return this._unlockSequence.windowFadeContainer; }
    get unlockSequenceState() { return this._unlockSequence.state; }

    _setupAuthPrompt(authPrompt) {
        if (!authPrompt) return;

        if (authPrompt.setMessage && !authPrompt._wackOrigSetMessage) {
            authPrompt._wackOrigSetMessage = authPrompt.setMessage.bind(authPrompt);
            // Pass every argument through: GNOME 50 adds wiggleParameters.
            authPrompt.setMessage = (...args) => {
                authPrompt._wackOrigSetMessage(...args);
                if (this._extension._promptStyling)
                    this._extension._promptStyling.updatePromptMessageStyle();
            };
        }

        if (authPrompt._entryArea)
            authPrompt.add_style_class_name('wack-has-entry-area');

        connectFailureShake(authPrompt, this,
            () => this._extension._lockscreenMode === 'cupertino');
        this.syncPasswordIndicators(authPrompt);
        syncPasswordEye(authPrompt, this._extension._lockscreenMode === 'cupertino');
        const palette = this._extension._promptStyling?._lastPromptPalette;
        if (palette && authPrompt._wackPasswordEye?.setForegroundPalette)
            authPrompt._wackPasswordEye.setForegroundPalette(palette);

        if (this._extension._lockscreenMode === 'cupertino') {
            if (authPrompt._message) {
                authPrompt._message.add_style_class_name('wack-cupertino-message');
            }
            if (this._extension._promptStyling)
                this._extension._promptStyling.updatePromptMessageStyle();
        }
    }

    syncPasswordIndicators(authPrompt = null) {
        const dialog = this._extension._dialog;
        if (authPrompt === null) {
            if (dialog) {
                authPrompt = dialog._authPrompt;
                if (!authPrompt && dialog._promptBox)
                    authPrompt = dialog._promptBox._authPrompt;
            }
        }
        if (!authPrompt)
            return;

        const enabled = this._extension._settings
            ? this._extension._settings.get_boolean('password-indicators')
            : false;
        if (enabled && !authPrompt._wackIndicators) {
            authPrompt._wackIndicators = new PasswordIndicators(authPrompt, {
                compactShift: Boolean(authPrompt._entryArea),
            });
            const palette = this._extension._promptStyling?._lastPromptPalette;
            if (palette)
                authPrompt._wackIndicators.setForegroundStyle(palette);
        } else if (!enabled && authPrompt._wackIndicators) {
            authPrompt._wackIndicators.destroy();
            delete authPrompt._wackIndicators;
        }
    }

    install(dialog, lockDialogGroup) {
        _setShellMain(Main);
        // AuthPrompt lifecycle & PAM message intercept
        if (dialog._ensureAuthPrompt) {
            this.origEnsureAuthPrompt = dialog._ensureAuthPrompt.bind(dialog);
            dialog._ensureAuthPrompt = () => {
                const hadAuthPrompt = !!dialog._authPrompt;
                this.origEnsureAuthPrompt();
                if (!hadAuthPrompt && dialog._authPrompt) {
                    this._setupAuthPrompt(dialog._authPrompt);
                }
            };
        }
        if (dialog._authPrompt) {
            this._setupAuthPrompt(dialog._authPrompt);
        }

        // Background effects override
        if (dialog._updateBackgrounds) {
            this.origUpdateBackgrounds = dialog._updateBackgrounds.bind(dialog);
            dialog._updateBackgrounds = () => {
                this.origUpdateBackgrounds();
                this._setupBackgroundGroupKawase(dialog);
                this.syncLiveBlur(dialog);
                if (dialog._updateBackgroundEffects)
                    dialog._updateBackgroundEffects();
            };
        }

        if (dialog._updateBackgroundEffects) {
            this.origUpdateBgEffects = dialog._updateBackgroundEffects.bind(dialog);
            dialog._updateBackgroundEffects = () => {
                this._setupBackgroundGroupKawase(dialog);
                for (const widget of dialog._backgroundGroup) {
                    for (const effectName of ['blur', 'lockscreen-extension-blur']) {
                        const effect = widget.get_effect(effectName);
                        if (effect) effect.set({ brightness: 1.0, radius: 0 });
                    }
                }
                if (this._extension._wallpaperManager && this._extension._wallpaperManager.customWallpaperOverlay) {
                    this._extension._wallpaperManager.setCustomWallpaperBlur(0, 1.0);
                }
            };
            dialog._updateBackgroundEffects();
        }

        if (dialog._backgroundGroup) {
            dialog._backgroundGroup.connectObject(
                'child-added', () => this._onBackgroundGroupChildAdded(dialog),
                'child-removed', () => this.syncLiveBlur(dialog),
                this
            );
        }
        this._setupBackgroundGroupKawase(dialog);
        this.syncLiveBlur(dialog);

        // User switch visibility override
        this.origUpdateUserSwitchVisibility = dialog._updateUserSwitchVisibility.bind(dialog);
        dialog._updateUserSwitchVisibility = () => {
            this.origUpdateUserSwitchVisibility();
            if (this._extension._lockscreenMode === 'cupertino' && dialog._otherUserButton) {
                dialog._otherUserButton.visible = false;
            }
        };
        dialog._updateUserSwitchVisibility();

        // Finish intercept for Cupertino fade-out
        this.origFinish = dialog.finish.bind(dialog);
        dialog.finish = (onComplete) => {
            const isCupertino = this._extension._lockscreenMode === 'cupertino';
            if (isCupertino && this._extension._cupertinoUnlockFade) {
                this._unlockSequence.start(onComplete, this.origFinish, dialog, lockDialogGroup);
            } else {
                this.origFinish(onComplete);
            }
        };

        // NotificationsBox changes tracking
        if (dialog._notificationsBox) {
            dialog._notificationsBox.connectObject(
                'notify::height', () => {
                    if (this._extension._clockLayoutManager)
                        this._extension._clockLayoutManager.positionHint();
                    if (this._extension._notifManager)
                        this._extension._notifManager.positionOverflow();
                },
                'notify::visible', () => {
                    if (this._extension._clockLayoutManager)
                        this._extension._clockLayoutManager.positionHint();
                    if (this._extension._notifManager)
                        this._extension._notifManager.positionOverflow();
                },
                this
            );
        }

        dialog.connectObject('destroy', () => {
            this.onDialogDestroyed();
        }, this);

        // Core transition logic intercept
        this.origSetTransitionProgress = dialog._setTransitionProgress.bind(dialog);
        dialog._setTransitionProgress = (progress) => {
            if (!this.origSetTransitionProgress) return;
            this.origSetTransitionProgress(progress);

            if (dialog._clock && dialog._clock.setBlurEnabled) {
                // In Cupertino mode the clock stays visible at all times, so
                // keep the blur effect enabled regardless of transition progress.
                // For other modes, disable blur mid-swipe to avoid artefacts.
                const isCupertino = this._extension._lockscreenMode === 'cupertino';
                dialog._clock.setBlurEnabled(isCupertino || progress === 0);
            }

            const isNowActive = this._extension._promptActive;

            if (isNowActive && !this._extension._wasPromptActive) {
                this._extension._onPromptShow();
                const origEase = dialog._adjustment.ease;
                dialog._adjustment.ease = () => { };
                dialog._showPrompt();
                dialog._adjustment.ease = origEase;
            } else if (!isNowActive && this._extension._wasPromptActive) {
                this._extension._onPromptHide();
                const origEase = dialog._adjustment.ease;
                dialog._adjustment.ease = () => { };
                dialog._showClock();
                dialog._adjustment.ease = origEase;
            }
            this._extension._wasPromptActive = isNowActive;

            const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const isCupertino = this._extension._lockscreenMode === 'cupertino';
            const globalBlur = isCupertino ? 0 : PROMPT_BLUR_RADIUS * scaleFactor * progress;
            const globalBrightness = isCupertino ? 1.0 : 1.0 - (1.0 - BACKGROUND_BLURRING_BRIGHTNESS) * progress;

            for (const widget of dialog._backgroundGroup) {
                for (const effectName of ['blur', 'lockscreen-extension-blur']) {
                    const effect = widget.get_effect(effectName);
                    if (effect) effect.set({ radius: globalBlur, brightness: globalBrightness });
                }
            }
            if (this._extension._wallpaperManager) {
                this._extension._wallpaperManager.setCustomWallpaperBlur(globalBlur, globalBrightness);
            }

            const hasNotifs = this._extension._notifManager.hasVisibleNotifs();
            const cardBlur = hasNotifs ? NOTIF_BLUR_RADIUS * (1 - progress) : 0;

            if (this._extension._notifManager._notifBox && this._extension._notifManager._notifBox._notificationBox) {
                for (let child = this._extension._notifManager._notifBox._notificationBox.get_first_child(); child !== null; child = child.get_next_sibling()) {
                    let effect = child.get_effect(NOTIF_BLUR_NAME);
                    if (effect) {
                        effect.set({ radius: cardBlur });
                        effect.set_enabled(cardBlur > 0.5);
                    }
                }
                for (const msg of this._extension._notifManager._notifBox._players.values()) {
                    let effect = msg.get_effect(NOTIF_BLUR_NAME);
                    if (effect) {
                        effect.set({ radius: cardBlur });
                        effect.set_enabled(cardBlur > 0.5);
                    }
                }
            }

            if (!isCupertino && this._extension._notifManager) {
                this._extension._notifManager.updateCardTransition(progress);
            }

            const notifOpacity = hasNotifs ? Math.round(255 * (1 - progress)) : 0;
            const clockLayoutMgr = this._extension._clockLayoutManager;
            const hintContainer = clockLayoutMgr ? clockLayoutMgr.hintContainer : null;

            if (hintContainer) {
                hintContainer.opacity = isCupertino ? notifOpacity : (progress > 0 ? 0 : 255);
            }

            if (isCupertino) {
                const authPrompt = dialog._authPrompt ||
                    (dialog._promptBox ? dialog._promptBox._authPrompt : null);
                const mainBox = authPrompt ? authPrompt._mainBox : null;
                const cupertinoMgr = this._extension._cupertinoPromptManager;
                const restPromptContainer = cupertinoMgr ? cupertinoMgr.restPromptContainer : null;
                const restPrompt = cupertinoMgr ? cupertinoMgr.restPrompt : null;

                if (restPromptContainer) {
                    if (hasNotifs && progress === 0) {
                        restPromptContainer.opacity = 0;
                        restPromptContainer.visible = false;
                    } else {
                        const targetOpacity = hasNotifs ? Math.round(255 * progress) : 255;
                        restPromptContainer.opacity = targetOpacity;
                        restPromptContainer.visible = targetOpacity > 0;
                        const subOpacity = Math.round(255 * (1 - progress));
                        if (restPrompt) {
                            if (restPrompt._hintBoxWrapper) {
                                restPrompt._hintBoxWrapper.opacity = subOpacity;
                            }
                            const nameLabel = restPrompt._userWell && restPrompt._userWell.get_child()
                                ? restPrompt._userWell.get_child()._label
                                : null;
                            if (nameLabel) nameLabel.opacity = subOpacity;
                        }
                    }
                }

                if (restPrompt && restPrompt._avatarButton) {
                    const shouldBeClickable = progress > 0;
                    if (shouldBeClickable) {
                        restPrompt._avatarButton.add_style_class_name('wack-avatar-clickable');
                    } else {
                        restPrompt._avatarButton.remove_style_class_name('wack-avatar-clickable');
                    }
                    restPrompt._avatarButton.reactive = shouldBeClickable;
                    if (!shouldBeClickable) restPrompt._avatarButton.hover = false;
                }

                if (this._extension._promptActor) {
                    this._extension._promptActor.set({ opacity: Math.round(255 * progress), scale_x: 1, scale_y: 1, translation_y: 0 });
                    this._extension._promptActor.visible = progress > 0;
                }

                if (mainBox) mainBox.opacity = Math.round(255 * progress);

                const messageActor = this._extension._getLockscreenMessageActor();
                const messageManager = this._extension._messageManager;
                const messageLabel = (messageManager && messageManager.label)
                    ? messageManager.label
                    : this._extension._lockscreenMessageLabel;
                if (messageActor && messageLabel) {
                    if (hasNotifs && progress === 0) {
                        _setActorVisible(messageActor, false, 0);
                    } else {
                        const targetOpacity = hasNotifs ? Math.round(255 * progress) : 255;
                        _setActorVisible(messageActor,
                            targetOpacity > 0 && messageLabel.text !== '',
                            targetOpacity);
                    }
                }

                if (this._extension._notifManager._notifBox) {
                    this._extension._notifManager._notifBox.opacity = notifOpacity;
                    this._extension._notifManager._notifBox.visible = notifOpacity > 0;
                }

                if (progress === 0) {
                    this._extension._notifManager.enforceCardLimit(this._extension._notifManager._notifBox);
                    if (cupertinoMgr)
                        cupertinoMgr.updateCupertinoRestState();
                }
            } else {
                applyClockAnimation(
                    this._extension._clockAnimation,
                    clockLayoutMgr ? clockLayoutMgr.clockWrapper : null,
                    dialog._clock,
                    progress,
                    this._extension._getClockAnimationParams(),
                    this._extension._animationState
                );
                applyPromptAnimation(this._extension._promptAnimation, this._extension._promptActor, progress);

                if (this._extension._notifManager._notifBox) this._extension._notifManager._notifBox.opacity = 255;
                if (progress === 0) this._extension._notifManager.enforceCardLimit(this._extension._notifManager._notifBox);
            }
        };
    }

    onDialogDestroyed() {
        this.origUpdateBgEffects = null;
        this.origUpdateBackgrounds = null;
        this.origUpdateUserSwitchVisibility = null;
        this.origFinish = null;
        this.origSetTransitionProgress = null;
        this.origEnsureAuthPrompt = null;
        this._unlockSequence.abort();
        if (global.wack_window_snapshots)
            delete global.wack_window_snapshots;
    }

    uninstall(dialog) {
        if (!dialog || this._extension._dialogUnavailable) {
            this.onDialogDestroyed();
            return;
        }
        if (dialog && this.origUpdateBackgrounds) {
            dialog._updateBackgrounds = this.origUpdateBackgrounds;
            this.origUpdateBackgrounds = null;
        }

        if (dialog && this.origUpdateBgEffects) {
            dialog._updateBackgroundEffects = this.origUpdateBgEffects;
            this.origUpdateBgEffects = null;
        }

        if (dialog && dialog._backgroundGroup) {
            dialog._backgroundGroup.disconnectObject(this);
            for (const widget of dialog._backgroundGroup) {
                const effect = widget.get_effect('blur');
                if (effect instanceof KawaseBlurEffect) {
                    widget.remove_effect(effect);
                    const nativeBlur = new Shell.BlurEffect({ name: 'blur' });
                    widget.add_effect(nativeBlur);
                }
                const liveEffect = widget.get_effect('lockscreen-extension-blur');
                if (liveEffect instanceof KawaseBlurEffect) {
                    widget.remove_effect(liveEffect);
                    const nativeBlur = new Shell.BlurEffect({ name: 'lockscreen-extension-blur' });
                    widget.add_effect(nativeBlur);
                }
            }
            if (dialog._updateBackgroundEffects)
                dialog._updateBackgroundEffects();
        }
        this.syncLiveBlur(dialog, false);

        if (dialog && this.origUpdateUserSwitchVisibility) {
            dialog._updateUserSwitchVisibility = this.origUpdateUserSwitchVisibility;
            this.origUpdateUserSwitchVisibility = null;
        }

        if (dialog && this.origFinish) {
            dialog.finish = this.origFinish;
            this.origFinish = null;
        }

        if (dialog && this.origSetTransitionProgress) {
            dialog._setTransitionProgress = this.origSetTransitionProgress;
            this.origSetTransitionProgress = null;
        }

        if (dialog && this.origEnsureAuthPrompt) {
            dialog._ensureAuthPrompt = this.origEnsureAuthPrompt;
            this.origEnsureAuthPrompt = null;
        }

        const authPrompt = dialog
            ? (dialog._authPrompt || (dialog._promptBox ? dialog._promptBox._authPrompt : null))
            : null;
        if (authPrompt)
            authPrompt.remove_style_class_name('wack-has-entry-area');
        if (authPrompt && authPrompt._wackOrigSetMessage) {
            authPrompt.setMessage = authPrompt._wackOrigSetMessage;
            delete authPrompt._wackOrigSetMessage;
        }
        if (authPrompt && authPrompt._userVerifier)
            authPrompt._userVerifier.disconnectObject(this);
        if (authPrompt && authPrompt._wackIndicators) {
            authPrompt._wackIndicators.destroy();
            delete authPrompt._wackIndicators;
        }
        if (authPrompt)
            destroyPasswordEye(authPrompt);

        if (dialog && dialog._notificationsBox) {
            dialog._notificationsBox.disconnectObject(this);
        }

        if (dialog) {
            dialog.disconnectObject(this);
        }

        this._unlockSequence.abort();
        if (global.wack_window_snapshots)
            delete global.wack_window_snapshots;
    }
}
