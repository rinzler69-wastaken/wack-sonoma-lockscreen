import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Gettext from 'gettext';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { createKawaseBlurEffect } from './kawaseBlurEffect.js';
import {
    NOTIF_BLUR_NAME,
    NOTIF_BLUR_RADIUS,
    NOTIF_BLUR_BRIGHTNESS,
    NOTIF_CARD_RADIUS,
    MAX_VISIBLE_CARDS,
    HINT_VERTICAL_FRACTION,
    HINT_NOTIF_MARGIN
} from './constants.js';
import { getNotifCardBackground } from './colorUtils.js';

const shellGettext = Gettext.domain('gnome-shell').gettext.bind(Gettext.domain('gnome-shell'));

export class NotificationManager {
    constructor(extension) {
        this._extension = extension;
        this._lastPlayingPlayer = null;
        this._playerSignals = new Set();
        this._playerActorIds = new Map();
        this._cardVisActors = new Set();
        this._notifBox = null;
        this._origUpdateVisibility = null;
        this._useInverse = false;
        this._promptColor = null;
        this._blurLive = false;
    }

    _makeCardBlur() {
        return createKawaseBlurEffect({
            name: NOTIF_BLUR_NAME,
            mode: 1,
            live: this._blurLive,
            radius: NOTIF_BLUR_RADIUS,
            brightness: NOTIF_BLUR_BRIGHTNESS,
            corner_radius: NOTIF_CARD_RADIUS,
        });
    }

    setBlurLive(live) {
        const boolVal = Boolean(live);
        this._blurLive = boolVal;
        const dialog = this._extension ? this._extension._dialog : null;
        const nb = this._notifBox || (dialog ? dialog._notificationsBox : null);
        if (!nb) return;
        if (nb._notificationBox) {
            if (typeof nb._notificationBox.get_children === 'function') {
                for (const child of nb._notificationBox.get_children()) {
                    const effect = child.get_effect(NOTIF_BLUR_NAME);
                    if (effect)
                        effect.live = boolVal;
                }
            } else {
                for (let child = nb._notificationBox.get_first_child(); child !== null; child = child.get_next_sibling()) {
                    const effect = child.get_effect(NOTIF_BLUR_NAME);
                    if (effect)
                        effect.live = boolVal;
                }
            }
        }
        if (nb._players) {
            for (const msg of nb._players.values()) {
                if (msg) {
                    const effect = msg.get_effect(NOTIF_BLUR_NAME);
                    if (effect)
                        effect.live = boolVal;
                }
            }
        }
    }

    _applyCardStyle(actor) {
        if (!actor) return;
        const { style, isInverseClass } = getNotifCardBackground(this._promptColor, this._useInverse);

        if (isInverseClass) {
            actor.add_style_class_name('wack-vibrancy-inverted');
        } else {
            actor.remove_style_class_name('wack-vibrancy-inverted');
        }

        const baseStyle = `border-radius: ${NOTIF_CARD_RADIUS}px;`;
        actor.set_style(style ? `${baseStyle} ${style}` : baseStyle);
    }

    updateCardTransition(progress) {
        const nb = this._notifBox;
        if (!nb) return;

        const vs = (this._promptColor && this._promptColor.visualState !== undefined) ? this._promptColor.visualState : this._promptColor;
        const isInv = this._useInverse || (vs ? (vs.useInverse !== undefined ? vs.useInverse : (vs.isBrightSample || false)) : false);
        if (!isInv) return;

        const { style } = getNotifCardBackground(this._promptColor, this._useInverse, progress);
        const baseStyle = `border-radius: ${NOTIF_CARD_RADIUS}px;`;
        const finalStyle = style ? `${baseStyle} ${style}` : baseStyle;

        if (nb._notificationBox) {
            for (let child = nb._notificationBox.get_first_child(); child !== null; child = child.get_next_sibling()) {
                if (child.set_style)
                    child.set_style(finalStyle);
            }
        }

        if (nb._players) {
            for (const msg of nb._players.values()) {
                if (msg && msg.set_style)
                    msg.set_style(finalStyle);
            }
        }
    }

    _addCardBlur(actor) {
        if (!actor.get_effect(NOTIF_BLUR_NAME)) {
            actor.add_effect(this._makeCardBlur());
        }
        this._applyCardStyle(actor);
    }

    _removeCardBlur(actor) {
        const effect = actor.get_effect(NOTIF_BLUR_NAME);
        if (effect) actor.remove_effect(effect);
        actor.remove_style_class_name('wack-vibrancy-inverted');
        actor.set_style(null);
    }

    setNotifBlursEnabled(enabled) {
        const dialog = this._extension._dialog;
        const nb = dialog ? dialog._notificationsBox : null;
        if (!nb) return;
        for (const child of nb._notificationBox.get_children()) {
            const effect = child.get_effect(NOTIF_BLUR_NAME);
            if (effect) effect.set_enabled(enabled);
        }
        for (const msg of nb._players.values()) {
            const effect = msg.get_effect(NOTIF_BLUR_NAME);
            if (effect) effect.set_enabled(enabled);
        }
    }

    setVibrancyInverse(useInverse, promptColor = null) {
        if (useInverse && (useInverse.visualState !== undefined || useInverse.useInverse !== undefined || useInverse.r !== undefined)) {
            this._promptColor = useInverse;
            this._useInverse = useInverse.useInverse !== undefined ? useInverse.useInverse : (useInverse.visualState ? (useInverse.visualState.useInverse || false) : false);
        } else {
            this._useInverse = Boolean(useInverse);
            if (promptColor)
                this._promptColor = promptColor;
        }

        const nb = this._notifBox;
        if (!nb) return;

        for (const child of nb._notificationBox.get_children()) {
            this._applyCardStyle(child);
        }

        for (const msg of nb._players.values()) {
            this._applyCardStyle(msg);
        }
    }

    _isMediaCard(nb, actor) {
        for (const msg of nb._players.values()) {
            if (msg === actor) return true;
        }
        return false;
    }

    _getMediaPlayer(nb, actor) {
        for (const [player, msg] of nb._players.entries()) {
            if (msg === actor) return player;
        }
        return null;
    }

    _trackMediaPlayer(nb, player, actor) {
        if (!player || !actor) return;

        this._applyCardStyle(actor);

        this._playerActorIds.set(actor, player);

        if (this._playerSignals.has(player)) {
            if (player.status === 'Playing')
                this._lastPlayingPlayer = player;
            return;
        }

        let prevStatus = player.status;
        player.connectObject('changed', () => {
            const newStatus = player.status;
            if (newStatus === 'Playing' && prevStatus !== 'Playing')
                this._lastPlayingPlayer = player;
            prevStatus = newStatus;
            if (this._notifBox === nb)
                this.enforceCardLimit(nb);
        }, this);

        this._playerSignals.add(player);
        if (player.status === 'Playing')
            this._lastPlayingPlayer = player;
    }

    hasVisibleNotifs() {
        const nb = this._notifBox;
        if (!nb) return false;

        if (!this._extension._notifShowInLockScreen) {
            return false;
        }

        let hasVisibleCard = false;
        const notifContainer = nb._notificationBox;
        if (notifContainer) {
            for (let child = notifContainer.get_first_child(); child !== null; child = child.get_next_sibling()) {
                if (child.visible) {
                    hasVisibleCard = true;
                    break;
                }
            }
        }

        let hasVisiblePlayer = false;
        if (nb._players) {
            for (const m of nb._players.values()) {
                if (m.visible) {
                    hasVisiblePlayer = true;
                    break;
                }
            }
        }

        const nativelyHasNotifs = hasVisibleCard || hasVisiblePlayer;

        if (this._extension._lockscreenMode === 'cupertino' && this._extension._cupertinoAlwaysShowUser) {
            if (!this._extension._cupertinoShowNotifsOverride) {
                return false;
            }
        }

        return nativelyHasNotifs;
    }

    getNativeNotifCount() {
        const nb = this._notifBox;
        if (!nb) return 0;

        if (!this._extension || !this._extension._notifShowInLockScreen) {
            return 0;
        }

        let count = 0;

        if (nb._players) {
            for (const m of nb._players.values()) {
                if (m.visible) count++;
            }
        }

        const shellVisible = new Set();
        if (nb._sources) {
            for (const [source, obj] of nb._sources.entries()) {
                if (obj.sourceBox && source.unseenCount > 0 && obj.visible) {
                    shellVisible.add(obj.sourceBox);
                }
            }
        }

        const children = nb._notificationBox ? nb._notificationBox.get_children() : [];
        children.forEach(child => {
            if (child && !this._isMediaCard(nb, child) && shellVisible.has(child)) {
                count++;
            }
        });

        return count;
    }

    _enforceMediaLimit(nb) {
        const players = [...nb._players.entries()];

        for (const [, msg] of players) msg.visible = false;

        if (this._lastPlayingPlayer) {
            const msg = nb._players.get(this._lastPlayingPlayer);
            if (msg && this._lastPlayingPlayer.status === 'Playing') {
                msg.visible = true;
                return;
            }
        }

        for (const [player, msg] of players) {
            if (player.status === 'Playing') {
                msg.visible = true;
                return;
            }
        }

        if (this._lastPlayingPlayer) {
            const msg = nb._players.get(this._lastPlayingPlayer);
            if (msg) { msg.visible = true; return; }
        }

        const firstMsg = nb._players.values().next().value;
        if (firstMsg) firstMsg.visible = true;
    }

    setupNotifBlur(nb) {
        nb._players ??= new Map();

        for (const [player, actor] of nb._players.entries())
            this._trackMediaPlayer(nb, player, actor);

        for (const child of nb._notificationBox.get_children())
            this._addCardBlur(child);

        // Hook _updateVisibility to capture all notification changes (adds, removes, count updates)
        this._origUpdateVisibility = nb._updateVisibility.bind(nb);
        nb._updateVisibility = () => {
            this._origUpdateVisibility();
            this.enforceCardLimit(nb);
            if (this._extension) {
                this._extension._updateCupertinoRestState();
            }
        };

        this.enforceCardLimit(nb);

        nb._notificationBox.connectObject(
            'child-added', (container, actor) => {
                if (!this._extension) return;
                this._extension._idleAdd(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (!this._extension) return GLib.SOURCE_REMOVE;
                    if (!actor.get_parent()) return GLib.SOURCE_REMOVE;

                    this._addCardBlur(actor);

                    const player = this._getMediaPlayer(nb, actor);
                    if (player) {
                        this._trackMediaPlayer(nb, player, actor);
                    } else {
                        actor.connectObject('notify::visible', () => {
                            if (!this._extension) return;
                            this._extension._idleAdd(GLib.PRIORITY_DEFAULT_IDLE, () => {
                                if (!this._extension) return GLib.SOURCE_REMOVE;
                                this.enforceCardLimit(nb);
                                return GLib.SOURCE_REMOVE;
                            });
                        }, this);
                        this._cardVisActors.add(actor);
                    }
                    this.enforceCardLimit(nb);
                    this._extension._updateCupertinoRestState();
                    return GLib.SOURCE_REMOVE;
                });
            },
            'child-removed', (container, actor) => {
                if (this._cardVisActors.has(actor)) {
                    actor.disconnectObject(this);
                    this._cardVisActors.delete(actor);
                }
                const player = this._playerActorIds.get(actor) ?? this._getMediaPlayer(nb, actor);
                if (player && this._playerSignals.has(player)) {
                    player.disconnectObject(this);
                    this._playerSignals.delete(player);
                }
                this._playerActorIds.delete(actor);

                if (this._extension) {
                    this._extension._idleAdd(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        if (!this._extension) return GLib.SOURCE_REMOVE;
                        this.enforceCardLimit(nb);
                        this._extension._updateCupertinoRestState();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            }, this._extension);

        this._notifBox = nb;
    }

    enforceCardLimit(nb) {
        if (nb._players.size > 0)
            this._enforceMediaLimit(nb);

        const children = nb._notificationBox.get_children();
        const mediaCards = [];
        const notificationCards = [];
        children.forEach(child => {
            if (child) {
                if (this._isMediaCard(nb, child))
                    mediaCards.push(child);
                else
                    notificationCards.push(child);
            }
        });

        const boxToSource = new Map();
        for (const [source, obj] of nb._sources.entries()) {
            if (obj.sourceBox)
                boxToSource.set(obj.sourceBox, source);
        }

        const getNewestTimestamp = (source) => {
            if (!source || !source.notifications || source.notifications.length === 0)
                return 0;
            const activeNotifs = source.notifications.filter(n => !n.acknowledged);
            if (activeNotifs.length === 0)
                return 0;
            let maxTime = 0;
            for (const n of activeNotifs) {
                if (n.datetime) {
                    const time = n.datetime.to_unix();
                    if (time > maxTime)
                        maxTime = time;
                }
            }
            return maxTime;
        };

        const cardTimestamps = new Map();
        notificationCards.forEach(child => {
            const source = boxToSource.get(child);
            cardTimestamps.set(child, getNewestTimestamp(source));
        });

        notificationCards.sort((a, b) => {
            const timeA = cardTimestamps.get(a) || 0;
            const timeB = cardTimestamps.get(b) || 0;
            return timeB - timeA;
        });

        const targetChildren = [...mediaCards, ...notificationCards];
        targetChildren.forEach((child, targetIndex) => {
            const currentIndex = children.indexOf(child);
            if (currentIndex !== targetIndex) {
                nb._notificationBox.set_child_at_index(child, targetIndex);
                const oldIndex = children.indexOf(child);
                if (oldIndex !== -1) {
                    children.splice(oldIndex, 1);
                    children.splice(targetIndex, 0, child);
                }
            }
        });

        let notifCount = 0;
        let hiddenCount = 0;

        const shellVisible = new Set();
        for (const [source, obj] of nb._sources.entries()) {
            if (obj.sourceBox && source.unseenCount > 0 && obj.visible) {
                shellVisible.add(obj.sourceBox);
            }
        }

        notificationCards.forEach(child => {
            if (!shellVisible.has(child)) {
                child.visible = false;
                return;
            }

            if (notifCount < MAX_VISIBLE_CARDS) {
                child.visible = true;
            } else {
                child.visible = false;
                hiddenCount++;
            }
            notifCount++;
        });

        this.updateOverflow(hiddenCount);
    }

    updateOverflow(hiddenCount) {
        if (!this._extension._overflowLabel) return;

        if (hiddenCount <= 0) {
            this._extension._overflowActive = false;
            this._extension._overflowLabel.visible = false;
            if (this._extension._hint) this._extension._hint.visible = true;
            return;
        }

        this._extension._overflowActive = true;
        if (this._extension._hint) {
            this._extension._hint.visible = false;
            this._extension._hint.set_opacity(0);
        }

        let moreText = this._extension.gettext('more');
        if (moreText === 'more') {
            moreText = Gettext.pgettext('calendar', 'More').toLowerCase();
            if (moreText === 'more')
                moreText = shellGettext('More').toLowerCase();
        }

        const overflowText = `${hiddenCount}+ ${moreText}`;
        this._extension._overflowLabel.text = `${overflowText}  ·  ${this._extension._hintText}`;
        this._extension._overflowLabel.visible = true;
        this._extension._overflowLabel.set_opacity(255);
        this.positionOverflow();
    }

    positionOverflow() {
        if (!this._extension._overflowLabel) return;
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        const monitorX = monitor.x;
        const monitorY = monitor.y;
        const monitorWidth = monitor.width;
        const monitorHeight = monitor.height;

        const [, natWidth] = this._extension._overflowLabel.get_preferred_width(-1);
        const [, natHeight] = this._extension._overflowLabel.get_preferred_height(-1);

        const dialog = this._extension._dialog;
        const notifBox = dialog ? dialog._notificationsBox : null;
        const notifHeight = (notifBox && notifBox.visible) ? notifBox.height : 0;

        const idealY = monitorY + Math.floor(monitorHeight * HINT_VERTICAL_FRACTION);
        const notifTop = monitorY + monitorHeight - notifHeight - HINT_NOTIF_MARGIN - natHeight;
        const y = Math.min(idealY, notifTop);
        const x = monitorX + Math.floor((monitorWidth - natWidth) / 2);

        this._extension._overflowLabel.set_position(x, y);
    }

    onDialogDestroyed() {
        this._notifBox = null;
        this._origUpdateVisibility = null;
        this._playerSignals.clear();
        this._playerActorIds.clear();
        this._cardVisActors.clear();
        this._lastPlayingPlayer = null;
    }

    teardownNotifBlur() {
        const nb = this._notifBox;
        const dialogGone = this._extension ? (this._extension._dialogUnavailable || !this._extension._dialog) : true;
        if (nb && !dialogGone) {
            nb.opacity = 255;

            if (nb._notificationBox) {
                nb._notificationBox.disconnectObject(this._extension);
                for (const child of nb._notificationBox.get_children()) {
                    child.visible = true;
                    this._removeCardBlur(child);
                }
            }

            if (this._origUpdateVisibility) {
                nb._updateVisibility = this._origUpdateVisibility;
                this._origUpdateVisibility = null;
            }

            if (nb._players) {
                for (const msg of nb._players.values()) {
                    msg.visible = true;
                    msg.remove_style_class_name('wack-vibrancy-inverted');
                }
            }
        }

        if (this._playerSignals) {
            if (!dialogGone) {
                for (const player of this._playerSignals)
                    player.disconnectObject(this);
            }
            this._playerSignals.clear();
        }
        if (this._playerActorIds)
            this._playerActorIds.clear();

        if (this._cardVisActors) {
            if (!dialogGone) {
                for (const actor of this._cardVisActors)
                    actor.disconnectObject(this);
            }
            this._cardVisActors.clear();
        }

        this._notifBox = null;
        this._lastPlayingPlayer = null;
        // Break the back-reference to the extension to avoid a reference cycle.
        this._extension = null;
    }
}
