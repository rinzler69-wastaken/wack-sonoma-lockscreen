import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import {
    PREVIEW_WIDTH,
    PREVIEW_HEIGHT,
    PREVIEW_CARD_HEIGHT,
    resolvePreviewWallpaperSource,
    loadPreviewPixbuf,
    createSolidPreviewPixbuf,
    samplePixbufClockColor,
} from '../clockPreview.js';
import { getClockWeight } from '../../main/clockWeights.js';
import {
    formatClockTime,
    getPrettyDate,
    resolveClockFormat,
} from '../../main/dateFormat.js';
import { resolveClockForegroundPalette } from '../../main/colorUtils.js';

const PANGO_WEIGHTS = {
    300: Pango.Weight.LIGHT,
    400: Pango.Weight.NORMAL,
    500: Pango.Weight.MEDIUM,
    600: Pango.Weight.SEMIBOLD,
    700: Pango.Weight.BOLD,
    800: Pango.Weight.ULTRABOLD,
};

const PREVIEW_DATE_SIZE = Math.round(PREVIEW_HEIGHT * 0.044); // ~12px
const PREVIEW_TIME_SIZE = Math.round(PREVIEW_HEIGHT * 0.148); // ~40px
const PREVIEW_TOP_MARGIN = Math.round(PREVIEW_CARD_HEIGHT * 0.09);

// Some GTK themes give .card a border/padding; keep the full-bleed 16:9 crop
// exactly inside the rounded card.
const PREVIEW_CARD_CSS = `
.wack-preview-card {
    padding: 0;
    border: none;
    border-radius: 12px;
}
.wack-preview-avatar {
    background-color: rgba(236, 236, 236, 0.32);
    border: 2px solid rgba(255, 255, 255, 0.18);
    border-radius: 9999px;
}
.wack-preview-user {
    color: rgba(255, 255, 255, 0.92);
    font-size: 11px;
    font-weight: 600;
}
.wack-preview-pill {
    background-color: rgba(236, 236, 236, 0.18);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 9999px;
    padding: 0 9px;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.07);
}
.wack-preview-pill-eye {
    color: rgba(255, 255, 255, 0.78);
}
`;

function getPreviewUserName() {
    try {
        const realName = GLib.get_real_name?.();
        if (realName && realName.trim())
            return realName.trim();
    } catch (_) {
        // Fall through to the login name.
    }
    try {
        const userName = GLib.get_user_name?.();
        if (userName && userName.trim())
            return userName.trim();
    } catch (_) {
        // Fall through to the generic label.
    }
    return 'User';
}

function getPrimaryMonitorConnectorFromMutter() {
    try {
        const bus = Gio.DBus.session;
        if (!bus)
            return null;

        const reply = bus.call_sync(
            'org.gnome.Mutter.DisplayConfig',
            '/org/gnome/Mutter/DisplayConfig',
            'org.gnome.Mutter.DisplayConfig',
            'GetCurrentState',
            null,
            null,
            Gio.DBusCallFlags.NONE,
            1000,
            null
        );
        if (!reply)
            return null;

        const state = reply.deepUnpack();
        const logicalMonitors = state?.[2];
        if (!Array.isArray(logicalMonitors))
            return null;

        for (const logicalMonitor of logicalMonitors) {
            if (logicalMonitor?.[4] !== true)
                continue;
            const monitor = logicalMonitor?.[5]?.[0];
            const connector = monitor?.[0];
            if (typeof connector === 'string' && connector)
                return connector;
        }
    } catch (_) {
        // Fall back to GDK when Mutter's DisplayConfig is unavailable.
    }
    return null;
}

function getPrimaryMonitorConnector() {
    const mutterConnector = getPrimaryMonitorConnectorFromMutter();
    if (mutterConnector)
        return mutterConnector;

    try {
        const display = Gdk.Display.get_default();
        const monitors = display?.get_monitors();
        if (!monitors || monitors.get_n_items() === 0)
            return null;
        const monitor = monitors.get_item(0);
        return monitor?.get_connector ? monitor.get_connector() : null;
    } catch (_) {
        return null;
    }
}

function makeTextAttributes(fontSizePx, weight, color) {
    const attrs = new Pango.AttrList();
    attrs.insert(Pango.attr_weight_new(weight));
    attrs.insert(Pango.attr_size_new_absolute(Math.max(1, Math.round(fontSizePx * Pango.SCALE))));
    attrs.insert(Pango.attr_foreground_new(
        Math.max(0, Math.min(65535, Math.round(color.r * 257))),
        Math.max(0, Math.min(65535, Math.round(color.g * 257))),
        Math.max(0, Math.min(65535, Math.round(color.b * 257)))
    ));
    return attrs;
}

export function buildPreviewGroup(settings, _, settingsSignalIds = [], cleanupCallbacks = []) {
    const previewGroup = new Adw.PreferencesGroup({
        title: _('Lockscreen Preview'),
    });

    const display = Gdk.Display.get_default();
    let cssProvider = null;
    if (display) {
        try {
            cssProvider = new Gtk.CssProvider();
            cssProvider.load_from_data(PREVIEW_CARD_CSS, -1);
            Gtk.StyleContext.add_provider_for_display(
                display,
                cssProvider,
                Gtk.STYLE_PROVIDER_PRIORITY_USER
            );
        } catch (_) {
            cssProvider = null;
        }
    }

    const card = new Gtk.Box({
        width_request: PREVIEW_WIDTH,
        height_request: PREVIEW_CARD_HEIGHT,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        overflow: Gtk.Overflow.HIDDEN,
        css_classes: ['card', 'wack-preview-card'],
        can_target: false,
    });

    const overlay = new Gtk.Overlay({
        width_request: PREVIEW_WIDTH,
        height_request: PREVIEW_HEIGHT,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        can_target: false,
    });

    const picture = new Gtk.Picture({
        content_fit: Gtk.ContentFit.FILL,
        can_shrink: true,
        hexpand: true,
        vexpand: true,
        halign: Gtk.Align.FILL,
        valign: Gtk.Align.FILL,
    });
    overlay.set_child(picture);

    const textBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.START,
        spacing: 0,
        margin_top: PREVIEW_TOP_MARGIN,
        can_target: false,
    });

    const dateLabel = new Gtk.Label({
        halign: Gtk.Align.CENTER,
        justify: Gtk.Justification.CENTER,
        can_target: false,
    });
    const timeLabel = new Gtk.Label({
        halign: Gtk.Align.CENTER,
        justify: Gtk.Justification.CENTER,
        can_target: false,
    });
    textBox.append(dateLabel);
    textBox.append(timeLabel);
    overlay.add_overlay(textBox);

    // Cupertino-only prompt preview: compact user identity + frosted password
    // pill. Legacy mode keeps the wallpaper/clock-only preview.
    const userName = getPreviewUserName();
    const cupertinoBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.END,
        spacing: 4,
        margin_bottom: 10,
        can_target: false,
    });

    // Empty shape only: the preview should suggest the avatar without text.
    const avatar = new Gtk.Box({
        width_request: 32,
        height_request: 32,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
        css_classes: ['wack-preview-avatar'],
        can_target: false,
    });

    const userLabel = new Gtk.Label({
        label: userName,
        halign: Gtk.Align.CENTER,
        max_width_chars: 24,
        ellipsize: Pango.EllipsizeMode.END,
        css_classes: ['wack-preview-user'],
        can_target: false,
    });

    const passwordPill = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        width_request: 176,
        height_request: 26,
        spacing: 6,
        halign: Gtk.Align.CENTER,
        css_classes: ['wack-preview-pill'],
        can_target: false,
    });

    const eyeIcon = new Gtk.Image({
        icon_name: 'view-reveal-symbolic',
        pixel_size: 11,
        hexpand: true,
        halign: Gtk.Align.END,
        valign: Gtk.Align.CENTER,
        css_classes: ['wack-preview-pill-eye'],
        can_target: false,
    });

    passwordPill.append(eyeIcon);
    cupertinoBox.append(avatar);
    cupertinoBox.append(userLabel);
    cupertinoBox.append(passwordPill);
    overlay.add_overlay(cupertinoBox);

    card.append(overlay);
    previewGroup.add(card);

    const bgSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.background' });
    const interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });

    let destroyed = false;
    let wallpaperRequestId = 0;
    let slideshowTimerId = 0;
    let clockTimerId = 0;
    let previewSample = { r: 40, g: 40, b: 40 };
    let settingsIds = [];
    let bgSignalIds = [];
    let interfaceSignalIds = [];

    const clearSlideshowTimer = () => {
        if (slideshowTimerId) {
            GLib.source_remove(slideshowTimerId);
            slideshowTimerId = 0;
        }
    };

    const scheduleSlideshowTimer = (seconds) => {
        clearSlideshowTimer();
        if (destroyed || seconds == null || !Number.isFinite(seconds))
            return;

        // Like the runtime overlay, re-check at least hourly if a slide is long.
        const delayMs = Math.round(Math.max(1, Math.min(3600, seconds + 0.5)) * 1000);
        slideshowTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            slideshowTimerId = 0;
            reloadWallpaper();
            return GLib.SOURCE_REMOVE;
        });
    };

    const updateMode = () => {
        if (destroyed)
            return;
        cupertinoBox.visible = settings.get_string('lockscreen-mode') === 'cupertino';
    };

    const updateText = () => {
        if (destroyed)
            return;

        const weightKey = settings.get_string('clock-weight');
        const weightValue = getClockWeight(weightKey) ?? 600;
        const pangoWeight = PANGO_WEIGHTS[weightValue] ?? Pango.Weight.SEMIBOLD;
        const dateStyle = settings.get_string('date-style') || 'full';
        const clockFormatOverride = settings.get_string('clock-format') || 'system';
        const systemClockFormat = interfaceSettings.get_string('clock-format') || '24h';
        const clockFormat = resolveClockFormat(clockFormatOverride, systemClockFormat);
        const tinted = settings.get_boolean('clock-tint');

        const now = new Date();
        const dateText = getPrettyDate(dateStyle, null, now);
        const timeText = formatClockTime(now, clockFormat);

        const palette = resolveClockForegroundPalette(previewSample, { tinted });

        dateLabel.set_text(dateText);
        dateLabel.set_attributes(makeTextAttributes(
            PREVIEW_DATE_SIZE,
            Pango.Weight.SEMIBOLD,
            palette.dateColor
        ));
        dateLabel.set_opacity(1.0);

        timeLabel.set_text(timeText);
        timeLabel.set_attributes(makeTextAttributes(
            PREVIEW_TIME_SIZE,
            pangoWeight,
            palette.timeColor
        ));
        timeLabel.set_opacity(1.0);
    };

    const scheduleClockTick = () => {
        if (destroyed || clockTimerId)
            return;
        const now = new Date();
        const msToNextMinute = 60000 - (now.getSeconds() * 1000 + now.getMilliseconds());
        clockTimerId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            Math.max(250, msToNextMinute + 100),
            () => {
                clockTimerId = 0;
                updateText();
                scheduleClockTick();
                return GLib.SOURCE_REMOVE;
            }
        );
    };

    const reloadWallpaper = async () => {
        if (destroyed)
            return;

        const requestId = ++wallpaperRequestId;
        clearSlideshowTimer();

        let source = null;
        try {
            source = await resolvePreviewWallpaperSource({
                extensionSettings: settings,
                backgroundSettings: bgSettings,
                interfaceSettings,
                monitorConnector: getPrimaryMonitorConnector(),
            });
        } catch (_) {
            source = null;
        }
        if (destroyed || requestId !== wallpaperRequestId)
            return;

        let pixbuf = null;
        try {
            if (source?.isColor) {
                pixbuf = createSolidPreviewPixbuf(source, PREVIEW_WIDTH, PREVIEW_HEIGHT);
            } else if (source?.filePath) {
                pixbuf = await loadPreviewPixbuf(source.filePath, PREVIEW_WIDTH, PREVIEW_HEIGHT);
            }
        } catch (_) {
            pixbuf = null;
        }
        if (destroyed || requestId !== wallpaperRequestId)
            return;

        if (!pixbuf) {
            pixbuf = createSolidPreviewPixbuf({
                primaryColor: '#202020',
                secondaryColor: '#202020',
                shadingType: 0,
            }, PREVIEW_WIDTH, PREVIEW_HEIGHT);
        }

        previewSample = samplePixbufClockColor(pixbuf);
        try {
            picture.set_paintable(Gdk.Texture.new_for_pixbuf(pixbuf));
        } catch (_) {
            // Keep the previous preview if a texture cannot be created.
        }
        updateText();
        if (source?.isXml)
            scheduleSlideshowTimer(source.nextChangeSec);
    };

    const cleanup = () => {
        if (destroyed)
            return;
        destroyed = true;
        wallpaperRequestId++;
        clearSlideshowTimer();
        if (clockTimerId) {
            GLib.source_remove(clockTimerId);
            clockTimerId = 0;
        }
        for (const id of settingsIds)
            settings.disconnect(id);
        settingsIds = [];
        for (const id of bgSignalIds)
            bgSettings.disconnect(id);
        bgSignalIds = [];
        for (const id of interfaceSignalIds)
            interfaceSettings.disconnect(id);
        interfaceSignalIds = [];
        if (cssProvider && display) {
            try {
                Gtk.StyleContext.remove_provider_for_display(display, cssProvider);
            } catch (_) {
                // Display may already be gone during shutdown.
            }
            cssProvider = null;
        }
    };

    settingsIds = [
        settings.connect('changed::clock-weight', () => updateText()),
        settings.connect('changed::date-style', () => updateText()),
        settings.connect('changed::clock-format', () => updateText()),
        settings.connect('changed::clock-tint', () => updateText()),
        settings.connect('changed::lockscreen-mode', () => updateMode()),
        settings.connect('changed::lockscreen-wallpaper-enable', () => reloadWallpaper()),
        settings.connect('changed::lockscreen-wallpaper-path', () => reloadWallpaper()),
        settings.connect('changed::lockscreen-wallpaper-monitors', () => reloadWallpaper()),
    ];

    bgSignalIds = [
        bgSettings.connect('changed::picture-uri', () => reloadWallpaper()),
        bgSettings.connect('changed::picture-uri-dark', () => reloadWallpaper()),
        bgSettings.connect('changed::picture-options', () => reloadWallpaper()),
        bgSettings.connect('changed::primary-color', () => reloadWallpaper()),
        bgSettings.connect('changed::secondary-color', () => reloadWallpaper()),
        bgSettings.connect('changed::color-shading-type', () => reloadWallpaper()),
    ];

    interfaceSignalIds = [
        interfaceSettings.connect('changed::color-scheme', () => reloadWallpaper()),
        interfaceSettings.connect('changed::clock-format', () => updateText()),
    ];

    previewGroup.connect('destroy', cleanup);
    cleanupCallbacks.push(cleanup);
    // Keep the array parameter useful for callers that rely on the standard
    // prefs cleanup pattern.
    void settingsSignalIds;

    updateMode();
    updateText();
    scheduleClockTick();
    reloadWallpaper();

    return { group: previewGroup };
}
