import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { _log, _logError } from './mainUtils.js';
import {
    getChromeAlpha,
    getHintTextStyle,
    getPromptDimVeilAlpha,
    getAcrylicChipBackground,
} from './colorUtils.js';
import { createKawaseBlurEffect } from './kawaseBlurEffect.js';
import { PROMPT_BLUR_RADIUS } from './constants.js';

export class PromptStyling {
    constructor(extension) {
        this._extension = extension;
        this.cursorBlinkTimeoutId = null;
        this.lastWellH = undefined;
        this.lastYCenterFraction = undefined;
        this.lastPromptBounds = null;
        this._lastPromptColor = null;
        this._lastClockAlpha = null;
        this._entryFocusIdleId = null;
        this._blurLive = false;
    }

    findPromptEntry(actor) {
        if (!actor)
            return null;

        if (actor.has_style_class_name && actor.has_style_class_name('login-dialog-prompt-entry')) {
            return actor;
        }

        if (!actor.get_children)
            return null;

        for (const child of actor.get_children()) {
            const match = this.findPromptEntry(child);
            if (match)
                return match;
        }

        return null;
    }

    /**
     * GNOME 51 puts the submit button and spinner inside a new entry overlay.
     * Recreate the pre-51 row so the chip and its external spinner keep their
     * established WACK layout. Older shells do not expose these actors.
     */
    restoreLegacyPromptChip(authPrompt) {
        if (!authPrompt?._nextButton || !authPrompt?._entryArea ||
            !authPrompt?._defaultButtonWell || !authPrompt?._mainBox ||
            authPrompt._wackLegacyPromptChipRestored)
            return;

        const { _nextButton: nextButton, _entryArea: entryArea,
            _defaultButtonWell: buttonWell, _mainBox: mainBox } = authPrompt;

        // Keep Enter-to-submit intact, but remove GNOME 51's clickable arrow.
        nextButton.hide();
        nextButton.reactive = false;
        nextButton.can_focus = false;

        // GNOME 51 appends a balancing spacer after the entry area because its
        // action lives inside the chip. The old layout balanced cancel/spinner
        // wells instead, so replace that spacer with the original spinner well.
        const spacer = mainBox.get_last_child();
        if (spacer && spacer !== entryArea)
            spacer.destroy();

        const entry = authPrompt._entry;
        entryArea.remove_child(entry);
        entryArea.remove_child(buttonWell);
        mainBox.remove_child(entryArea);
        const chip = new St.Widget({
            style_class: 'wack-legacy-prompt-chip-body',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        chip.add_child(entry);
        const nativePeekVisible = authPrompt._passwordEntry.show_peek_icon;
        authPrompt._passwordEntry.show_peek_icon = false;
        const peekButton = new St.Button({
            style_class: 'wack-legacy-prompt-eye',
            accessible_name: 'Show password',
            x_expand: false,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: 'view-reveal-symbolic'}),
        });
        peekButton.connect('clicked', () => {
            authPrompt._passwordEntry.password_visible = !authPrompt._passwordEntry.password_visible;
        });
        authPrompt._passwordEntry.connectObject('notify::password-visible', () => {
            peekButton.child.icon_name = authPrompt._passwordEntry.password_visible
                ? 'view-conceal-symbolic'
                : 'view-reveal-symbolic';
        }, peekButton);
        chip.add_child(peekButton);
        mainBox.add_child(chip);
        mainBox.add_child(buttonWell);
        buttonWell.add_constraint(new Clutter.BindConstraint({
            source: authPrompt.cancelButton,
            coordinate: Clutter.BindCoordinate.WIDTH,
        }));

        // Keep GNOME 51's verifier but restore GNOME 50's actual row, rather
        // than leaving the entry inside its new button-overlay container.
        authPrompt._wackOrigUpdateEntry = authPrompt.updateEntry.bind(authPrompt);
        authPrompt.updateEntry = secret => {
            let newEntry, inactiveEntry;
            if (secret && authPrompt._entry !== authPrompt._passwordEntry) {
                newEntry = authPrompt._passwordEntry;
                inactiveEntry = authPrompt._textEntry;
            } else if (!secret && authPrompt._entry !== authPrompt._textEntry) {
                newEntry = authPrompt._textEntry;
                inactiveEntry = authPrompt._passwordEntry;
            }

            if (newEntry) {
                const wasVisible = authPrompt._entry.visible;
                chip.replace_child(authPrompt._entry, newEntry);
                authPrompt._entry = newEntry;
                authPrompt._inactiveEntry = inactiveEntry;
                const {text, cursorPosition, selectionBound} = inactiveEntry.clutterText;
                newEntry.clutterText.set({text, cursorPosition, selectionBound});
                newEntry.visible = wasVisible;
            }
            peekButton.visible = authPrompt._entry === authPrompt._passwordEntry;
            authPrompt._capsLockWarningLabel.visible = secret;
        };

        authPrompt._wackOrigClear = authPrompt.clear.bind(authPrompt);
        authPrompt.clear = params => {
            authPrompt._wackOrigClear(params);
            if (!params?.reuseEntryText)
                authPrompt._entry.hide();
        };

        authPrompt._wackOrigSetQuestion = authPrompt.setQuestion.bind(authPrompt);
        authPrompt.setQuestion = question => {
            authPrompt._entry.hint_text = question;
            authPrompt._authList.hide();
            authPrompt._authButton.hide();
            authPrompt._closeWebLoginDialog();
            authPrompt._fadeInElement(authPrompt._entry);
            authPrompt.updateSensitivity({sensitive: true});
        };

        authPrompt._wackOrigSetChoiceList = authPrompt.setChoiceList.bind(authPrompt);
        authPrompt.setChoiceList = (...args) => {
            authPrompt._wackOrigSetChoiceList(...args);
            authPrompt._entry.hide();
        };

        authPrompt.add_style_class_name('wack-legacy-prompt-chip');
        authPrompt._wackLegacyPromptChipRestored = true;
        authPrompt._wackLegacyChip = chip;
        authPrompt._wackLegacyPeekButton = peekButton;
        authPrompt._wackNativePeekVisible = nativePeekVisible;
        peekButton.visible = entry === authPrompt._passwordEntry;
    }

    restoreNativePromptChip(authPrompt) {
        if (!authPrompt?._wackLegacyPromptChipRestored)
            return;

        const { _mainBox: mainBox, _entryArea: entryArea,
            _defaultButtonWell: buttonWell, _entry: entry,
            _wackLegacyChip: chip } = authPrompt;

        if (chip?.get_parent() === mainBox)
            mainBox.remove_child(chip);
        if (entry?.get_parent() === chip)
            chip.remove_child(entry);
        if (buttonWell?.get_parent() === mainBox)
            mainBox.remove_child(buttonWell);
        if (entryArea && entry) {
            entryArea.add_child(entry);
            entryArea.add_child(buttonWell);
            mainBox.add_child(entryArea);
        }
        authPrompt._passwordEntry.show_peek_icon = authPrompt._wackNativePeekVisible;
        chip?.destroy();
        delete authPrompt._wackLegacyChip;
        delete authPrompt._wackLegacyPeekButton;
        delete authPrompt._wackNativePeekVisible;

        if (authPrompt._wackOrigUpdateEntry) {
            authPrompt.updateEntry = authPrompt._wackOrigUpdateEntry;
            delete authPrompt._wackOrigUpdateEntry;
        }
        if (authPrompt._wackOrigClear) {
            authPrompt.clear = authPrompt._wackOrigClear;
            delete authPrompt._wackOrigClear;
        }
        if (authPrompt._wackOrigSetQuestion) {
            authPrompt.setQuestion = authPrompt._wackOrigSetQuestion;
            delete authPrompt._wackOrigSetQuestion;
        }
        if (authPrompt._wackOrigSetChoiceList) {
            authPrompt.setChoiceList = authPrompt._wackOrigSetChoiceList;
            delete authPrompt._wackOrigSetChoiceList;
        }
        authPrompt.remove_style_class_name('wack-legacy-prompt-chip');
        delete authPrompt._wackLegacyPromptChipRestored;
    }

    _alignPasswordPeekIcon(authPrompt) {
        const entry = authPrompt?._passwordEntry;
        const icon = entry?.get_secondary_icon?.();
        if (!entry || !icon || icon._wackLegacyPeekAligned)
            return;

        // GNOME 51 reserves a 2.5em inset for its in-chip proceed button. The
        // password eye is allocated against that inset, so position it from the
        // actual allocation rather than depending on stylesheet precedence.
        const sync = () => {
            const box = icon.get_allocation_box();
            const width = entry.get_width();
            if (width <= 0)
                return;

            const rtl = entry.get_text_direction() === Clutter.TextDirection.RTL;
            const oldEdgeInset = authPrompt.has_style_class_name('wack-cupertino-prompt')
                ? 9 : 12;
            const target = rtl ? oldEdgeInset : width - oldEdgeInset;
            const current = rtl ? box.x1 : box.x2;
            icon.translation_x = icon._wackOriginalTranslationX + target - current;
        };

        icon._wackOriginalTranslationX = icon.translation_x;
        icon._wackLegacyPeekAligned = true;
        entry.connectObject('notify::allocation', sync, this);
        authPrompt.connectObject('style-changed', sync, this);
        sync();
    }

    _resetPasswordPeekIcon(authPrompt) {
        const icon = authPrompt?._passwordEntry?.get_secondary_icon?.();
        if (!icon || !icon._wackLegacyPeekAligned)
            return;

        icon.translation_x = icon._wackOriginalTranslationX;
        delete icon._wackOriginalTranslationX;
        delete icon._wackLegacyPeekAligned;
    }

    startCursorBlink() {
        this.stopCursorBlink();

        const dialog = this._extension._dialog;
        if (!dialog) return;

        const authPrompt = dialog._authPrompt ||
            (dialog._promptBox ? dialog._promptBox._authPrompt : null);
        const entry = this.findPromptEntry(authPrompt);
        const shouldBlink = (this._extension._cursorBlink !== false);

        if (entry && entry.clutter_text) {
            entry.clutter_text.cursor_blink = shouldBlink;
            entry.clutter_text.cursor_visible = true;
        }

        if (!shouldBlink)
            return;

        let visible = true;
        this.cursorBlinkTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            const currentDialog = this._extension._dialog;
            if (!currentDialog || !this._extension._promptActive) {
                this.cursorBlinkTimeoutId = null;
                return GLib.SOURCE_REMOVE;
            }

            const currentAuthPrompt = currentDialog._authPrompt ||
                (currentDialog._promptBox ? currentDialog._promptBox._authPrompt : null);
            if (!currentAuthPrompt) {
                return GLib.SOURCE_CONTINUE;
            }

            const currentEntry = this.findPromptEntry(currentAuthPrompt);
            if (!currentEntry || !currentEntry.clutter_text) {
                return GLib.SOURCE_CONTINUE;
            }

            const keyFocus = global.stage ? global.stage.key_focus : null;
            const hasFocus = currentEntry.has_focus ||
                keyFocus === currentEntry ||
                keyFocus === currentEntry.clutter_text ||
                (typeof currentEntry.clutter_text.has_key_focus === 'function' && currentEntry.clutter_text.has_key_focus());

            if (!hasFocus) {
                visible = false;
                currentEntry.clutter_text.cursor_visible = false;
                return GLib.SOURCE_CONTINUE;
            }

            visible = !visible;
            currentEntry.clutter_text.cursor_visible = visible;
            return GLib.SOURCE_CONTINUE;
        });
        GLib.Source.set_name_by_id(this.cursorBlinkTimeoutId, '[WACK] UserLockscreen.cursorBlink');
    }

    stopCursorBlink() {
        if (this.cursorBlinkTimeoutId) {
            GLib.source_remove(this.cursorBlinkTimeoutId);
            this.cursorBlinkTimeoutId = null;
        }
        const dialog = this._extension._dialog;
        const authPrompt = dialog
            ? (dialog._authPrompt || (dialog._promptBox ? dialog._promptBox._authPrompt : null))
            : null;
        const entry = this.findPromptEntry(authPrompt);
        if (entry && entry.clutter_text) {
            entry.clutter_text.cursor_blink = false;
            entry.clutter_text.cursor_visible = true;
        }
    }

    applyPromptEntryBackground(entry, color) {
        if (!entry)
            return;

        const isCupertino = this._extension._lockscreenMode === 'cupertino';
        if (color && !isCupertino)
            color = null;

        if (!color) {
            entry.disconnectObject(this);
            if (entry.clutter_text)
                entry.clutter_text.disconnectObject(this);
            if (global.stage)
                global.stage.disconnectObject(entry);

            const dialog = this._extension._dialog;
            const authPrompt = dialog
                ? (dialog._authPrompt || (dialog._promptBox ? dialog._promptBox._authPrompt : null))
                : null;
            if (authPrompt)
                authPrompt.disconnectObject(this);

            const blur = entry.get_effect('wack-prompt-acrylic-blur');
            if (blur)
                entry.remove_effect(blur);

            if (entry._wackOriginalStyle !== undefined) {
                entry.set_style(entry._wackOriginalStyle);
                delete entry._wackOriginalStyle;
            } else {
                entry.set_style(null);
            }
            delete entry._wackColor;
            delete entry._wackPreserveFocus;
            return;
        }

        entry._wackColor = color;
        if (entry._wackOriginalStyle === undefined) {
            entry._wackOriginalStyle = entry.get_style() ?? '';

            entry.connectObject(
                'notify::has-focus', () => this._updatePromptEntryStyle(entry),
                'key-focus-in', () => {
                    entry._wackPreserveFocus = false;
                    this._updatePromptEntryStyle(entry);
                    return Clutter.EVENT_PROPAGATE;
                },
                'key-focus-out', () => {
                    if (this._entryFocusIdleId) {
                        GLib.source_remove(this._entryFocusIdleId);
                        this._entryFocusIdleId = null;
                    }
                    this._entryFocusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        this._entryFocusIdleId = null;
                        if (entry && entry.get_stage && entry.get_stage())
                            this._updatePromptEntryStyle(entry);
                        return GLib.SOURCE_REMOVE;
                    });
                    return Clutter.EVENT_PROPAGATE;
                },
                'destroy', () => {
                    if (this._entryFocusIdleId) {
                        GLib.source_remove(this._entryFocusIdleId);
                        this._entryFocusIdleId = null;
                    }
                    if (global.stage)
                        global.stage.disconnectObject(entry);
                },
                this
            );
            if (entry.clutter_text) {
                entry.clutter_text.connectObject(
                    'notify::has-key-focus', () => this._updatePromptEntryStyle(entry),
                    'key-focus-in', () => {
                        entry._wackPreserveFocus = false;
                        this._updatePromptEntryStyle(entry);
                        return Clutter.EVENT_PROPAGATE;
                    },
                    'key-focus-out', () => {
                        if (this._entryFocusIdleId) {
                            GLib.source_remove(this._entryFocusIdleId);
                            this._entryFocusIdleId = null;
                        }
                        this._entryFocusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                            this._entryFocusIdleId = null;
                            if (entry && entry.get_stage && entry.get_stage())
                                this._updatePromptEntryStyle(entry);
                            return GLib.SOURCE_REMOVE;
                        });
                        return Clutter.EVENT_PROPAGATE;
                    },
                    'activate', () => {
                        entry._wackPreserveFocus = true;
                        this._updatePromptEntryStyle(entry);
                    },
                    this
                );
            }

            if (global.stage) {
                global.stage.connectObject(
                    'notify::key-focus', () => {
                        if (!entry || !entry.get_stage || !entry.get_stage())
                            return;
                        this._updatePromptEntryStyle(entry);
                    },
                    entry
                );
            }

            const dialog = this._extension._dialog;
            const authPrompt = dialog
                ? (dialog._authPrompt || (dialog._promptBox ? dialog._promptBox._authPrompt : null))
                : null;
            if (authPrompt) {
                authPrompt.connectObject(
                    'reset', () => {
                        entry._wackPreserveFocus = false;
                        this._updatePromptEntryStyle(entry);
                    },
                    'failed', () => {
                        entry._wackPreserveFocus = false;
                        this._updatePromptEntryStyle(entry);
                    },
                    'cancelled', () => {
                        entry._wackPreserveFocus = false;
                        this._updatePromptEntryStyle(entry);
                    },
                    this
                );
            }
        }

        this._updatePromptEntryStyle(entry);
    }

    _updatePromptEntryStyle(entry) {
        if (!entry || !entry.get_stage || !entry.get_stage())
            return;

        const color = entry._wackColor;
        if (!color)
            return;

        const keyFocus = global.stage ? global.stage.key_focus : null;
        const textActor = entry.clutter_text ?? null;
        const hasDirectFocus = entry.has_focus ||
            keyFocus === entry ||
            (textActor ? (keyFocus === textActor || textActor.has_key_focus()) : false);

        const isFocused = hasDirectFocus || (entry._wackPreserveFocus === true);

        const visualState = color.visualState ?? color;
        const veilAlpha = getPromptDimVeilAlpha(visualState);

        const vibrancyMode = color.vibrancyMode !== undefined
            ? color.vibrancyMode
            : (this._extension._settings
                ? this._extension._settings.get_string('prompt-vibrancy')
                : 'tonal');
        // When LiveLockScreen video is active, the static wallpaper colour is hidden — force live
        // acrylic blur regardless of the user's vibrancy setting so the prompt blurs the video.
        const isSolid = !this._blurLive && (vibrancyMode === 'tonal' || vibrancyMode === 'less');

        let shadowStyle = '';
        let bgStyle;

        if (!isSolid) {
            let blur = entry.get_effect('wack-prompt-acrylic-blur');
            if (!blur) {
                blur = createKawaseBlurEffect({
                    name: 'wack-prompt-acrylic-blur',
                    mode: 1,
                    live: false,
                    radius: PROMPT_BLUR_RADIUS,
                    brightness: 1.0,
                    corner_radius: 999,
                });
                if (this._blurLive)
                    blur.live = true;
                entry.add_effect(blur);
            } else {
                blur.set_enabled(true);
                blur.live = this._blurLive;
            }

            const tintColor = getAcrylicChipBackground(color, isFocused);

            if (isFocused) {
                if (color.shadowAlpha !== undefined)
                    shadowStyle = ` box-shadow: 0 2px 24px rgba(0, 0, 0, ${color.shadowAlpha.toFixed(3)}) !important;`;
            } else {
                const sAlpha = color.shadowAlpha !== undefined ? (color.shadowAlpha * (1.0 - veilAlpha)).toFixed(3) : '0';
                shadowStyle = ` box-shadow: 0 2px 24px rgba(0, 0, 0, ${sAlpha}), inset 0 0 200px rgba(0, 0, 0, ${veilAlpha.toFixed(3)}) !important;`;
            }
            bgStyle = ` background-color: ${tintColor} !important; background-gradient-direction: none !important; background-image: none !important; border: none !important;`;
        } else {
            const blur = entry.get_effect('wack-prompt-acrylic-blur');
            if (blur)
                blur.set_enabled(false);

            const dimFactor = isFocused ? 1.0 : (1.0 - veilAlpha);

            if (color.shadowAlpha !== undefined) {
                const sAlpha = isFocused ? color.shadowAlpha : color.shadowAlpha * dimFactor;
                shadowStyle = ` box-shadow: 0 2px 24px rgba(0, 0, 0, ${sAlpha.toFixed(3)}) !important;`;
            }

            if (color.start && color.end && color.direction && color.direction !== 'none') {
                const sR = Math.round(color.start.r * dimFactor);
                const sG = Math.round(color.start.g * dimFactor);
                const sB = Math.round(color.start.b * dimFactor);
                const eR = Math.round(color.end.r * dimFactor);
                const eG = Math.round(color.end.g * dimFactor);
                const eB = Math.round(color.end.b * dimFactor);
                bgStyle = ` background-color: transparent !important; background-gradient-direction: ${color.direction} !important; background-gradient-start: rgb(${sR}, ${sG}, ${sB}) !important; background-gradient-end: rgb(${eR}, ${eG}, ${eB}) !important; background-image: none !important; border: none !important;`;
            } else {
                const curR = Math.round(color.r * dimFactor);
                const curG = Math.round(color.g * dimFactor);
                const curB = Math.round(color.b * dimFactor);
                bgStyle = ` background-image: none !important; background-gradient-direction: none !important; background-color: rgb(${curR}, ${curG}, ${curB}) !important; border: none !important;`;
            }
        }

        entry.set_style(`${entry._wackOriginalStyle}${bgStyle}${shadowStyle}`);

        this._lastPromptColor = color;
        this.updatePromptMessageStyle(color);
    }

    updatePromptMessageStyle(color = null, alpha = null) {
        const dialog = this._extension._dialog;
        const authPrompt = dialog
            ? (dialog._authPrompt || (dialog._promptBox ? dialog._promptBox._authPrompt : null))
            : null;
        if (!authPrompt)
            return;

        const promptActor = this._extension ? this._extension._promptActor : null;
        const isCupertino = this._extension._lockscreenMode === 'cupertino' ||
            this._extension._selectedPromptMode === 'cupertino' ||
            authPrompt.has_style_class_name('wack-cupertino-prompt') ||
            (promptActor ? promptActor.has_style_class_name('wack-cupertino-prompt') : false);

        if (!isCupertino)
            return;

        if (color)
            this._lastPromptColor = color;
        if (alpha != null)
            this._lastClockAlpha = alpha;

        const effectiveColor = color
            ?? this._lastPromptColor
            ?? this._extension._lastPromptColor
            ?? (this._extension._avatarManager ? this._extension._avatarManager._lastAvatarColor : null)
            ?? null;

        const effectiveAlpha = alpha
            ?? this._lastClockAlpha
            ?? this._extension._lastClockAlpha
            ?? null;

        if (effectiveColor || effectiveAlpha != null) {
            const msgStyle = getHintTextStyle(effectiveColor, effectiveAlpha);
            if (authPrompt._message) {
                authPrompt._message.set_style(msgStyle);
                authPrompt._message.add_style_class_name('wack-cupertino-message');
            }
            if (authPrompt._capsLockWarningLabel)
                authPrompt._capsLockWarningLabel.set_style(msgStyle);
        }
    }

    _findMenuForButton(button) {
        if (!button)
            return null;
        if (button._menu)
            return button._menu;
        if (button.menu)
            return button.menu;
        if (button._authMenuButton && button._authMenuButton._menu)
            return button._authMenuButton._menu;
        if (button._authMenuButton && button._authMenuButton.menu)
            return button._authMenuButton.menu;
        if (button._sessionMenuButton && button._sessionMenuButton._menu)
            return button._sessionMenuButton._menu;
        if (button._sessionMenuButton && button._sessionMenuButton.menu)
            return button._sessionMenuButton.menu;
        const parent = button.get_parent ? button.get_parent() : null;
        if (parent) {
            if (parent._menu)
                return parent._menu;
            if (parent.menu)
                return parent.menu;
            if (parent._authMenuButton && parent._authMenuButton._menu)
                return parent._authMenuButton._menu;
            if (parent._sessionMenuButton && parent._sessionMenuButton._menu)
                return parent._sessionMenuButton._menu;
        }
        const dialog = this._extension._dialog;
        if (dialog) {
            if (dialog._authMenuButton && dialog._authMenuButton._menu)
                return dialog._authMenuButton._menu;
            if (dialog._sessionMenuButton && dialog._sessionMenuButton._menu)
                return dialog._sessionMenuButton._menu;
            if (dialog._sessionMenuButton && dialog._sessionMenuButton.menu)
                return dialog._sessionMenuButton.menu;
        }
        return null;
    }

    _setupChromeButton(button, color, buttonType = 'generic') {
        if (!button)
            return;

        if (buttonType === 'cancel' && color) {
            const isCupertino = this._extension._lockscreenMode === 'cupertino';
            if (!isCupertino)
                color = null;
        }

        if (!color) {
            button.disconnectObject(this);
            const menu = this._findMenuForButton(button);
            if (menu)
                menu.disconnectObject(button);

            const blur = button.get_effect('wack-cancel-acrylic-blur');
            if (blur)
                button.remove_effect(blur);

            if (button._wackOriginalStyle !== undefined) {
                button.set_style(button._wackOriginalStyle);
                delete button._wackOriginalStyle;
            } else {
                button.set_style(null);
            }
            delete button._wackColor;
            delete button._wackMousePressed;
            delete button._wackKeyPressed;
            delete button._wackButtonType;
            delete button._wackMenuConnected;
            delete button._wackOpenedViaKey;
            return;
        }

        button._wackColor = color;
        button._wackButtonType = buttonType;

        if (button._wackOriginalStyle === undefined) {
            button._wackOriginalStyle = button.get_style() ?? '';

            button.connectObject(
                'notify::hover', () => {
                    if (!button.hover)
                        button._wackMousePressed = false;
                    this._updateChromeButtonStyle(button, button._wackButtonType);
                },
                'notify::has-focus', () => this._updateChromeButtonStyle(button, button._wackButtonType),
                'notify::pseudo-class', () => this._updateChromeButtonStyle(button, button._wackButtonType),
                'notify::checked', () => this._updateChromeButtonStyle(button, button._wackButtonType),
                'clicked', () => {
                    button._wackMousePressed = false;
                    button._wackKeyPressed = false;
                    this._updateChromeButtonStyle(button, button._wackButtonType);
                },
                'button-press-event', () => {
                    button._wackMousePressed = true;
                    button._wackOpenedViaKey = false;
                    this._updateChromeButtonStyle(button, button._wackButtonType);
                    return Clutter.EVENT_PROPAGATE;
                },
                'button-release-event', () => {
                    button._wackMousePressed = false;
                    this._updateChromeButtonStyle(button, button._wackButtonType);
                    return Clutter.EVENT_PROPAGATE;
                },
                'leave-event', () => {
                    button._wackMousePressed = false;
                    this._updateChromeButtonStyle(button, button._wackButtonType);
                    return Clutter.EVENT_PROPAGATE;
                },
                'key-press-event', (actor, event) => {
                    const keyval = event.get_key_symbol();
                    if (keyval === Clutter.KEY_space || keyval === Clutter.KEY_Return || keyval === Clutter.KEY_KP_Enter || keyval === Clutter.KEY_ISO_Enter) {
                        button._wackKeyPressed = true;
                        button._wackOpenedViaKey = true;
                        this._updateChromeButtonStyle(button, button._wackButtonType);
                    }
                    return Clutter.EVENT_PROPAGATE;
                },
                'key-release-event', (actor, event) => {
                    button._wackKeyPressed = false;
                    this._updateChromeButtonStyle(button, button._wackButtonType);
                    return Clutter.EVENT_PROPAGATE;
                },
                'key-focus-out', () => {
                    button._wackKeyPressed = false;
                    button._wackMousePressed = false;
                    this._updateChromeButtonStyle(button, button._wackButtonType);
                },
                this
            );
        }

        const menu = this._findMenuForButton(button);
        if (menu && !button._wackMenuConnected) {
            button._wackMenuConnected = true;
            menu.connectObject(
                'open-state-changed', (m, isOpen) => {
                    button._wackMousePressed = false;
                    button._wackKeyPressed = false;
                    if (!isOpen) {
                        button._wackOpenedViaKey = false;
                    }
                    this._updateChromeButtonStyle(button, button._wackButtonType);
                },
                button
            );
        }

        this._updateChromeButtonStyle(button, buttonType);
    }

    _updateChromeButtonStyle(button, buttonType = 'generic') {
        const color = button._wackColor;
        if (!color)
            return;

        const menu = this._findMenuForButton(button);
        if (menu && !button._wackMenuConnected) {
            button._wackMenuConnected = true;
            menu.connectObject(
                'open-state-changed', (m, isOpen) => {
                    button._wackMousePressed = false;
                    button._wackKeyPressed = false;
                    if (!isOpen) {
                        button._wackOpenedViaKey = false;
                    }
                    this._updateChromeButtonStyle(button, button._wackButtonType);
                },
                button
            );
        }

        const isMenuOpen = menu ? menu.isOpen : false;

        const isPressed = button._wackMousePressed ||
            button._wackKeyPressed ||
            isMenuOpen ||
            button.has_style_pseudo_class('active') ||
            button.has_style_pseudo_class('checked') ||
            button.checked;
        const isHovered = button.hover && !isPressed;
        const isFocused = button.has_focus || (isMenuOpen && button._wackOpenedViaKey);

        const colorObj = buttonType === 'cancel'
            ? (color.cancelColor ?? (color.r !== undefined ? color : null))
            : buttonType === 'a11y'
                ? (color.a11yColor ?? (color.r !== undefined ? color : null))
                : buttonType === 'session'
                    ? (color.sessionColor ?? (color.r !== undefined ? color : null))
                    : color;

        if (!colorObj || colorObj.r == null || colorObj.g == null || colorObj.b == null)
            return;

        const visualState = colorObj.visualState ?? color.visualState ?? colorObj;
        const hoverAlpha = getChromeAlpha(visualState, 'hover');
        const activeAlpha = getChromeAlpha(visualState, 'active');
        const focusAlpha = getChromeAlpha(visualState, 'focus');

        let curR = colorObj.r;
        let curG = colorObj.g;
        let curB = colorObj.b;

        if (isPressed) {
            const invA = 1 - activeAlpha;
            curR = Math.min(255, Math.max(0, Math.round(curR * invA + 255 * activeAlpha)));
            curG = Math.min(255, Math.max(0, Math.round(curG * invA + 255 * activeAlpha)));
            curB = Math.min(255, Math.max(0, Math.round(curB * invA + 255 * activeAlpha)));
        } else if (isHovered) {
            const invA = 1 - hoverAlpha;
            curR = Math.min(255, Math.max(0, Math.round(curR * invA + 255 * hoverAlpha)));
            curG = Math.min(255, Math.max(0, Math.round(curG * invA + 255 * hoverAlpha)));
            curB = Math.min(255, Math.max(0, Math.round(curB * invA + 255 * hoverAlpha)));
        }

        let overlayStyle = '';
        if (isHovered) {
            overlayStyle += ` color: #ffffff !important;`;
        }
        if (isFocused) {
            overlayStyle += ` border: 1px solid rgba(255, 255, 255, 0.8) !important;`;
        }

        let shadowStyle = '';
        if (buttonType === 'cancel') {
            const rawShadow = colorObj.shadowAlpha ?? color.shadowAlpha ?? visualState.shadowAlpha;
            if (rawShadow !== undefined && rawShadow !== null && rawShadow > 0) {
                const cancelShadowAlpha = rawShadow * 0.75;
                shadowStyle = ` box-shadow: 0 2px 24px rgba(0, 0, 0, ${cancelShadowAlpha.toFixed(3)}) !important;`;
            }

            const blur = button.get_effect('wack-cancel-acrylic-blur');
            if (blur)
                button.remove_effect(blur);
        }

        const bgStyle = ` background-image: none !important; background-gradient-direction: none !important; background-color: rgb(${curR}, ${curG}, ${curB}) !important;${overlayStyle}${shadowStyle}`;

        button.set_style(`${button._wackOriginalStyle}${bgStyle}`);
    }

    applyCancelButtonBackground(button, color) {
        const isCupertino = this._extension._lockscreenMode === 'cupertino';
        this._setupChromeButton(button, isCupertino ? color : null, 'cancel');
    }

    applyA11yButtonBackground(button, color) {
        this._setupChromeButton(button, color, 'a11y');
    }

    applySessionButtonBackground(button, color) {
        this._setupChromeButton(button, color, 'session');
    }

    clearCupertinoPromptBackground() {
        const dialog = this._extension._dialog;
        const authPrompt = dialog
            ? (dialog._authPrompt || (dialog._promptBox ? dialog._promptBox._authPrompt : null))
            : null;
        const entry = this.findPromptEntry(authPrompt);
        if (entry)
            this.applyPromptEntryBackground(entry, null);

        const cancelButton = authPrompt ? authPrompt.cancelButton : null;
        if (cancelButton)
            this.applyCancelButtonBackground(cancelButton, null);

        if (authPrompt && authPrompt._message) {
            authPrompt._message.set_style(null);
            authPrompt._message.remove_style_class_name('wack-cupertino-message');
        }
        if (authPrompt && authPrompt._capsLockWarningLabel)
            authPrompt._capsLockWarningLabel.set_style(null);
    }

    clearBottomButtonsBackground() {
        const dialog = this._extension._dialog;
        if (!dialog) return;

        let a11yButton = dialog._a11yMenuButton;
        if (!a11yButton && dialog._bottomButtonGroup) {
            a11yButton = dialog._bottomButtonGroup._a11yMenuButton ||
                dialog._bottomButtonGroup.get_children().find(c => c.has_style_class_name('a11y-button'));
        }
        if (a11yButton)
            this.applyA11yButtonBackground(a11yButton, null);

        let sessionButton = dialog._authMenuButton;
        if (!sessionButton && dialog._sessionMenuButton) {
            sessionButton = dialog._sessionMenuButton._button ||
                dialog._sessionMenuButton.get_child() ||
                dialog._sessionMenuButton;
        }
        if (!sessionButton && dialog._bottomButtonGroup) {
            const bg = dialog._bottomButtonGroup;
            sessionButton = bg._authMenuButton;
            if (!sessionButton && bg._sessionMenuButton) {
                sessionButton = bg._sessionMenuButton._button || bg._sessionMenuButton;
            }
            if (!sessionButton) {
                sessionButton = bg.get_children().find(c =>
                    c.has_style_class_name('login-dialog-auth-menu-button') ||
                    c.has_style_class_name('login-dialog-session-list-button'));
            }
        }
        if (sessionButton)
            this.applySessionButtonBackground(sessionButton, null);
    }

    onAuthPromptAllocation() {
        if (!this._extension._promptActor || !this._extension._promptActor.has_style_class_name('wack-cupertino-prompt'))
            return;

        let wellH = 0;
        const restPrompt = (this._extension._cupertinoPromptManager
            ? this._extension._cupertinoPromptManager.restPrompt
            : null) || this._extension._cupertinoRestPrompt;
        if (restPrompt && restPrompt._userWell) {
            const [, , , hSize] = restPrompt._userWell.get_preferred_size();
            wellH = hSize > 0 ? hSize : 0;
        }

        let yCenterFraction = null;
        let promptBounds = null;
        const dialog = this._extension._dialog;
        const authPrompt = dialog
            ? (dialog._authPrompt || (dialog._promptBox ? dialog._promptBox._authPrompt : null))
            : null;
        const entry = this.findPromptEntry(authPrompt) ||
            (restPrompt ? restPrompt._hintBox : null);
        if (entry) {
            const [xTrans, yTrans] = entry.get_transformed_position();
            const wTrans = entry.get_width() || 0;
            const hTrans = entry.get_height() || 0;
            const monitor = Main.layoutManager.primaryMonitor;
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

        const wellChanged = wellH !== this.lastWellH;
        const yCenterChanged = yCenterFraction !== null &&
            (this.lastYCenterFraction === undefined || Math.abs(yCenterFraction - this.lastYCenterFraction) > 0.001);
        const boundsChanged = promptBounds && (!this.lastPromptBounds ||
            Math.abs(promptBounds.x1 - this.lastPromptBounds.x1) > 0.002 ||
            Math.abs(promptBounds.x2 - this.lastPromptBounds.x2) > 0.002 ||
            Math.abs(promptBounds.y1 - this.lastPromptBounds.y1) > 0.002);

        if (wellChanged || yCenterChanged || boundsChanged) {
            if (wellChanged) this.lastWellH = wellH;
            if (yCenterChanged) this.lastYCenterFraction = yCenterFraction;
            if (boundsChanged) this.lastPromptBounds = promptBounds;
            this._extension._updateClockAlphaAndPromptColor().catch(e => {
                _logError('[WACK/Extension] Failed to update prompt background in allocation: ' + e);
            });
        }
    }

    setBlurLive(live) {
        const boolVal = Boolean(live);
        this._blurLive = boolVal;
        const dialog = this._extension ? this._extension._dialog : null;
        if (!dialog) return;
        const authPrompt = dialog._authPrompt ||
            (dialog._promptBox ? dialog._promptBox._authPrompt : null);
        const entry = this.findPromptEntry(authPrompt);
        if (!entry) return;
        const blur = entry.get_effect('wack-prompt-acrylic-blur');
        if (blur)
            blur.live = boolVal;
    }

    teardown() {
        if (this._entryFocusIdleId) {
            GLib.source_remove(this._entryFocusIdleId);
            this._entryFocusIdleId = null;
        }
        this.stopCursorBlink();
        if (this._extension._dialogDestroyed)
            return;
        const dialog = this._extension._dialog;
        this._resetPasswordPeekIcon(dialog?._authPrompt ?? dialog?._promptBox?._authPrompt);
        this.clearCupertinoPromptBackground();
        this.clearBottomButtonsBackground();
    }
}
