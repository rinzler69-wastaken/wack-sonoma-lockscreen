import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    CUPERTINO_PROMPT_VERTICAL_FRACTION,
} from '../main/constants.js';
import { _log, _logError, _setActorVisible, GDM_CROSSFADE_DURATION } from './gdmUtils.js';
import { GdmClockManager } from './gdmClockManager.js';
import { GdmWallpaperManager } from './gdmWallpaperManager.js';
import { GdmUserListManager } from './gdmUserListManager.js';
import { GdmMessageManager } from './gdmMessageManager.js';
import { GdmPromptStyling } from './gdmPromptStyling.js';
import { GdmAvatarManager } from './gdmAvatarManager.js';
import { GdmAnimationController } from './gdmAnimationController.js';
import { GdmPowerButtons } from './gdmPowerButtons.js';
import { GdmAuthState, GdmAuthStateController } from './gdmAuthState.js';
import { PasswordIndicators, connectFailureShake, syncPasswordEye, destroyPasswordEye } from '../main/passwordField.js';

const MESSAGE_PROMPT_GAP = 48;

export class GdmManager {
    constructor(extension) {
        this._extension = extension;
        this._settings = extension.getSettings();
        this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        this._active = false;
        this._dialog = null;
        this._dialogUnavailable = false;
        this._dialogParent = null;

        // Subsystems
        this._clockManager = new GdmClockManager(this);
        this._wallpaperManager = new GdmWallpaperManager(this);
        this._userListManager = new GdmUserListManager(this);
        this._messageManager = new GdmMessageManager(this);
        this._promptStyling = new GdmPromptStyling(this);
        this._avatarManager = new GdmAvatarManager(this);
        this._animController = new GdmAnimationController(this);
        this._powerButtons = new GdmPowerButtons(this);
        this._passwordIndicators = null;
        this._authState = new GdmAuthStateController(this);

        this._origEnsureUnlockDialog = null;
        this._findDialogTimeoutId = null;
        this._origShowPrompt = null;
        this._origOnReset = null;
        this._origVfuncAllocate = null;
        this._allocationHandlers = [];
        this._opacityId = null;
        this._cupertinoRestPromptContainer = null;
        this._cupertinoRestPrompt = null;
        this._currentWallpaperMetadata = null;
        this._lastWellH = undefined;
        this._lastYCenterFraction = undefined;
        this._selectedPromptMode = 'cupertino';
        this._legacyPromptChromeVisible = false;
        this._origAuthPromptReset = null;
        this._promptResetAnimating = false;
        this._verificationSucceeded = false;
        this._legacyPromptAnimationState = 'idle';
        this._skipLegacyPromptEntryAnimation = false;
        this._origLoginScreenSessionActivated = null;
        this._origOnSessionOpened = null;
        this._origStartSession = null;
        this._origOnVerificationComplete = null;
        this._userVerifierCompleteId = 0;
        this._userVerifierSessionOpenedId = 0;
        this._isNotListed = false;
        this._notListedButtonId = 0;
        this._origAskForUsername = null;
        this._origBeginVerificationForItem = null;
        this._origOnPrompted = null;
        this._origSetUserListExpanded = null;
        this._origAuthPromptCancel = null;
    }

    get authState() { return this._authState; }

    get _verificationSucceeded() { return this._authState.isSuccess; }
    set _verificationSucceeded(v) {
        if (v) this._authState.markSuccess();
        else if (this._authState.isSuccess) this._authState.reset('manual_unset');
    }

    get _promptResetAnimating() { return this._authState.isResetting; }
    set _promptResetAnimating(v) {
        if (v) this._authState.beginReset();
        else if (this._authState.isResetting) this._authState.finishReset();
    }

    get _legacyPromptAnimationState() { return this._authState.legacyAnimationState; }
    set _legacyPromptAnimationState(v) {
        if (v === 'selection') this._authState.selectUser(this._authState.isNotListed);
        else if (v === 'success') this._authState.markSuccess();
        else if (v === 'idle') {
            if (this._authState.isSelection) this._authState.beginAuthentication();
            else if (this._authState.isResetting) this._authState.finishReset();
            else if (!this._authState.isSuccess) this._authState.reset('legacy_idle');
        }
    }

    get _skipLegacyPromptEntryAnimation() { return this._authState.skipLegacyEntry; }
    set _skipLegacyPromptEntryAnimation(v) { this._authState.skipLegacyEntry = Boolean(v); }

    get _isNotListed() { return this._authState.isNotListed; }
    set _isNotListed(v) { this._authState.isNotListed = Boolean(v); }

    enable() {
        _log('[WACK/GdmManager] enable() called, mode=' + Main.sessionMode.currentMode);
        if (Main.sessionMode.currentMode !== 'gdm') return;

        this._active = true;

        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        themeContext.connectObject('notify::theme', () => this._ensureStylesheetLoaded(), this);
        this._ensureStylesheetLoaded();

        this._origEnsureUnlockDialog = Main.screenShield._ensureUnlockDialog;
        Main.screenShield._ensureUnlockDialog = (allowCancel) => {
            const res = this._origEnsureUnlockDialog.call(Main.screenShield, allowCancel);

            if (Main.screenShield._dialog && this._dialog !== Main.screenShield._dialog) {
                if (this._dialog) {
                    this._teardown(this._dialogUnavailable);
                }
                this._dialog = Main.screenShield._dialog;
                this._setup();
                this._applyWallpaper();
                this._restartDialogFadeIn();
            }
            return res;
        };

        const existingDialog = this._findLoginDialog();
        if (existingDialog) {
            this._dialog = existingDialog;
            this._setup();
            this._applyWallpaper();
            this._restartDialogFadeIn();
        } else {
            let attempts = 0;
            const pollForDialog = () => {
                const dlg = this._findLoginDialog();
                if (dlg && !this._dialog) {
                    this._dialog = dlg;
                    this._setup();
                    this._applyWallpaper();
                    this._restartDialogFadeIn();
                    this._findDialogTimeoutId = null;
                    return GLib.SOURCE_REMOVE;
                }
                attempts++;
                if (attempts < 100 && this._active) {
                    return GLib.SOURCE_CONTINUE;
                }
                this._findDialogTimeoutId = null;
                return GLib.SOURCE_REMOVE;
            };
            this._findDialogTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, pollForDialog);
            GLib.Source.set_name_by_id(this._findDialogTimeoutId, '[WACK] GdmManager.pollForDialog');
        }
    }

    disable() {
        this._active = false;

        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        themeContext.disconnectObject(this);
        this._unloadStylesheet();

        if (this._origEnsureUnlockDialog) {
            Main.screenShield._ensureUnlockDialog = this._origEnsureUnlockDialog;
            this._origEnsureUnlockDialog = null;
        }

        if (this._findDialogTimeoutId) {
            GLib.source_remove(this._findDialogTimeoutId);
            this._findDialogTimeoutId = null;
        }

        this._teardown();
        this._settings = null;
        this._interfaceSettings = null;
    }

    _findLoginDialog() {
        return Main.screenShield._dialog || null;
    }

    _ensureStylesheetLoaded() {
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        const theme = themeContext.get_theme();
        if (!theme)
            return;

        const baseStylesheet = this._extension.dir.get_child('stylesheet.css');
        if (baseStylesheet.query_exists(null)) {
            theme.load_stylesheet(baseStylesheet);
        }

        const gdmStylesheet = this._extension.dir.get_child('src').get_child('pro').get_child('gdm.css');
        if (gdmStylesheet.query_exists(null)) {
            theme.load_stylesheet(gdmStylesheet);
        }

        _log('[WACK/GdmManager] Stylesheets loaded successfully');
    }

    _unloadStylesheet() {
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        const theme = themeContext.get_theme();
        if (!theme)
            return;

        const gdmStylesheet = this._extension.dir.get_child('src').get_child('pro').get_child('gdm.css');
        if (gdmStylesheet.query_exists(null)) {
            theme.unload_stylesheet(gdmStylesheet);
        }

        const baseStylesheet = this._extension.dir.get_child('stylesheet.css');
        if (baseStylesheet.query_exists(null)) {
            theme.unload_stylesheet(baseStylesheet);
        }

        _log('[WACK/GdmManager] Stylesheets unloaded');
    }

    _setup() {
        const dialog = this._dialog;
        this._dialogUnavailable = false;
        dialog.connectObject('destroy', () => {
            this._dialogUnavailable = true;
            this._onDialogRemoved();
        }, this);

        this._dialogParent = dialog.get_parent();

        this._verificationSucceeded = false;
        this._legacyPromptAnimationState = 'idle';
        this._skipLegacyPromptEntryAnimation = false;
        this._promptResetAnimating = false;
        this._isNotListed = false;
        this._authState.reset('setup');

        if (dialog.vfunc_allocate) {
            this._origVfuncAllocate = dialog.vfunc_allocate;
            dialog.vfunc_allocate = (dialogBox) => {
                this._origVfuncAllocate.call(dialog, dialogBox);
                this._positionUserList(dialogBox);
                this._positionAuthPrompt(dialogBox);
            };
        }

        if (dialog._loginScreenSessionActivated) {
            this._origLoginScreenSessionActivated = dialog._loginScreenSessionActivated.bind(dialog);
            dialog._loginScreenSessionActivated = (...args) => {
                _log('[WACK/GdmManager] _loginScreenSessionActivated called, resetting GDM state to idle');
                this._verificationSucceeded = false;
                this._legacyPromptAnimationState = 'idle';
                this._skipLegacyPromptEntryAnimation = false;
                this._promptResetAnimating = false;
                this._isNotListed = false;
                this._authState.reset('login_screen_session_activated');
                this._animController._legacySuccessFadeRunning = false;

                if (this._clockManager?.clockWrapper) {
                    this._clockManager.clockWrapper.remove_all_transitions();
                    this._clockManager.clockWrapper.opacity = 255;
                    this._clockManager.clockWrapper.scale_x = 1;
                    this._clockManager.clockWrapper.scale_y = 1;
                    this._clockManager.positionClock();
                }

                if (this._cupertinoRestPromptContainer) {
                    this._cupertinoRestPromptContainer.destroy();
                    this._cupertinoRestPromptContainer = null;
                    this._cupertinoRestPrompt = null;
                }

                if (dialog._authPrompt) {
                    dialog._authPrompt.remove_style_class_name('wack-cupertino-prompt');
                    dialog._authPrompt.remove_style_class_name('wack-has-entry-area');
                    dialog._authPrompt.remove_style_class_name('wack-gdm-legacy-prompt');
                    syncPasswordEye(dialog._authPrompt, false);
                    this._clearCupertinoPromptBackground();
                    dialog._authPrompt.translation_x = 0;
                    dialog._authPrompt.translation_y = 0;
                    dialog._authPrompt.scale_x = 1;
                    dialog._authPrompt.scale_y = 1;
                    dialog._authPrompt.opacity = 0;
                    dialog._authPrompt.visible = false;
                }

                this._setLegacyPromptChrome(false, false);
                this._setPromptBackgroundBlur(false, false);
                this._applyWallpaper(null);

                dialog._user = null;

                const res = this._origLoginScreenSessionActivated(...args);

                if (dialog._userSelectionBox) {
                    dialog._userSelectionBox.remove_all_transitions();
                    this._positionUserList();
                    dialog._userSelectionBox.opacity = 255;
                    dialog._userSelectionBox.visible = true;
                }

                this._powerButtons?.syncQuickSettingsVisibility();

                return res;
            };
        }

        this._wallpaperManager.setup(dialog, this._dialogParent);
        this._clockManager.setup(dialog, this._dialogParent);
        this._messageManager.setup(this._dialogParent);
        this._userListManager.setup(dialog);
        this._avatarManager.setup(dialog);
        this._powerButtons.setup(dialog);

        // Shift user selection list down
        if (dialog._userSelectionBox) {
            this._connectAllocation(dialog._userSelectionBox, () => {
                this._positionUserList();
                this._positionAuthPrompt();
            });
        }
        this._positionUserList();

        // Shift auth prompt and message label
        if (dialog._authPrompt) {
            this._connectAllocation(dialog._authPrompt, () => this._positionAuthPrompt());
        }
        if (this._messageManager.scrollView) {
            this._connectAllocation(this._messageManager.scrollView, () => this._positionAuthPrompt());
        }

        // Ensure auth prompt and lockscreen message are hidden initially when no user is selected
        if (!dialog._user) {
            if (dialog._authPrompt) {
                dialog._authPrompt.visible = false;
                dialog._authPrompt.opacity = 0;
            }
            if (this._messageManager.scrollView) {
                this._messageManager.scrollView.visible = false;
                this._messageManager.scrollView.opacity = 0;
            }
            if (dialog._sessionMenuButton) {
                _setActorVisible(dialog._sessionMenuButton, false, 0);
            }
            if (dialog._userSelectionBox && dialog._userSelectionBox.visible) {
                dialog._userSelectionBox.remove_all_transitions();
                dialog._userSelectionBox.opacity = 0;
                dialog._userSelectionBox.ease({
                    opacity: 255,
                    duration: GDM_CROSSFADE_DURATION,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
        }

        // Distro logo opacity override
        if (dialog._logoBin) {
            dialog._logoBin.opacity = 0;
        }

        let hasBeenFullyVisible = false;
        this._opacityId = dialog.connect('notify::opacity', () => {
            const op = dialog.opacity;
            if (op === 255) {
                if (!hasBeenFullyVisible) {
                    hasBeenFullyVisible = true;
                }
                if (!this._legacyPromptChromeVisible && this._clockManager.clockWrapper && !this._clockManager.clockWrapper.get_transition('opacity'))
                    this._clockManager.clockWrapper.opacity = 255;
                const messageActor = this._getLockscreenMessageActor();
                if (messageActor) {
                    if (this._selectedPromptMode !== 'wack' && !this._isNotListed && messageActor.visible) {
                        messageActor.opacity = 255;
                    } else {
                        _setActorVisible(messageActor, false, 0);
                    }
                }
            } else if (hasBeenFullyVisible) {
                if (!this._legacyPromptChromeVisible && this._clockManager.clockWrapper && !this._clockManager.clockWrapper.get_transition('opacity'))
                    this._clockManager.clockWrapper.opacity = op;
                const messageActor = this._getLockscreenMessageActor();
                if (messageActor && !messageActor.get_transition('opacity')) {
                    if (this._selectedPromptMode !== 'wack' && !this._isNotListed && messageActor.visible) {
                        messageActor.opacity = op;
                    } else {
                        _setActorVisible(messageActor, false, 0);
                    }
                }
            }
        });

        this._origShowPrompt = dialog._showPrompt.bind(dialog);
        dialog._showPrompt = (...args) => {
            if (this._verificationSucceeded || this._legacyPromptAnimationState === 'success') {
                if (this._selectedPromptMode === 'wack')
                    this._resetLegacyPromptTransform();
                return;
            }

            if (this._promptResetAnimating || (!dialog._user && !this._isNotListed)) {
                return;
            }

            const wasAlreadyVisible = dialog._authPrompt?.visible;
            this._origShowPrompt(...args);

            // Guard against re-entering selection on a spurious _showPrompt re-fire
            // (e.g. GDM re-arming the entry after a wrong-password retry). If the
            // prompt is already visible and already mid-selection, _onUserSelected()
            // must not run again for either mode — otherwise animateCupertinoPromptIn()
            // re-fades an already-opaque authPrompt from 0, producing the double
            // fade-in, and _cupertinoRestPromptContainer gets needlessly rebuilt.
            if (wasAlreadyVisible && this._legacyPromptAnimationState === 'selection')
                return;

            this._onUserSelected();
        };

        this._origOnReset = dialog._onReset.bind(dialog);
        dialog._onReset = (...args) => {
            const resetType = args[1];

            // If there is no active user selected and not entering username:
            // Any reset other than PROVIDE_USERNAME (0) is a trailing verifier artifact.
            // If passed to _origOnReset, GNOME Shell's fallback 'else' branch would execute
            // _hideUserListAndBeginVerification(), hiding the user list and resurrecting the prompt!
            if (!dialog._user && !this._isNotListed) {
                if (resetType === 0) {
                    this._origOnReset(...args);
                }
                return;
            }

            // If resetType is REUSE_USERNAME (2), GDM is retrying for the current user.
            // Do NOT tear down prompt state or return to idle!
            if (resetType === 2) {
                this._origOnReset(...args);
                return;
            }

            this._origOnReset(...args);

            if (!this._promptResetAnimating && !this._verificationSucceeded)
                this._onReset();
        };

        const markVerificationSuccess = () => {
            this._verificationSucceeded = true;
            this._legacyPromptAnimationState = 'success';
            this._skipLegacyPromptEntryAnimation = true;
            this._authState.markSuccess();
            this._stopCursorBlink();
            if (this._selectedPromptMode === 'wack')
                this._resetLegacyPromptTransform();
        };

        const fadeOutOverlayActors = (duration = 250) => {
            if (this._clockManager?.clockWrapper) {
                this._clockManager.clockWrapper.remove_all_transitions();
                this._clockManager.clockWrapper.ease({
                    opacity: 0,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
            const messageActor = this._getLockscreenMessageActor();
            if (messageActor && messageActor.visible) {
                messageActor.remove_all_transitions();
                messageActor.ease({
                    opacity: 0,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
        };

        if (dialog._onSessionOpened) {
            this._origOnSessionOpened = dialog._onSessionOpened.bind(dialog);
            dialog._onSessionOpened = (...args) => {
                markVerificationSuccess();
                fadeOutOverlayActors(250);
                if (this._selectedPromptMode === 'wack') {
                    this._animateLegacyPromptSuccessFadeOut();
                    this._setLegacyPromptChrome(false, true);
                }
                return this._origOnSessionOpened(...args);
            };
        }

        if (dialog._startSession) {
            this._origStartSession = dialog._startSession.bind(dialog);
            dialog._startSession = (...args) => {
                markVerificationSuccess();
                fadeOutOverlayActors(250);
                if (this._selectedPromptMode === 'wack') {
                    this._animateLegacyPromptSuccessFadeOut();
                    this._setLegacyPromptChrome(false, true);
                }
                return this._origStartSession(...args);
            };
        }

        if (dialog._onVerificationComplete) {
            this._origOnVerificationComplete = dialog._onVerificationComplete.bind(dialog);
            dialog._onVerificationComplete = (...args) => {
                markVerificationSuccess();
                return this._origOnVerificationComplete(...args);
            };
        }

        const userVerifier = dialog._userVerifier || dialog._authPrompt?._userVerifier;
        if (userVerifier) {
            this._userVerifierCompleteId = userVerifier.connect('verification-complete', () => {
                markVerificationSuccess();
            });
            this._userVerifierSessionOpenedId = userVerifier.connect('session-opened', () => {
                markVerificationSuccess();
            });
        }

        if (dialog._notListedButton) {
            this._notListedButtonId = dialog._notListedButton.connect('clicked', () => {
                this._isNotListed = true;
                this._updateLockscreenMessage();
            });
        }

        if (dialog._askForUsernameAndBeginVerification) {
            this._origAskForUsername = dialog._askForUsernameAndBeginVerification.bind(dialog);
            dialog._askForUsernameAndBeginVerification = (...args) => {
                this._isNotListed = true;
                this._updateLockscreenMessage();
                return this._origAskForUsername(...args);
            };
        }

        if (dialog._beginVerificationForItem) {
            this._origBeginVerificationForItem = dialog._beginVerificationForItem.bind(dialog);
            dialog._beginVerificationForItem = (...args) => {
                this._isNotListed = false;
                const item = args[0];
                const userLang = item?.user?.get_language() || null;
                if (userLang && this._clockManager)
                    this._clockManager.setUserLocale(userLang);
                return this._origBeginVerificationForItem(...args);
            };
        }

        if (dialog._onPrompted) {
            this._origOnPrompted = dialog._onPrompted.bind(dialog);
            dialog._onPrompted = (...args) => {
                if (this._promptResetAnimating || (!dialog._user && !this._isNotListed))
                    return;
                this._origOnPrompted(...args);
                this._animateSessionMenuButtonIn();
            };
        }

        if (dialog._setUserListExpanded) {
            this._origSetUserListExpanded = dialog._setUserListExpanded.bind(dialog);
            dialog._setUserListExpanded = (expanded) => {
                const wasVisible = dialog._userSelectionBox?.visible;
                this._origSetUserListExpanded(expanded);
                this._powerButtons?.syncQuickSettingsVisibility();
                if (expanded && dialog._userSelectionBox && (!wasVisible || dialog._userSelectionBox.opacity === 0)) {
                    this._positionUserList();
                    dialog._userSelectionBox.remove_all_transitions();
                    dialog._userSelectionBox.opacity = 0;
                    dialog._userSelectionBox.ease({
                        opacity: 255,
                        duration: GDM_CROSSFADE_DURATION,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                }
            };
        }

        this._origAuthPromptReset = dialog._authPrompt.reset.bind(dialog._authPrompt);
        dialog._authPrompt.reset = (...args) => {
            const isVerified = this._verificationSucceeded ||
                this._legacyPromptAnimationState === 'success' ||
                (dialog._authPrompt?.verificationStatus === 3);

            if (isVerified) {
                markVerificationSuccess();
                return this._origAuthPromptReset(...args);
            }

            // Soft reset (e.g. wrong password retry): do NOT animate out or return to picker!
            if (args[0]?.softReset) {
                if (!dialog._user && !this._isNotListed)
                    return undefined;
                return this._origAuthPromptReset(...args);
            }

            if (!dialog._user && !this._isNotListed && !dialog._authPrompt?.visible) {
                return this._origAuthPromptReset(...args);
            }

            if (this._promptResetAnimating)
                if (this._authState.isResetting)
                    return undefined;

            this._promptResetAnimating = true;
            this._legacyPromptAnimationState = 'idle';
            this._authState.beginReset();

            if (this._selectedPromptMode === 'wack') {
                this._animateLegacyReturnToPicker();
                this._animateLegacyPromptOut(() => {
                    this._promptResetAnimating = false;
                    this._authState.finishReset();
                    if (this._dialog?._authPrompt && this._origAuthPromptReset)
                        this._origAuthPromptReset(...args);
                });
            } else {
                this._animateCupertinoReturnToPicker();
                this._animateCupertinoPromptOut(() => {
                    this._promptResetAnimating = false;
                    this._authState.finishReset();
                    if (this._dialog?._authPrompt && this._origAuthPromptReset)
                        this._origAuthPromptReset(...args);
                });
            }
            return undefined;
        };

        this._origAuthPromptCancel = dialog._authPrompt.cancel.bind(dialog._authPrompt);
        dialog._authPrompt.cancel = () => {
            if (dialog._authPrompt.verificationStatus === 3) // VERIFICATION_SUCCEEDED
                return;

            dialog._user = null;
            this._isNotListed = false;

            // Force status to VERIFICATION_CANCELLED (4) so authPrompt.reset() emits
            // ResetType.PROVIDE_USERNAME (0) instead of REUSE_USERNAME (2), ensuring
            // GDM returns to user list and does not restart verification.
            dialog._authPrompt.verificationStatus = 4; // VERIFICATION_CANCELLED
            this._origAuthPromptCancel();
        };

        if (dialog._authPrompt.setMessage) {
            this._origAuthPromptSetMessage = dialog._authPrompt.setMessage.bind(dialog._authPrompt);
            // Pass every argument through: GNOME 50 adds wiggleParameters.
            dialog._authPrompt.setMessage = (...args) => {
                this._origAuthPromptSetMessage(...args);
                if (this._promptStyling)
                    this._promptStyling.updatePromptMessageStyle();
            };
        }

        if (dialog._authPrompt._entryArea)
            dialog._authPrompt.add_style_class_name('wack-has-entry-area');

        syncPasswordEye(dialog._authPrompt, this._selectedPromptMode === 'cupertino');
        connectFailureShake(dialog._authPrompt, this,
            () => this._selectedPromptMode === 'cupertino');
        this._applyUserPresentation(this._currentWallpaperMetadata ?? null);
    }

    /**
     * Per-user presentation published by the user session in the cross-session
     * manifest, so GDM matches that user's lockscreen. Missing fields (older
     * manifests, or no user yet) fall back to the schema defaults.
     * @param {object|null} meta
     */
    _applyUserPresentation(meta) {
        // GDM's CSA (Cupertino System Actions) state is a session-level presentation
        // property established by the canonical entry session (defaultTheme). It must
        // remain invariant across account selection switches in the GDM session.
        const defaultActions = this._wallpaperManager?.themeStore?.defaultTheme()?.meta?.systemActions;
        const systemActions = defaultActions ?? meta?.systemActions ?? (
            (this._settings && this._settings.settings_schema.has_key('cupertino-system-actions'))
                ? this._settings.get_boolean('cupertino-system-actions')
                : true
        );
        this._powerButtons.setEnabled(systemActions);

        const statusCorner = meta?.lockscreenMode !== 'wack' && (meta?.statusCorner ?? (this._settings ? this._settings.get_boolean('status-corner') : true));
        if (statusCorner)
            Main.panel.add_style_class_name('wack-status-corner');
        else
            Main.panel.remove_style_class_name('wack-status-corner');

        const authPrompt = this._dialog?._authPrompt;
        const indicators = meta?.passwordIndicators ?? (this._settings ? this._settings.get_boolean('password-indicators') : true);
        if (indicators && !this._passwordIndicators && authPrompt) {
            this._passwordIndicators = new PasswordIndicators(authPrompt);
        } else if (!indicators && this._passwordIndicators) {
            this._passwordIndicators.destroy();
            this._passwordIndicators = null;
        }

        const clock = this._clockManager ? this._clockManager.clock : null;
        if (clock) {
            let clockWeight = 'semibold';
            if (meta && meta.clockWeight)
                clockWeight = meta.clockWeight;
            else if (this._settings)
                clockWeight = this._settings.get_string('clock-weight');
            this._clockManager.setWeight(clockWeight);

            if (meta && meta.clockFormat !== undefined) {
                clock.setClockFormat(meta.clockFormat);
            } else {
                let override = 'system';
                if (this._settings)
                    override = this._settings.get_string('clock-format');
                let ifaceFormat = '24h';
                if (this._interfaceSettings)
                    ifaceFormat = this._interfaceSettings.get_string('clock-format');
                clock.setClockFormat(override === 'system' ? ifaceFormat : override);
            }

            if (meta && meta.dateStyle !== undefined)
                clock.setDateStyle(meta.dateStyle);
            if (meta && meta.userLocale !== undefined)
                clock.setLocale(meta.userLocale);

            let clockTint = false;
            if (meta && meta.clockTint !== undefined && meta.clockTint !== null)
                clockTint = meta.clockTint;
            else if (this._settings)
                clockTint = this._settings.get_boolean('clock-tint');

            if (this._clockManager)
                this._clockManager.setTint(clockTint);
            else
                clock.setTint(clockTint);
        }
    }

    _restartDialogFadeIn() {
        const dialog = this._dialog;
        if (!dialog) return;
        dialog.remove_all_transitions();
        dialog.opacity = 0;
        dialog.ease({
            opacity: 255,
            duration: 1000,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
        });
    }

    _onDialogRemoved() {
        _log('[WACK/GdmManager] LoginDialog removed');
        this._teardown(true);
        this._dialog = null;
        this._dialogParent = null;
    }

    _teardown(dialogWasRemoved = false) {
        this._verificationSucceeded = false;
        this._authState.reset('teardown');
        this._animController._legacySuccessFadeRunning = false;
        this._stopCursorBlink();
        this._promptResetAnimating = false;
        this._legacyPromptAnimationState = 'idle';
        this._skipLegacyPromptEntryAnimation = false;
        const dialog = this._dialog;
        const dialogAlive = dialog && !this._dialogUnavailable && !dialogWasRemoved;

        this._wallpaperManager.teardown();
        this._clockManager.teardown();
        this._messageManager.teardown();
        this._userListManager.teardown(dialogAlive ? dialog : null);
        this._promptStyling.teardown();
        this._avatarManager.teardown(!dialogAlive);
        this._powerButtons.teardown();
        this._passwordIndicators?.destroy();
        this._passwordIndicators = null;
        if (dialogAlive && dialog?._authPrompt)
            destroyPasswordEye(dialog._authPrompt);
        Main.panel.remove_style_class_name('wack-status-corner');
        if (dialogAlive)
            dialog?._authPrompt?._userVerifier?.disconnectObject(this);

        if (this._cupertinoRestPromptContainer) {
            this._cupertinoRestPromptContainer.destroy();
            this._cupertinoRestPromptContainer = null;
            this._cupertinoRestPrompt = null;
        }

        if (this._opacityId && dialogAlive) {
            dialog.disconnect(this._opacityId);
            this._opacityId = null;
        }

        if (dialogAlive && dialog?._authPrompt) {
            if (this._origAuthPromptReset) {
                dialog._authPrompt.reset = this._origAuthPromptReset;
            }
            if (this._origAuthPromptCancel) {
                dialog._authPrompt.cancel = this._origAuthPromptCancel;
            }
            if (this._origAuthPromptSetMessage) {
                dialog._authPrompt.setMessage = this._origAuthPromptSetMessage;
            }
        }
        this._origAuthPromptReset = null;
        this._origAuthPromptCancel = null;
        this._origAuthPromptSetMessage = null;

        for (const { actor, id } of this._allocationHandlers) {
            if (dialogAlive && actor)
                actor.disconnect(id);
        }
        this._allocationHandlers = [];

        if (dialogAlive) {
            if (this._origVfuncAllocate) dialog.vfunc_allocate = this._origVfuncAllocate;
            if (this._origShowPrompt) dialog._showPrompt = this._origShowPrompt;
            if (this._origOnReset) dialog._onReset = this._origOnReset;
            if (this._origOnSessionOpened) dialog._onSessionOpened = this._origOnSessionOpened;
            if (this._origStartSession) dialog._startSession = this._origStartSession;
            if (this._origOnVerificationComplete) dialog._onVerificationComplete = this._origOnVerificationComplete;
            if (this._userVerifierCompleteId) {
                const uv = dialog._userVerifier || dialog._authPrompt?._userVerifier;
                if (uv) uv.disconnect(this._userVerifierCompleteId);
            }
            if (this._userVerifierSessionOpenedId) {
                const uv = dialog._userVerifier || dialog._authPrompt?._userVerifier;
                if (uv) uv.disconnect(this._userVerifierSessionOpenedId);
            }
            if (this._notListedButtonId && dialog._notListedButton) {
                dialog._notListedButton.disconnect(this._notListedButtonId);
            }
            if (this._origAskForUsername) dialog._askForUsernameAndBeginVerification = this._origAskForUsername;
            if (this._origBeginVerificationForItem) dialog._beginVerificationForItem = this._origBeginVerificationForItem;
            if (this._origOnPrompted) dialog._onPrompted = this._origOnPrompted;
            if (this._origLoginScreenSessionActivated) dialog._loginScreenSessionActivated = this._origLoginScreenSessionActivated;
            if (this._origSetUserListExpanded) dialog._setUserListExpanded = this._origSetUserListExpanded;
            if (dialog._logoBin) dialog._logoBin.opacity = 255;

            if (dialog._authPrompt) {
                dialog._authPrompt.translation_x = 0;
                dialog._authPrompt.translation_y = 0;
                dialog._authPrompt.remove_style_class_name('wack-cupertino-prompt');
                dialog._authPrompt.remove_style_class_name('wack-has-entry-area');
                this._clearCupertinoPromptBackground();
                this._clearBottomButtonsBackground();
                if (dialog._authPrompt._message)
                    dialog._authPrompt._message.remove_style_class_name('wack-cupertino-message');
                if (dialog._authPrompt._capsLockWarningLabel)
                    dialog._authPrompt._capsLockWarningLabel.remove_style_class_name('wack-cupertino-caps-lock-warning');
            }

            if (dialog._userSelectionBox) {
                dialog._userSelectionBox.translation_x = 0;
                dialog._userSelectionBox.translation_y = 0;
            }

            dialog.disconnectObject(this);
        }
        this._origVfuncAllocate = null;
        this._origShowPrompt = null;
        this._origOnReset = null;
        this._origOnSessionOpened = null;
        this._origStartSession = null;
        this._origOnVerificationComplete = null;
        this._userVerifierCompleteId = 0;
        this._userVerifierSessionOpenedId = 0;
        this._notListedButtonId = 0;
        this._origAskForUsername = null;
        this._origBeginVerificationForItem = null;
        this._origOnPrompted = null;
        this._origLoginScreenSessionActivated = null;
        this._origSetUserListExpanded = null;

        const systemBgActor = Main.layoutManager?._systemBackground;
        if (systemBgActor && systemBgActor.content?.background) {
            const bg = systemBgActor.content.background;
            bg.set_file(null, 0);
            let [res, color] = Cogl.Color.from_string('#282828');
            if (res)
                bg.set_color(color);
        }

        this._dialogParent = null;
        this._dialog = null;
    }

    _connectAllocation(actor, fn) {
        const id = actor.connect('notify::allocation', fn);
        this._allocationHandlers.push({ actor, id });
    }

    _positionAuthPrompt(dialogBox = null) {
        const authPrompt = this._dialog?._authPrompt;
        if (!authPrompt) return;
        if (this._selectedPromptMode === 'wack') return;
        const alloc = dialogBox || this._dialog.get_allocation_box();
        const w = alloc.x2 - alloc.x1;
        const h = alloc.y2 - alloc.y1;

        const restPrompt = this._cupertinoRestPrompt;
        const userWell = restPrompt?._userWell;
        const [, , , wellH] = userWell ? userWell.get_preferred_size() : [0, 0, 0, 0];
        const [, , promptW, promptH] = authPrompt.get_preferred_size();

        const anchorH = wellH > 0 ? Math.floor(wellH * 1.3) : promptH;
        const targetY = Math.floor(h * CUPERTINO_PROMPT_VERTICAL_FRACTION) - anchorH;
        const currentY = authPrompt.get_allocation_box().y1;
        authPrompt.translation_y = targetY - currentY;
        authPrompt.translation_x = Math.floor(w / 2 - promptW / 2) - (authPrompt.x || 0);

        const messageActor = this._getLockscreenMessageActor();
        if (!dialogBox && messageActor && messageActor.visible && !this._isNotListed && this._selectedPromptMode !== 'wack') {
            this._syncLockscreenMessageLayout();
            const msgW = this._messageManager.width;
            const msgH = this._messageManager.height;
            const msgX = alloc.x1 + Math.floor((w - msgW) / 2.0);
            const msgY = alloc.y1 + targetY - MESSAGE_PROMPT_GAP - msgH;
            messageActor.set_position(msgX, msgY);
        } else if (messageActor && (this._selectedPromptMode === 'wack' || this._isNotListed)) {
            _setActorVisible(messageActor, false, 0);
        }

        let yCenterFraction = null;
        let promptBounds = null;
        const entry = this._findPromptEntry(authPrompt) ?? restPrompt?._hintBox;
        if (entry) {
            const [xTrans, yTrans] = entry.get_transformed_position();
            const wTrans = entry.get_width() || 0;
            const hTrans = entry.get_height() || 0;
            const monitor = Main.layoutManager?.primaryMonitor;
            const monitorX = monitor ? monitor.x : 0;
            const monitorY = monitor ? monitor.y : 0;
            const monitorHeight = monitor ? monitor.height : 1080;
            const monitorWidth = monitor ? monitor.width : 1920;
            if (yTrans > 0 && monitorHeight > 0)
                yCenterFraction = (yTrans + hTrans / 2 - monitorY) / monitorHeight;
            if (wTrans > 0 && hTrans > 0 && monitorWidth > 0 && monitorHeight > 0 && xTrans >= monitorX && yTrans >= monitorY) {
                promptBounds = {
                    x1: Math.max(0, Math.min(1, (xTrans - monitorX) / monitorWidth)),
                    x2: Math.max(0, Math.min(1, (xTrans + wTrans - monitorX) / monitorWidth)),
                    y1: Math.max(0, Math.min(1, (yTrans - monitorY) / monitorHeight)),
                    y2: Math.max(0, Math.min(1, (yTrans + hTrans - monitorY) / monitorHeight)),
                };
            }
        }

        const wellChanged = wellH !== this._lastWellH;
        const yCenterChanged = yCenterFraction !== null &&
            (this._lastYCenterFraction === undefined || Math.abs(yCenterFraction - this._lastYCenterFraction) > 0.001);
        const boundsChanged = promptBounds && (!this._lastPromptBounds ||
            Math.abs(promptBounds.x1 - this._lastPromptBounds.x1) > 0.002 ||
            Math.abs(promptBounds.x2 - this._lastPromptBounds.x2) > 0.002 ||
            Math.abs(promptBounds.y1 - this._lastPromptBounds.y1) > 0.002);

        if (wellChanged || yCenterChanged || boundsChanged) {
            if (wellChanged) this._lastWellH = wellH;
            if (yCenterChanged) this._lastYCenterFraction = yCenterFraction;
            if (boundsChanged) this._lastPromptBounds = promptBounds;

            if (this._wallpaperManager?.themeStore) {
                const monitor = Main.layoutManager?.primaryMonitor;
                const monitorWidth = monitor ? monitor.width : 1920;
                const monitorHeight = monitor ? monitor.height : 1080;
                const layoutKey = `${monitorWidth}x${monitorHeight}@${wellH}:${yCenterFraction !== null ? yCenterFraction.toFixed(3) : '0'}`;

                const a11yButton = this._promptStyling._findA11yButton();
                const sessionButton = this._promptStyling._findSessionButton();
                const cancelButton = authPrompt.cancelButton ?? null;
                const avatarActor = authPrompt._userWell ?? null;
                const powerIcons = this._powerButtons?.getPowerIcons() ?? {};

                const getBounds = (actor) => {
                    if (!actor || !actor.get_transformed_position) return null;
                    const [ax, ay] = actor.get_transformed_position();
                    const aw = actor.get_width() || 0;
                    const ah = actor.get_height() || 0;
                    if (aw <= 0 || ah <= 0 || monitorWidth <= 0 || monitorHeight <= 0) return null;
                    const mx = monitor ? monitor.x : 0;
                    const my = monitor ? monitor.y : 0;
                    return {
                        x1: Math.max(0, Math.min(1, (ax - mx) / monitorWidth)),
                        x2: Math.max(0, Math.min(1, (ax + aw - mx) / monitorWidth)),
                        y1: Math.max(0, Math.min(1, (ay - my) / monitorHeight)),
                        y2: Math.max(0, Math.min(1, (ay + ah - my) / monitorHeight)),
                    };
                };

                this._wallpaperManager.themeStore.setLayout({
                    key: layoutKey,
                    wellH,
                    yCenterFraction,
                    bounds: {
                        prompt: promptBounds,
                        cancel: getBounds(cancelButton),
                        avatar: getBounds(avatarActor),
                        a11y: getBounds(a11yButton),
                        session: getBounds(sessionButton),
                        suspend: getBounds(powerIcons.suspend),
                        restart: getBounds(powerIcons.restart),
                        powerOff: getBounds(powerIcons.powerOff),
                    },
                });
            }
        }
    }

    // Delegations to sub-managers
    _getLockscreenMessageActor() { return this._messageManager.getMessageActor(); }
    _syncLockscreenMessageLayout() { this._messageManager.syncLayout(); }
    _updateLockscreenMessage(metadata = null) { this._messageManager.update(metadata); }

    _setPromptBackgroundBlur(active, animate = true) { this._wallpaperManager.setPromptBackgroundBlur(active, animate); }
    _applyWallpaper(userName = null, animate = true, isExplicitSelection = false) { this._wallpaperManager.applyWallpaper(userName, animate, isExplicitSelection); }

    _positionClock(dialogBox = null) { this._clockManager.positionClock(dialogBox); }
    _positionUserList(dialogBox = null) { this._userListManager.positionUserList(dialogBox); }

    _startCursorBlink() { this._promptStyling.startCursorBlink(); }
    _stopCursorBlink() { this._promptStyling.stopCursorBlink(); }
    _findPromptEntry(actor) { return this._promptStyling.findPromptEntry(actor); }
    _clearCupertinoPromptBackground() { this._promptStyling.clearCupertinoPromptBackground(); }
    _clearBottomButtonsBackground() { this._promptStyling.clearBottomButtonsBackground(); }

    _setupGdmAvatarOverride() { this._avatarManager.setup(this._dialog); }
    _teardownGdmAvatarOverride() { this._avatarManager.teardown(); }

    _setLegacyPromptChrome(visible, animate = true) { this._animController.setLegacyPromptChrome(visible, animate); }
    _resetLegacyPromptTransform() { this._animController.resetLegacyPromptTransform(); }
    _animateSessionMenuButtonIn() { this._animController.animateSessionMenuButtonIn(); }
    _animateLegacyPromptOut(onComplete) { this._animController.animateLegacyPromptOut(onComplete); }
    _animateLegacyPromptSuccessFadeOut(onComplete) { this._animController.animateLegacyPromptSuccessFadeOut(onComplete); }
    _animateLegacyReturnToPicker() { this._animController.animateLegacyReturnToPicker(); }
    _animateCupertinoPromptOut(onComplete) { this._animController.animateCupertinoPromptOut(onComplete); }
    _animateCupertinoReturnToPicker() { this._animController.animateCupertinoReturnToPicker(); }
    _onUserSelected() { this._animController.onUserSelected(); }
    _onReset() { this._animController.onReset(); }
}
