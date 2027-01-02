import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import { Extension, InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import { UnblankManager } from './src/main/unblank.js';
import {
    CLOCK_ANIMATIONS,
    DEFAULT_CLOCK_ANIMATION,
    DEFAULT_PROMPT_ANIMATION,
    PROMPT_ANIMATIONS,
    createAnimationState,
    getAnimationSetting,
    resetAnimationActors,
} from './src/main/anims.js';
import { WackClock } from './src/main/wackClock.js';
import { getWallpaperClockState, getWallpaperPromptColor, clearCache, initCache, precacheSlideshow } from './src/main/alphaManager.js';
import { WackLayout } from './src/main/layoutManager.js';
import { NotificationManager } from './src/main/notificationManager.js';
import {
    PROMPT_BLUR_RADIUS,
    BACKGROUND_BLURRING_BRIGHTNESS,
    CUPERTINO_UNLOCK_FADE_DURATION,
    CROSSFADE_SPEED_SLOW,
    CROSSFADE_SPEED_FAST,
    A11Y_BUTTON_WIDTH,
    A11Y_BUTTON_HEIGHT,
    A11Y_BUTTON_X_OFFSET,
    A11Y_BUTTON_Y_OFFSET,
    SESSION_BUTTON_WIDTH,
    SESSION_BUTTON_HEIGHT,
    SESSION_BUTTON_X_OFFSET,
    SESSION_BUTTON_Y_OFFSET,
} from './src/main/constants.js';
import { _log, _logError, PowerProfilesIface } from './src/main/mainUtils.js';

import { LockscreenMessageManager } from './src/main/lockscreenMessageManager.js';
import { PromptStyling } from './src/main/promptStyling.js';
import { AvatarManager } from './src/main/avatarManager.js';
import { WallpaperManager } from './src/main/wallpaperManager.js';
import { ClockLayoutManager } from './src/main/clockLayoutManager.js';
import { ThemeManager } from './src/main/themeManager.js';
import { CupertinoPromptManager } from './src/main/cupertinoPromptManager.js';
import { UnlockDialogController } from './src/main/unlockDialogController.js';
import { _setShellMain } from './src/main/liveLockscreenHelper.js';

export default class WackLockscreenClockExtension extends Extension {
    get _promptActive() {
        return (this._dialog?._adjustment?.value ?? 0) > 0;
    }

    // Backwards-compatibility getters for sub-managers
    get _clockWrapper() { return this._clockLayoutManager?.clockWrapper ?? null; }
    get _hintContainer() { return this._clockLayoutManager?.hintContainer ?? null; }
    get _hint() { return this._clockLayoutManager?.hint ?? null; }
    get _overflowLabel() { return this._clockLayoutManager?.overflowLabel ?? null; }
    get _overflowActive() { return this._clockLayoutManager?.overflowActive ?? false; }
    set _overflowActive(v) { if (this._clockLayoutManager) this._clockLayoutManager.overflowActive = v; }
    get _hintText() { return this._clockLayoutManager?.hintText ?? ''; }
    set _hintText(v) { if (this._clockLayoutManager) this._clockLayoutManager.hintText = v; }

    get _customWallpaperOverlay() { return this._wallpaperManager?.customWallpaperOverlay ?? null; }

    get _lockscreenMessageScrollView() { return this._messageManager?.scrollView ?? null; }
    get _lockscreenMessageLabel() { return this._messageManager?.label ?? null; }
    get _lockscreenMessageContent() { return this._messageManager?.content ?? null; }
    get _lockscreenMessageWidth() { return this._messageManager?.width ?? 0; }
    get _lockscreenMessageHeight() { return this._messageManager?.height ?? 0; }

    get _cupertinoRestPromptContainer() { return this._cupertinoPromptManager?.restPromptContainer ?? null; }
    get _cupertinoRestPrompt() { return this._cupertinoPromptManager?.restPrompt ?? null; }

    enable() {
        const PowerProfilesProxy = Gio.DBusProxy.makeProxyWrapper(PowerProfilesIface);
        this._powerProfilesProxy = new PowerProfilesProxy(
            Gio.DBus.system,
            'net.hadess.PowerProfiles',
            '/net/hadess/PowerProfiles',
            (proxy, error) => {
                if (error) {
                    _logError(`WACK Lockscreen: PowerProfiles proxy error: ${error.message}`);
                    return;
                }
                this._powerProfilesProxy.connectObject('g-properties-changed', () => {
                    this._syncCupertinoUnlockFade();
                }, this);
                this._syncCupertinoUnlockFade();
            }
        );

        this._isActive = true;

        // <GDM_EXCLUDE>
        this._gdmManager = null;
        this._crossSessionManager = null;
        if (Main.sessionMode.currentMode === 'gdm') {
            import('./src/pro/pro.js').then(module => {
                if (!this._isActive) return;
                this._gdmManager = new module.GdmManager(this);
                this._gdmManager.enable();
            }).catch(err => {
                _logError(`[WACK/GDM] Failed to dynamically load GDM DLC: ${err.message}`);
            });
        }
        this._syncCrossSessionManager();

        if (Main.sessionMode.currentMode === 'gdm') return;
        // </GDM_EXCLUDE>

        const dialog = Main.screenShield._dialog;
        _log(`[WACK] enable() called, dialog=${!!dialog}`);
        if (!dialog) return;

        this._main = Main;
        _setShellMain(Main);

        // Subsystem instantiations
        this._themeManager = new ThemeManager(this);
        this._wallpaperManager = new WallpaperManager(this);
        this._clockLayoutManager = new ClockLayoutManager(this);
        this._messageManager = new LockscreenMessageManager(this);
        this._promptStyling = new PromptStyling(this);
        this._avatarManager = new AvatarManager(this);
        this._cupertinoPromptManager = new CupertinoPromptManager(this);
        this._unlockDialogController = new UnlockDialogController(this);
        this._notifManager = new NotificationManager(this);

        this._themeManager.applyUserTheme();

        this._dialog = dialog;
        this._stageCaptureId = 0;
        this._consumedRestKeys = new Set();
        // GNOME 46 and 51 can remove the dialog before disable() runs, so teardown must not touch its actors.
        this._dialogUnavailable = false;
        dialog.connectObject('destroy', () => {
            if (this._stageCaptureId) {
                global.stage.disconnect(this._stageCaptureId);
                this._stageCaptureId = 0;
            }
            this._consumedRestKeys.clear();
            this._dialogUnavailable = true;
            this._wallpaperUpdateSeq = (this._wallpaperUpdateSeq ?? 0) + 1;
            this._stopSlideClock();
            this._clearIdleSources();
            if (this._monitorsChangedTimeoutId) {
                GLib.source_remove(this._monitorsChangedTimeoutId);
                this._monitorsChangedTimeoutId = 0;
            }
            this._dialog = null;
            this._promptActor = null;
            this._mainBox = null;
            this._originalClock = null;
            this._origLayout = null;
            if (this._promptStyling)
                this._promptStyling.onDialogDestroyed();
            if (this._cupertinoPromptManager)
                this._cupertinoPromptManager.onDialogDestroyed();
            if (this._unlockDialogController)
                this._unlockDialogController.onDialogDestroyed();
            if (this._avatarManager)
                this._avatarManager.onDialogDestroyed();
            if (this._notifManager)
                this._notifManager.onDialogDestroyed();
            if (this._wallpaperManager)
                this._wallpaperManager.onDialogDestroyed();
            if (this._messageManager)
                this._messageManager.onDialogDestroyed();
        }, this);
        this._originalClock = dialog._clock;
        this._injectionManager = new InjectionManager();
        this._idleSources = new Set();
        this._clockAnimation = DEFAULT_CLOCK_ANIMATION;
        this._promptAnimation = DEFAULT_PROMPT_ANIMATION;
        this._lockscreenMode = 'wack';
        this._cupertinoAlwaysShowUser = false;
        this._cupertinoShowNotifsOverride = false;
        this._showingInhibitHint = false;
        this._wallpaperUpdateSeq = 0;
        this._animationState = createAnimationState();

        initCache();

        if (Main.screenShield) {
            Main.screenShield.connectObject('active-changed', () => {
                if (Main.screenShield.active) {
                    if (!this._dialogUnavailable && this._dialog) {
                        this._updateCustomWallpaperOverlay();
                        this._updateClockAlphaAndPromptColor();
                        if (this._unlockDialogController)
                            this._unlockDialogController.syncLiveBlur(this._dialog);
                    }
                } else {
                    this._stopSlideClock();
                }
            }, this);

            if (Main.screenShield._loginManager) {
                Main.screenShield._loginManager.connectObject('prepare-for-sleep', (_lm, aboutToSuspend) => {
                    if (!aboutToSuspend && !this._dialogUnavailable && this._dialog) {
                        _log('[WACK/Extension] Resumed from sleep/hibernate, refreshing dynamic wallpaper vibrancy');
                        this._updateCustomWallpaperOverlay();
                        this._updateClockAlphaAndPromptColor();
                    }
                }, this);
            }
        }

        const lockDialogGroup = Main.screenShield._lockDialogGroup;

        // Clock replacement & setup
        dialog._stack.remove_child(dialog._clock);
        this._clock = new WackClock();
        dialog._clock = this._clock;
        this._clock.setDateStyle(this._dateStyle ?? 'full');
        lockDialogGroup.add_child(this._clock);

        this._loadSettings();
        this._unblankManager = new UnblankManager(this);

        this._clockLayoutManager.setup(dialog, lockDialogGroup);
        this._notifManager.setupNotifBlur(dialog._notificationsBox);
        this._promptActor = dialog._promptBox ?? dialog._stack;
        if (this._promptActor)
            this._promptActor.set_pivot_point(0.5, 0.5);

        // Wallpaper settings
        this._bgSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.background' });
        this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        const syncAlpha = () => this._updateClockAlpha();
        this._bgSettings.connectObject(
            'changed::picture-uri', syncAlpha,
            'changed::picture-uri-dark', syncAlpha,
            'changed::picture-options', syncAlpha,
            this
        );
        this._interfaceSettings.connectObject(
            'changed::color-scheme', syncAlpha,
            this
        );
        this._updateClockAlpha();

        // Install UnlockDialog controller hooks
        this._unlockDialogController.install(dialog, lockDialogGroup);

        // Setup MainBox layout and lockscreen message
        const mainBox = dialog._stack?.get_parent() ?? dialog.get_child_at_index(dialog.get_n_children() - 1);
        if (mainBox) {
            this._origLayout = mainBox.layout_manager;
            this._messageManager.setup(mainBox);
            mainBox.layout_manager = new WackLayout(
                this,
                dialog._stack,
                dialog._notificationsBox,
                dialog._otherUserButton,
                this._messageManager.scrollView
            );
            mainBox.queue_relayout();
            this._mainBox = mainBox;
            this._messageManager.update();
        }

        // Input handling
        dialog.connectObject('key-press-event', (actor, event) => {
            const keysym = event.get_key_symbol();
            if (!this._promptActive && this._handleRestKeyAction(keysym, event.get_state(), false))
                return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        }, this);

        // GNOME 51 dispatches key presses through a Clutter.KeyController on
        // the dialog before its key-press-event signal fires. Catch rest-state
        // shortcuts in the capture phase so Shift+N/Space never leak into the
        // password entry and Escape-to-sleep runs before GNOME opens the
        // prompt. Older shells keep using the bubble handler above.
        if (dialog._keyController) {
            this._stageCaptureId = global.stage.connect('captured-event',
                (_actor, event) => this._onStageCapturedEvent(event));
        }

        this._applyPromptModeLayout();

        Main.layoutManager.connectObject('monitors-changed', () => {
            this._positionClock();
            this._positionHint();
            this._notifManager.positionOverflow();
            this._applyPromptModeLayout();
            this._syncLockscreenMessageLayout();

            // Monitor hot-plug changes the virtual desktop geometry.
            // Rebuild the custom wallpaper actors after Mutter settles so
            // each monitor gets an overlay with the correct x/y/size.
            if (this._monitorsChangedTimeoutId) {
                GLib.source_remove(this._monitorsChangedTimeoutId);
                this._monitorsChangedTimeoutId = 0;
            }
            this._monitorsChangedTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                this._monitorsChangedTimeoutId = 0;
                if (!this._isActive || this._dialogUnavailable || !this._dialog)
                    return GLib.SOURCE_REMOVE;

                this._wallpaperManager?.teardown();
                this._updateCustomWallpaperOverlay();

                return GLib.SOURCE_REMOVE;
            });
        }, this);
    }

    _isRestState() {
        const dialog = this._dialog;
        if (!dialog || this._dialogUnavailable)
            return false;
        if (this._promptActive)
            return false;

        const promptBox = dialog._promptBox;
        if (promptBox && promptBox.visible)
            return false;
        if (dialog._activePage && promptBox && dialog._activePage === promptBox)
            return false;

        return true;
    }

    _eventTargetsDialog(event) {
        const dialog = this._dialog;
        const source = event.get_source();
        if (!dialog || !source)
            return false;

        let actor = source;
        while (actor) {
            if (actor === dialog)
                return true;
            actor = actor.get_parent ? actor.get_parent() : null;
        }
        return false;
    }

    _handleRestKeyAction(keysym, state, consumeSpace = false) {
        if (keysym === Clutter.KEY_Escape && this._escToSleep) {
            if (this._lockscreenMode === 'cupertino' && this._cupertinoAlwaysShowUser) {
                if (this._cupertinoShowNotifsOverride) {
                    this._cupertinoShowNotifsOverride = false;
                    this._updateCupertinoRestState(true);
                    return true;
                }
            }
            if (Main.screenShield._loginManager) {
                if (this._isSleepInhibited()) {
                    this._showInhibitHint(this.gettext('Sleep prevented by an active process'));
                } else {
                    if (Main.screenShield._loginManager.suspend)
                        Main.screenShield._loginManager.suspend();
                    else
                        SystemActions.getDefault().activateSuspend();
                }
                return true;
            }
        }

        if (this._lockscreenMode === 'cupertino' && this._cupertinoAlwaysShowUser) {
            const shiftPressed = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;
            if (shiftPressed && (keysym === Clutter.KEY_N || keysym === Clutter.KEY_n)) {
                if (this._notifManager.getNativeNotifCount() > 0 || this._cupertinoShowNotifsOverride) {
                    this._cupertinoPromptManager.hintIsToggle = false;
                    this._cupertinoShowNotifsOverride = !this._cupertinoShowNotifsOverride;
                    this._updateCupertinoRestState(true);
                }
                return true;
            }
        }

        if (consumeSpace && (keysym === Clutter.KEY_space || keysym === Clutter.KEY_KP_Space))
            return true;

        return false;
    }

    _onStageCapturedEvent(event) {
        if (!this._isActive || this._dialogUnavailable || !this._dialog)
            return Clutter.EVENT_PROPAGATE;

        const eventType = event.type();
        if (eventType !== Clutter.EventType.KEY_PRESS &&
            eventType !== Clutter.EventType.KEY_RELEASE)
            return Clutter.EVENT_PROPAGATE;

        if (!this._eventTargetsDialog(event))
            return Clutter.EVENT_PROPAGATE;

        const keysym = event.get_key_symbol();
        if (eventType === Clutter.EventType.KEY_RELEASE) {
            if (this._consumedRestKeys.delete(keysym))
                return Clutter.EVENT_STOP;
            return Clutter.EVENT_PROPAGATE;
        }

        if (!this._isRestState())
            return Clutter.EVENT_PROPAGATE;

        if (!this._handleRestKeyAction(keysym, event.get_state(), true))
            return Clutter.EVENT_PROPAGATE;

        this._consumedRestKeys.add(keysym);
        return Clutter.EVENT_STOP;
    }

    _loadSettings() {
        this._notifShowInLockScreen = true;
        this._notifSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' });
        this._notifShowInLockScreen = this._notifSettings.get_boolean('show-in-lock-screen');
        this._notifSettings.connectObject('changed::show-in-lock-screen', () => {
            this._notifShowInLockScreen = this._notifSettings.get_boolean('show-in-lock-screen');
        }, this);

        this._settings = this.getSettings();

        const syncClockAnimation = () => {
            this._clockAnimation = getAnimationSetting(this._settings, 'clock-animation', DEFAULT_CLOCK_ANIMATION, CLOCK_ANIMATIONS);
        };
        const syncPromptAnimation = () => {
            this._promptAnimation = getAnimationSetting(this._settings, 'prompt-animation', DEFAULT_PROMPT_ANIMATION, PROMPT_ANIMATIONS);
        };
        const syncLockscreenMode = () => {
            this._lockscreenMode = this._settings.get_string('lockscreen-mode') ?? 'wack';
            this._applyPromptModeLayout();
            if (this._dialog?._updateUserSwitchVisibility)
                this._dialog._updateUserSwitchVisibility();
            this._cupertinoShowNotifsOverride = false;

            const progress = this._dialog?._adjustment?.value ?? 0;
            const isCupertino = this._lockscreenMode === 'cupertino';
            const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const targetRadius = isCupertino ? 0 : PROMPT_BLUR_RADIUS * scaleFactor * progress;
            const targetBrightness = isCupertino ? 1.0 : 1.0 - (1.0 - BACKGROUND_BLURRING_BRIGHTNESS) * progress;

            for (const widget of this._dialog?._backgroundGroup ?? []) {
                const effect = widget.get_effect('blur');
                if (effect) effect.set({ radius: targetRadius, brightness: targetBrightness });
            }
            this._setCustomWallpaperBlur(targetRadius, targetBrightness);

            if (this._notifManager._notifBox) {
                this._notifManager._notifBox.opacity = isCupertino ? Math.round(255 * (1 - progress)) : 255;
            }
            if (this._hintContainer) {
                this._hintContainer.opacity = isCupertino ? Math.round(255 * (1 - progress)) : (progress > 0 ? 0 : 255);
            }
            this._updateLockscreenMessage();
        };

        syncClockAnimation();
        syncPromptAnimation();
        syncLockscreenMode();

        const syncCupertinoAlwaysShowUser = () => {
            this._cupertinoAlwaysShowUser = this._settings.get_boolean('cupertino-always-show-user');
            this._cupertinoShowNotifsOverride = false;
            this._updateCupertinoRestState(true);
        };
        syncCupertinoAlwaysShowUser();

        const syncEscToSleep = () => {
            this._escToSleep = this._settings.get_boolean('esc-to-sleep');
        };
        syncEscToSleep();

        const syncCupertinoUnlockFade = () => {
            this._syncCupertinoUnlockFade();
        };
        syncCupertinoUnlockFade();

        const syncCrossfadeSpeed = () => {
            const speed = this._settings.get_string('cupertino-crossfade-speed') || 'slow';
            if (speed === 'slow')
                this._cupertinoUnlockFadeDuration = CROSSFADE_SPEED_SLOW;
            else if (speed === 'fast')
                this._cupertinoUnlockFadeDuration = CROSSFADE_SPEED_FAST;
            else
                this._cupertinoUnlockFadeDuration = CUPERTINO_UNLOCK_FADE_DURATION;
        };
        syncCrossfadeSpeed();

        const syncCursorBlink = () => {
            this._cursorBlink = this._settings.get_boolean('cursor-blink') ?? true;
            if (this._promptActive) {
                this._startCursorBlink();
            } else {
                this._stopCursorBlink();
            }
        };
        syncCursorBlink();

        const syncCustomWallpaper = () => {
            this._updateCustomWallpaperOverlay();
            this._updateClockAlphaAndPromptColor();
        };
        syncCustomWallpaper();

        const syncDateStyle = () => {
            this._dateStyle = this._settings.get_string('date-style') ?? 'full';
            if (this._clock)
                this._clock.setDateStyle(this._dateStyle);
        };
        syncDateStyle();

        const syncClockOptions = () => {
            if (!this._clock)
                return;
            this._clock.setWeight(this._settings.get_string('clock-weight'));
            const format = this._settings.get_string('clock-format');
            this._clock.setClockFormat(format === 'system' ? null : format);
            this._clock.setTint(this._settings.get_boolean('clock-tint'));
        };
        syncClockOptions();

        const syncStatusCorner = () => this._syncStatusCorner();
        syncStatusCorner();

        // GNOME's ease() already honours "Reduce Animation"; the unlock
        // crossfade is timer-driven, so it has to be gated explicitly.
        St.Settings.get().connectObject('notify::enable-animations', syncCupertinoUnlockFade, this);

        Main.extensionManager.connectObject('extension-state-changed', (_obj, ext) => {
            if (ext.uuid === 'wack-shell@rinzler69-wastaken.github.com') {
                syncCupertinoUnlockFade();
            }
        }, this);

        this._settings.connectObject(
            'changed::clock-animation', syncClockAnimation,
            'changed::prompt-animation', syncPromptAnimation,
            'changed::lockscreen-mode', () => {
                syncLockscreenMode();
                syncStatusCorner();
            },
            'changed::cupertino-always-show-user', syncCupertinoAlwaysShowUser,
            'changed::esc-to-sleep', syncEscToSleep,
            'changed::cupertino-unlock-fade', syncCupertinoUnlockFade,
            'changed::cupertino-crossfade-speed', syncCrossfadeSpeed,
            'changed::prompt-vibrancy', () => this._updateClockAlphaAndPromptColor(),
            'changed::cursor-blink', syncCursorBlink,
            'changed::cupertino-lockscreen-message-enable', () => this._updateLockscreenMessage(),
            'changed::cupertino-lockscreen-message-text', () => this._updateLockscreenMessage(),
            'changed::lockscreen-wallpaper-enable', syncCustomWallpaper,
            'changed::lockscreen-wallpaper-path', syncCustomWallpaper,
            'changed::lockscreen-wallpaper-monitors', syncCustomWallpaper,
            'changed::date-style', syncDateStyle,
            'changed::clock-weight', syncClockOptions,
            'changed::clock-format', syncClockOptions,
            'changed::clock-tint', syncClockOptions,
            'changed::status-corner', syncStatusCorner,
            'changed::password-indicators', () => this._unlockDialogController?.syncPasswordIndicators(),
            this
        );
    }

    _updateClockAlpha() {
        this._updateClockAlphaAndPromptColor();
    }

    async _updateClockAlphaAndPromptColor() {
        if (!this._isActive || !this._dialog || this._dialogUnavailable)
            return;
        const dialog = this._dialog;
        const seq = ++this._wallpaperUpdateSeq;

        if (!this._bgSettings)
            this._bgSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.background' });
        if (!this._interfaceSettings)
            this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });

        const colorScheme = this._interfaceSettings.get_enum('color-scheme');
        const style = this._bgSettings.get_enum('picture-options');

        const customWallpaperEnabled = this._settings?.get_boolean('lockscreen-wallpaper-enable') ?? false;
        // The prompt sits on the primary monitor, so sample that monitor's wallpaper.
        const customWallpaperPath = this._wallpaperManager?.getPathForMonitor(Main.layoutManager.primaryIndex) ?? '';
        let uri;
        let inactiveUri;
        if (customWallpaperEnabled && customWallpaperPath && Gio.File.new_for_path(customWallpaperPath).query_exists(null)) {
            uri = Gio.File.new_for_path(customWallpaperPath).get_uri();
            inactiveUri = uri; // custom wallpaper is the same for both variants
        } else {
            uri = this._bgSettings.get_string(
                colorScheme === 1 ? 'picture-uri-dark' : 'picture-uri'
            );
            inactiveUri = this._bgSettings.get_string(
                colorScheme === 1 ? 'picture-uri' : 'picture-uri-dark'
            );
        }

        const isColor = (style === 0 && !customWallpaperEnabled);
        const primaryColor = this._bgSettings.get_string('primary-color');
        const secondaryColor = this._bgSettings.get_string('secondary-color');
        const shadingType = this._bgSettings.get_enum('color-shading-type');

        let wellH = 0;
        const restPrompt = this._cupertinoPromptManager?.restPrompt ?? null;
        if (restPrompt?._userWell) {
            const [, , , hSize] = restPrompt._userWell.get_preferred_size();
            wellH = hSize > 0 ? hSize : 0;
        }

        let yCenterFraction = null;
        let promptBounds = null;
        const authPrompt = this._dialog?._authPrompt ?? this._dialog?._promptBox?._authPrompt;
        const entry = this._findPromptEntry(authPrompt) ?? restPrompt?._hintBox;
        if (entry && entry.get_stage && entry.get_stage()) {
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

        let cancelBounds = null;
        const cancelButton = authPrompt?.cancelButton;
        if (cancelButton && cancelButton.get_stage()) {
            const [cxTrans, cyTrans] = cancelButton.get_transformed_position();
            const cwTrans = cancelButton.get_width() || 34;
            const chTrans = cancelButton.get_height() || 34;
            const monitor = Main.layoutManager?.primaryMonitor;
            const monitorX = monitor ? monitor.x : 0;
            const monitorY = monitor ? monitor.y : 0;
            const monitorHeight = monitor ? monitor.height : 1080;
            const monitorWidth = monitor ? monitor.width : 1920;
            if (cwTrans > 0 && chTrans > 0 && monitorWidth > 0 && monitorHeight > 0 && cxTrans >= monitorX && cyTrans >= monitorY) {
                cancelBounds = {
                    x1: Math.max(0, Math.min(1, (cxTrans - monitorX) / monitorWidth)),
                    x2: Math.max(0, Math.min(1, (cxTrans + cwTrans - monitorX) / monitorWidth)),
                    y1: Math.max(0, Math.min(1, (cyTrans - monitorY) / monitorHeight)),
                    y2: Math.max(0, Math.min(1, (cyTrans + chTrans - monitorY) / monitorHeight)),
                };
            }
        }

        let avatarBounds = null;
        const avatarButton = restPrompt?._avatarButton
            ?? authPrompt?._userWell?.get_child()?._avatarButton;
        if (avatarButton && avatarButton.get_stage && avatarButton.get_stage()) {
            const [axTrans, ayTrans] = avatarButton.get_transformed_position();
            const awTrans = avatarButton.get_width() || 56;
            const ahTrans = avatarButton.get_height() || 56;
            const monitor = Main.layoutManager?.primaryMonitor;
            const monitorX = monitor ? monitor.x : 0;
            const monitorY = monitor ? monitor.y : 0;
            const monitorHeight = monitor ? monitor.height : 1080;
            const monitorWidth = monitor ? monitor.width : 1920;
            if (awTrans > 0 && ahTrans > 0 && monitorWidth > 0 && monitorHeight > 0 && axTrans >= monitorX && ayTrans >= monitorY) {
                avatarBounds = {
                    x1: Math.max(0, Math.min(1, (axTrans - monitorX) / monitorWidth)),
                    x2: Math.max(0, Math.min(1, (axTrans + awTrans - monitorX) / monitorWidth)),
                    y1: Math.max(0, Math.min(1, (ayTrans - monitorY) / monitorHeight)),
                    y2: Math.max(0, Math.min(1, (ayTrans + ahTrans - monitorY) / monitorHeight)),
                };
            }
        }

        let a11yBounds = null;
        const a11yButton = dialog?._a11yMenuButton
            ?? dialog?._bottomButtonGroup?._a11yMenuButton
            ?? dialog?._bottomButtonGroup?.get_children().find(c => c.has_style_class_name('a11y-button'));
        if (a11yButton && a11yButton.get_stage()) {
            const [axTrans, ayTrans] = a11yButton.get_transformed_position();
            const awTrans = a11yButton.get_width() || A11Y_BUTTON_WIDTH;
            const ahTrans = a11yButton.get_height() || A11Y_BUTTON_HEIGHT;
            const monitor = Main.layoutManager?.primaryMonitor;
            const monitorX = monitor ? monitor.x : 0;
            const monitorY = monitor ? monitor.y : 0;
            const monitorHeight = monitor ? monitor.height : 1080;
            const monitorWidth = monitor ? monitor.width : 1920;
            if (awTrans > 0 && ahTrans > 0 && monitorWidth > 0 && monitorHeight > 0 && axTrans >= monitorX && ayTrans >= monitorY) {
                const effectiveX = axTrans + A11Y_BUTTON_X_OFFSET;
                const effectiveY = ayTrans + A11Y_BUTTON_Y_OFFSET;
                a11yBounds = {
                    x1: Math.max(0, Math.min(1, (effectiveX - monitorX) / monitorWidth)),
                    x2: Math.max(0, Math.min(1, (effectiveX + awTrans - monitorX) / monitorWidth)),
                    y1: Math.max(0, Math.min(1, (effectiveY - monitorY) / monitorHeight)),
                    y2: Math.max(0, Math.min(1, (effectiveY + ahTrans - monitorY) / monitorHeight)),
                };
            }
        }

        let sessionBounds = null;
        const sessionButton = dialog?._authMenuButton
            ?? dialog?._sessionMenuButton?._button
            ?? dialog?._sessionMenuButton?.get_child()
            ?? dialog?._sessionMenuButton
            ?? dialog?._bottomButtonGroup?._authMenuButton
            ?? dialog?._bottomButtonGroup?._sessionMenuButton?._button
            ?? dialog?._bottomButtonGroup?._sessionMenuButton
            ?? dialog?._bottomButtonGroup?.get_children().find(c => c.has_style_class_name('login-dialog-auth-menu-button') || c.has_style_class_name('login-dialog-session-list-button'));
        if (sessionButton && sessionButton.get_stage()) {
            const [sxTrans, syTrans] = sessionButton.get_transformed_position();
            const swTrans = sessionButton.get_width() || SESSION_BUTTON_WIDTH;
            const shTrans = sessionButton.get_height() || SESSION_BUTTON_HEIGHT;
            const monitor = Main.layoutManager?.primaryMonitor;
            const monitorX = monitor ? monitor.x : 0;
            const monitorY = monitor ? monitor.y : 0;
            const monitorHeight = monitor ? monitor.height : 1080;
            const monitorWidth = monitor ? monitor.width : 1920;
            if (swTrans > 0 && shTrans > 0 && monitorWidth > 0 && monitorHeight > 0 && sxTrans >= monitorX && syTrans >= monitorY) {
                const effectiveX = sxTrans + SESSION_BUTTON_X_OFFSET;
                const effectiveY = syTrans + SESSION_BUTTON_Y_OFFSET;
                sessionBounds = {
                    x1: Math.max(0, Math.min(1, (effectiveX - monitorX) / monitorWidth)),
                    x2: Math.max(0, Math.min(1, (effectiveX + swTrans - monitorX) / monitorWidth)),
                    y1: Math.max(0, Math.min(1, (effectiveY - monitorY) / monitorHeight)),
                    y2: Math.max(0, Math.min(1, (effectiveY + shTrans - monitorY) / monitorHeight)),
                };
            }
        }

        const wallpaperParams = {
            uri,
            isColor,
            primaryColor,
            secondaryColor,
            shadingType,
            wellH,
            yCenterFraction,
            promptBounds,
            cancelBounds,
            avatarBounds,
            a11yBounds,
            sessionBounds,
            suspendBounds: null,
            restartBounds: null,
            powerOffBounds: null,
            vibrancyMode: this._settings?.get_string('prompt-vibrancy') ?? 'tonal',
        };
        const textLuminance = this._clock ? this._clock.getTextLuminance() : 1.0;

        if (uri && uri.toLowerCase().endsWith('.xml')) {
            precacheSlideshow(wallpaperParams).catch(err => {
                _logError(`[WACK/Extension] precacheSlideshow background warm error: ${err}`);
            });
        }

        // For ACRYLIC vibrancy, the inactive Light/Dark variant needs its PNG pre-generated
        // in the user session so the cross-session manifest can publish a complete
        // presentation package for both variants before GDM is entered.
        // Reuse the same prompt/UI bounds — the chip region is identical regardless
        // of which wallpaper is displayed.
        const hasDistinctInactive = !isColor && inactiveUri && inactiveUri !== uri;
        const inactiveWallpaperParams = hasDistinctInactive
            ? { ...wallpaperParams, uri: inactiveUri }
            : null;

        const [clockState, promptColor, inactiveClockState, inactivePromptColor] = await Promise.all([
            getWallpaperClockState({ ...wallpaperParams, textLuminance }),
            getWallpaperPromptColor(wallpaperParams),
            inactiveWallpaperParams ? getWallpaperClockState({ ...inactiveWallpaperParams, textLuminance }) : Promise.resolve(null),
            inactiveWallpaperParams ? getWallpaperPromptColor(inactiveWallpaperParams) : Promise.resolve(null),
        ]);

        if (seq !== this._wallpaperUpdateSeq || !this._isActive ||
            this._dialogUnavailable || this._dialog !== dialog)
            return;

        const alpha = clockState?.alpha ?? 0.6;
        const clockSample = clockState?.sample ?? null;
        const inactiveAlpha = inactiveClockState?.alpha ?? null;
        const inactiveClockSample = inactiveClockState?.sample ?? null;

        _log(`[WACK/Extension] _updateClockAlphaAndPromptColor - uri: ${uri}, alpha: ${alpha}, yCenterFraction: ${yCenterFraction}`);

        if (dialog?._clock)
            dialog._clock.setWallpaperAlpha(alpha, promptColor, clockSample);

        if (this._clockLayoutManager?.updateHintStyle)
            this._clockLayoutManager.updateHintStyle(promptColor, alpha);

        // <GDM_EXCLUDE>
        if (this._crossSessionManager)
            this._crossSessionManager.setClockAlphaAndPromptColor(alpha, promptColor, inactiveAlpha, inactivePromptColor, clockSample, inactiveClockSample);
        // </GDM_EXCLUDE>

        const activeRestPrompt = this._cupertinoPromptManager?.restPrompt;
        if (activeRestPrompt?.updateVisuals) {
            activeRestPrompt.updateVisuals(promptColor, alpha);
        } else if (activeRestPrompt?.updateAvatarVibrancy && promptColor?.avatarColor) {
            activeRestPrompt.updateAvatarVibrancy(promptColor.avatarColor);
        }

        if (this._messageManager?.updateForeground)
            this._messageManager.updateForeground(promptColor, alpha);

        if (a11yButton && promptColor)
            this._applyA11yButtonBackground(a11yButton, promptColor);
        if (sessionButton && promptColor)
            this._applySessionButtonBackground(sessionButton, promptColor);

        this._lastPromptColor = promptColor;
        this._lastClockAlpha = alpha;

        if (promptColor?.transitionInfo?.remainingDuration != null && promptColor.transitionInfo.remainingDuration > 0) {
            const delaySec = Math.max(1, Math.min(3600, promptColor.transitionInfo.remainingDuration + 0.5));
            this._armSlideClock(delaySec * 1000);
        } else {
            this._stopSlideClock();
        }

        if (this._notifManager) {
            this._notifManager.setVibrancyInverse(promptColor);
        }

        const currentAuthPrompt = this._dialog?._authPrompt ?? this._dialog?._promptBox?._authPrompt;
        const isCupertino = this._lockscreenMode === 'cupertino';
        if (promptColor) {
            const entry = this._findPromptEntry(currentAuthPrompt);
            if (entry)
                this._applyPromptEntryBackground(entry, promptColor);
            if (currentAuthPrompt?.cancelButton)
                this._applyCancelButtonBackground(currentAuthPrompt.cancelButton, isCupertino ? promptColor : null);
            if (this._promptStyling)
                this._promptStyling.updatePromptMessageStyle(promptColor, alpha);
        }
    }

    _armSlideClock(delayMs) {
        this._stopSlideClock();
        if (!Main.screenShield || !Main.screenShield.active)
            return;

        _log(`[WACK/Extension] Arming slide clock timer for ${Math.round(delayMs / 1000)}s`);
        this._slideClockTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._slideClockTimeoutId = 0;
            if (!this._isActive || this._dialogUnavailable || !this._dialog)
                return GLib.SOURCE_REMOVE;
            if (Main.screenShield && Main.screenShield.active) {
                _log('[WACK/Extension] Slide clock timer triggered, refreshing wallpaper vibrancy');
                this._updateCustomWallpaperOverlay();
                this._updateClockAlphaAndPromptColor();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopSlideClock() {
        if (this._slideClockTimeoutId) {
            GLib.source_remove(this._slideClockTimeoutId);
            this._slideClockTimeoutId = 0;
        }
    }

    _clearIdleSources() {
        if (!this._idleSources)
            return;
        for (const id of this._idleSources)
            GLib.source_remove(id);
        this._idleSources.clear();
    }

    _idleAdd(priority, func, binding = null) {
        let id;
        const wrapped = () => {
            if (!this._isActive || this._dialogUnavailable) {
                this._idleSources.delete(id);
                return GLib.SOURCE_REMOVE;
            }
            const result = binding ? func.call(binding) : func();
            if (result === GLib.SOURCE_REMOVE)
                this._idleSources.delete(id);
            return result;
        };
        id = GLib.idle_add(priority, wrapped);
        this._idleSources.add(id);
        return id;
    }

    _onPromptShow() {
        const isCupertino = this._lockscreenMode === 'cupertino';
        if (isCupertino) {
            if (this._promptActor) {
                this._promptActor.remove_style_class_name('wack-cupertino-rest');
                this._promptActor.add_style_class_name('wack-cupertino-prompt');
            }
            this._cupertinoToPrompt = true;
            this._setupCupertinoAvatarOverride();
        }
        if (this._lastPromptColor) {
            if (isCupertino && this._notifManager) {
                this._notifManager.setVibrancyInverse(this._lastPromptColor);
            }
            const currentAuthPrompt = this._dialog?._authPrompt ?? this._dialog?._promptBox?._authPrompt;
            const entry = this._findPromptEntry(currentAuthPrompt);
            if (entry && entry._wackColor !== this._lastPromptColor)
                this._applyPromptEntryBackground(entry, this._lastPromptColor);
            if (isCupertino && currentAuthPrompt?.cancelButton && currentAuthPrompt.cancelButton._wackColor !== this._lastPromptColor)
                this._applyCancelButtonBackground(currentAuthPrompt.cancelButton, this._lastPromptColor);
            if (this._promptStyling)
                this._promptStyling.updatePromptMessageStyle(this._lastPromptColor, this._lastClockAlpha);
        } else if (isCupertino) {
            this._updateClockAlphaAndPromptColor();
        }
        this._startCursorBlink();
    }

    _onPromptHide() {
        this._stopCursorBlink();
        if (this._notifManager._notifBox) {
            this._notifManager.enforceCardLimit(this._notifManager._notifBox);
        }
        this._updateCupertinoRestState();

        if (this._lockscreenMode === 'cupertino') {
            const hasNotifs = this._notifManager.hasVisibleNotifs();
            this._cupertinoIconSnap = !hasNotifs;
            this._cupertinoToPrompt = false;
        }
    }

    // Delegations to sub-managers
    _getLockscreenMessageActor() { return this._messageManager ? this._messageManager.getMessageActor() : null; }
    _syncLockscreenMessageFade() { if (this._messageManager) this._messageManager.syncFade(); }
    _syncLockscreenMessageLayout() { if (this._messageManager) this._messageManager.syncLayout(); }
    _updateLockscreenMessage() { if (this._messageManager) this._messageManager.update(); }

    _findPromptEntry(actor) { return this._promptStyling ? this._promptStyling.findPromptEntry(actor) : null; }
    _startCursorBlink() { if (this._promptStyling) this._promptStyling.startCursorBlink(); }
    _stopCursorBlink() { if (this._promptStyling) this._promptStyling.stopCursorBlink(); }
    _applyPromptEntryBackground(entry, color) { if (this._promptStyling) this._promptStyling.applyPromptEntryBackground(entry, color); }
    _applyCancelButtonBackground(button, color) { if (this._promptStyling) this._promptStyling.applyCancelButtonBackground(button, color); }
    _applyA11yButtonBackground(button, color) { if (this._promptStyling) this._promptStyling.applyA11yButtonBackground(button, color); }
    _applySessionButtonBackground(button, color) { if (this._promptStyling) this._promptStyling.applySessionButtonBackground(button, color); }
    _clearCupertinoPromptBackground() { if (this._promptStyling) this._promptStyling.clearCupertinoPromptBackground(); }
    _clearBottomButtonsBackground() { if (this._promptStyling) this._promptStyling.clearBottomButtonsBackground(); }
    _onAuthPromptAllocation() { if (this._promptStyling) this._promptStyling.onAuthPromptAllocation(); }

    _setupCupertinoAvatarOverride() { if (this._avatarManager) this._avatarManager.setupCupertinoAvatarOverride(); }
    _teardownCupertinoAvatarOverride() { if (this._avatarManager) this._avatarManager.teardownCupertinoAvatarOverride(); }

    _updateCustomWallpaperOverlay() {
        this._wallpaperManager?.updateCustomWallpaperOverlay().catch(e =>
            _logError(`[WACK/Extension] custom wallpaper update failed: ${e}`));
    }
    _setCustomWallpaperBlur(radius, brightness) { if (this._wallpaperManager) this._wallpaperManager.setCustomWallpaperBlur(radius, brightness); }

    _positionClock() { if (this._clockLayoutManager) this._clockLayoutManager.positionClock(); }
    _positionHint() { if (this._clockLayoutManager) this._clockLayoutManager.positionHint(); }
    _getClockAnimationParams() { return this._clockLayoutManager ? this._clockLayoutManager.getClockAnimationParams() : {}; }

    _tempSessionModeOverride() { if (this._themeManager) this._themeManager.tempSessionModeOverride(); }
    _restoreSessionMode() { if (this._themeManager) this._themeManager.restoreSessionMode(); }
    _getUserThemeFile() { return this._themeManager ? this._themeManager.getUserThemeFile() : null; }

    triggerSwitchUser() { if (this._cupertinoPromptManager) this._cupertinoPromptManager.triggerSwitchUser(); }
    triggerToggleNotifications() { if (this._cupertinoPromptManager) this._cupertinoPromptManager.triggerToggleNotifications(); }
    _createCupertinoRestPrompt() { if (this._cupertinoPromptManager) this._cupertinoPromptManager.createCupertinoRestPrompt(); }
    _syncCupertinoHint() { if (this._cupertinoPromptManager) this._cupertinoPromptManager.syncCupertinoHint(); }
    _showInhibitHint(message) { if (this._cupertinoPromptManager) this._cupertinoPromptManager.showInhibitHint(message); }
    _isSleepInhibited() { return this._cupertinoPromptManager ? this._cupertinoPromptManager.isSleepInhibited() : false; }
    _updateCupertinoHintCycle() { if (this._cupertinoPromptManager) this._cupertinoPromptManager.updateCupertinoHintCycle(); }
    _destroyCupertinoRestPrompt() { if (this._cupertinoPromptManager) this._cupertinoPromptManager.destroyCupertinoRestPrompt(); }
    _updateCupertinoRestState(animate = false) { if (this._cupertinoPromptManager) this._cupertinoPromptManager.updateCupertinoRestState(animate); }
    _applyPromptModeLayout() { if (this._cupertinoPromptManager) this._cupertinoPromptManager.applyPromptModeLayout(); }

    // <GDM_EXCLUDE>
    _syncCrossSessionManager() {
        if (Main.sessionMode.currentMode === 'gdm') {
            if (this._crossSessionManager) {
                this._crossSessionManager.disable();
                this._crossSessionManager = null;
            }
            return;
        }

        if (!this._crossSessionManager) {
            const managerFile = this.dir?.get_child('crossSessionManager.js');
            if (!managerFile || !managerFile.query_exists(null))
                return;

            import('./crossSessionManager.js').then(module => {
                if (!this._isActive) return;
                if (this._crossSessionManager) return;
                this._crossSessionManager = new module.CrossSessionManager(this.getSettings());
                this._crossSessionManager.enable();
            }).catch(err => {
                _logError(`[WACK/GDM] Failed to dynamically load CrossSessionManager: ${err.message}`);
            });
        }
    }
    // </GDM_EXCLUDE>

    _syncCupertinoUnlockFade() {
        if (!this._settings)
            return;

        const wackShell = Main.extensionManager.lookup('wack-shell@rinzler69-wastaken.github.com');
        const wackShellEnabled = wackShell && wackShell.state === 1;
        const isPowerSaver = this._powerProfilesProxy?.ActiveProfile === 'power-saver';
        this._cupertinoUnlockFade = this._settings.get_string('lockscreen-mode') === 'cupertino' &&
            wackShellEnabled &&
            this._settings.get_boolean('cupertino-unlock-fade') &&
            !isPowerSaver &&
            St.Settings.get().enable_animations;
    }

    _syncStatusCorner() {
        const enabled = this._isActive && this._lockscreenMode === 'cupertino' &&
            (this._settings?.get_boolean('status-corner') ?? false);
        if (enabled)
            Main.panel.add_style_class_name('wack-status-corner');
        else
            Main.panel.remove_style_class_name('wack-status-corner');
    }

    // Guideline EGO-M-008: Documenting use of unlock-dialog.
    // This extension runs in the 'unlock-dialog' session mode to customize the
    // GNOME Shell lock screen. We perform the following modifications:
    // - Replace the default clock widget (dialog._clock) with our WackClock to
    //   display a macOS-style lockscreen clock, wallpaper-tinted and repositioned
    //   via ClockLayoutManager.
    // - Install UnlockDialogController hooks on the UnlockDialog to drive our
    //   custom unlock crossfade animations.
    // - Replace mainBox's layout_manager with WackLayout to reposition the
    //   prompt stack, notifications box, and other-user button.
    // - Apply blur styling to the notifications box (NotificationManager) and
    //   custom rendering to the lockscreen message (LockscreenMessageManager).
    // - Hook Main.screenShield's 'active-changed' signal to refresh the custom
    //   wallpaper overlay, and intercept key-press-event on the dialog for our
    //   Escape-to-sleep and Cupertino rest-state behavior.
    //
    // In this disable() method, we cleanly revert all changes, restore all overridden
    // methods/injections to their original implementations, and destroy/nullify all
    // custom UI elements, ensuring no resource leaks or state contamination in the
    // GNOME Shell session.
    disable() {
        if (Main.screenShield)
            Main.screenShield.disconnectObject(this);

        if (Main.screenShield?._loginManager)
            Main.screenShield._loginManager.disconnectObject(this);
        this._stopSlideClock();

        this._isActive = false;
        this._wallpaperUpdateSeq = (this._wallpaperUpdateSeq ?? 0) + 1;

        if (this._stageCaptureId) {
            global.stage.disconnect(this._stageCaptureId);
            this._stageCaptureId = 0;
        }
        if (this._consumedRestKeys)
            this._consumedRestKeys.clear();

        // <GDM_EXCLUDE>
        if (this._gdmManager) {
            this._gdmManager.disable();
            this._gdmManager = null;
        }
        if (this._crossSessionManager) {
            this._crossSessionManager.disable();
            this._crossSessionManager = null;
        }
        // </GDM_EXCLUDE>

        if (this._bgSettings) {
            this._bgSettings.disconnectObject(this);
            this._bgSettings = null;
        }

        if (this._interfaceSettings) {
            this._interfaceSettings.disconnectObject(this);
            this._interfaceSettings = null;
        }

        clearCache();

        St.Settings.get().disconnectObject(this);

        if (Main.panel) {
            Main.panel.remove_all_transitions();
            Main.panel.translation_y = 0;
            Main.panel.opacity = 255;
            Main.panel.remove_style_class_name('wack-status-corner');
        }

        if (this._unblankManager) {
            this._unblankManager.destroy();
            this._unblankManager = null;
        }

        this._clearIdleSources();

        if (this._unlockDialogController) {
            this._unlockDialogController.uninstall(this._dialog);
            this._unlockDialogController = null;
        }

        if (this._wallpaperManager) {
            this._wallpaperManager.teardown();
            this._wallpaperManager = null;
        }

        if (this._notifManager) {
            this._notifManager.teardownNotifBlur();
            this._notifManager = null;
        }

        if (this._cupertinoPromptManager) {
            this._cupertinoPromptManager.teardown();
            this._cupertinoPromptManager = null;
        }

        if (this._avatarManager) {
            this._avatarManager.teardownCupertinoAvatarOverride();
            this._avatarManager = null;
        }

        if (this._promptStyling) {
            this._promptStyling.teardown();
            this._promptStyling = null;
        }

        if (this._themeManager) {
            this._themeManager.teardown();
            this._themeManager = null;
        }

        const dialogAlive = this._dialog && !this._dialogUnavailable;
        resetAnimationActors(this._clockWrapper, dialogAlive ? this._promptActor : null);
        if (dialogAlive) {
            const authPrompt = this._dialog._authPrompt ?? this._dialog._promptBox?._authPrompt;
            const mainBox = authPrompt?._mainBox;
            if (mainBox) mainBox.opacity = 255;
            this._dialog.opacity = 255;
        }

        if (this._monitorsChangedTimeoutId) {
            GLib.source_remove(this._monitorsChangedTimeoutId);
            this._monitorsChangedTimeoutId = 0;
        }

        if (Main.extensionManager)
            Main.extensionManager.disconnectObject(this);

        if (this._settings) {
            this._settings.disconnectObject(this);
            this._settings = null;
        }

        if (this._powerProfilesProxy) {
            this._powerProfilesProxy.disconnectObject(this);
            this._powerProfilesProxy = null;
        }

        if (this._notifSettings) {
            this._notifSettings.disconnectObject(this);
            this._notifSettings = null;
        }
        this._notifShowInLockScreen = false;

        if (this._injectionManager) {
            this._injectionManager.clear();
            this._injectionManager = null;
        }



        if (this._dialog && !this._dialogUnavailable) {
            if (this._dialog._notificationsBox) {
                this._dialog._notificationsBox.disconnectObject(this);
            }
            this._dialog.disconnectObject(this);
        }
        Main.layoutManager.disconnectObject(this);

        const lockDialogGroup = Main.screenShield ? Main.screenShield._lockDialogGroup : null;

        if (this._clockLayoutManager) {
            this._clockLayoutManager.teardown(this._dialog, lockDialogGroup);
            this._clockLayoutManager = null;
        }

        if (this._clock) {
            if (lockDialogGroup) {
                lockDialogGroup.remove_child(this._clock);
            }
            this._clock.destroy();
            this._clock = null;
        }

        if (dialogAlive && this._originalClock) {
            this._dialog._clock = this._originalClock;
            this._dialog._stack.add_child(this._originalClock);
        }

        if (this._messageManager) {
            this._messageManager.teardown(this._mainBox);
            this._messageManager = null;
        }

        if (dialogAlive && this._mainBox && this._origLayout) {
            const oldLayout = this._mainBox.layout_manager;
            this._mainBox.layout_manager = this._origLayout;
            if (oldLayout && oldLayout !== this._origLayout) oldLayout._extension = null;
            this._mainBox.opacity = 255;
            this._mainBox.queue_relayout();
        }

        this._dialog = null;
        this._dialogUnavailable = false;
        this._originalClock = null;
        this._mainBox = null;
        this._origLayout = null;
        this._showingInhibitHint = false;

        if (this._promptActor) {
            if (dialogAlive) {
                if (this._origPromptActorYAlign !== undefined)
                    this._promptActor.y_align = this._origPromptActorYAlign;
                this._promptActor.remove_style_class_name('wack-cupertino-prompt');
            }
            this._origPromptActorYAlign = undefined;
            this._promptActor = null;
        }
        this._animationState = null;
        this._wasPromptActive = false;
        this._lastPromptColor = null;
        _setShellMain(null);
        this._main = null;
    }
}
