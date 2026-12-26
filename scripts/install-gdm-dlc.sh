#!/usr/bin/env bash

# WACK - Sonoma Lockscreen GDM DLC Installer
# This script automates system-wide installation and GDM configuration.

set -euo pipefail

UUID="wack-lockscreen-clock@rinzler69-wastaken.github.com"
if [ -e /run/ostree-booted ] && [ ! -w /usr/share/gnome-shell/extensions ]; then
    TARGET_DIR="/usr/local/share/gnome-shell/extensions/$UUID"
else
    TARGET_DIR="/usr/share/gnome-shell/extensions/$UUID"
fi
DCONF_GDM_DIR="/etc/dconf/db/gdm.d"
DCONF_FILE="$DCONF_GDM_DIR/50-wack-lockscreen"
DCONF_LEGACY_FILE="$DCONF_GDM_DIR/99-wack-lockscreen"
DCONF_PROFILE_MARK="# Created by the WACK Sonoma Lockscreen GDM DLC installer"

# Determine user home and local extension directories globally
REAL_HOME="${SUDO_USER_HOME:-${HOME}}"
if [ -n "${SUDO_USER:-}" ]; then
    REAL_HOME=$(getent passwd "$SUDO_USER" | cut -d: -f6)
fi
LOCAL_USER_DIR="$REAL_HOME/.local/share/gnome-shell/extensions/$UUID"

# Ensure script is run with root privileges
if [ "$EUID" -ne 0 ]; then
    echo "This script must be run as root. Elevating privileges..."
    if [[ "$0" == *"install-gdm-dlc.sh" ]]; then
        exec sudo bash "$0" "$@"
    else
        sudo bash -c "$(curl -sSL 'https://raw.githubusercontent.com/rinzler69-wastaken/wack-sonoma-lockscreen/main/scripts/install-gdm-dlc.sh')"
        exit $?
    fi
fi

# Try to find the source directory
SRC_DIR=""
# 1. Check if running from a local clone (scripts/ folder)
if [ -n "${BASH_SOURCE[0]:-}" ]; then
    SCRIPT_DIR="$(dirname "${BASH_SOURCE[0]}")"
    if [ -d "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/../metadata.json" ]; then
        SRC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
    fi
fi

if [ -z "$SRC_DIR" ]; then
    # Fallback to known extension directories
    if [ -f "$LOCAL_USER_DIR/metadata.json" ]; then
        SRC_DIR="$LOCAL_USER_DIR"
    elif [ -f "$TARGET_DIR/metadata.json" ]; then
        SRC_DIR="$TARGET_DIR"
    else
        echo "Error: Could not locate Sonoma Lockscreen installation directory."
        echo "Please install the extension first (e.g. from Extensions.gnome.org)."
        exit 1
    fi
fi

echo "=== WACK Lockscreen GDM DLC Installer ==="
echo "Source Directory: $SRC_DIR"
echo "Target Directory: $TARGET_DIR"
echo "User Directory:   $LOCAL_USER_DIR"

FORCE=false
if [ "${1:-}" = "--force" ]; then
    FORCE=true
fi

# GDM only reads the gdm system-db if its dconf profile names it. The
# profile packaged by some distros (Ubuntu 24.04 and 26.04's gdm3) lists only
# user-db and a file-db, and some images ship none; then the override is
# silently ignored. /etc/dconf/profile takes precedence over /usr/share, so
# write our own there, based on the packaged one, only when it lacks the line.
ensure_gdm_dconf_profile() {
    GDM_PROFILE_ETC=/etc/dconf/profile/gdm
    GDM_PROFILE_USR=/usr/share/dconf/profile/gdm
    if [ -f "$GDM_PROFILE_ETC" ]; then
        GDM_PROFILE_BASE="$GDM_PROFILE_ETC"
    elif [ -f "$GDM_PROFILE_USR" ]; then
        GDM_PROFILE_BASE="$GDM_PROFILE_USR"
    else
        GDM_PROFILE_BASE=""
    fi

    if [ -n "$GDM_PROFILE_BASE" ] && grep -q '^system-db:gdm$' "$GDM_PROFILE_BASE"; then
        :
    elif [ "$GDM_PROFILE_BASE" = "$GDM_PROFILE_ETC" ]; then
        echo "Warning: $GDM_PROFILE_ETC has no 'system-db:gdm' line, so GDM will ignore the override."
        echo "         Add that line after 'user-db:user' yourself; the installer does not edit it."
    else
        echo "-> GDM dconf profile has no 'system-db:gdm'; writing $GDM_PROFILE_ETC..."
        mkdir -p /etc/dconf/profile
        {
            echo "$DCONF_PROFILE_MARK"
            if [ -n "$GDM_PROFILE_BASE" ]; then
                awk '{ print } /^user-db:/ && !done { print "system-db:gdm"; done = 1 }
                     END { if (!done) print "system-db:gdm" }' "$GDM_PROFILE_BASE"
            else
                printf '%s\n' "user-db:user" "system-db:gdm" "file-db:/usr/share/gdm/greeter-dconf-defaults"
            fi
        } > "$GDM_PROFILE_ETC"
        chmod 644 "$GDM_PROFILE_ETC"
    fi
}

if [ "$FORCE" = false ] && { [ -f "$TARGET_DIR/src/pro/pro.js" ] || [ -f "$TARGET_DIR/pro.js" ]; } && [ -f "$TARGET_DIR/crossSessionManager.js" ] && [ -f "$DCONF_FILE" ]; then
    echo "-> Verifying and repairing system-wide permissions and ownership..."
    if [ -n "${SUDO_USER:-}" ]; then
        chown -R "$SUDO_USER:$SUDO_USER" "$TARGET_DIR"
    else
        chown -R root:root "$TARGET_DIR"
    fi
    chmod -R u=rwX,go=rX "$TARGET_DIR"
    find "$TARGET_DIR" -type d -exec chmod 755 {} +
    find "$TARGET_DIR" -type f -exec chmod 644 {} +
    if [ -d "$TARGET_DIR/scripts" ]; then
        find "$TARGET_DIR/scripts" -type f -name "*.sh" -exec chmod 755 {} + || true
    fi
    chown root:root "$DCONF_FILE"
    chmod 644 "$DCONF_FILE"
    ensure_gdm_dconf_profile
    dconf update
    echo ""
    echo "✨ GDM Expansion is already installed on this system (permissions verified)."
    echo "To force a full re-installation or re-download, run with --force."
    exit 0
fi

# 1. Sync extension system-wide
echo "-> Deploying extension system-wide..."
mkdir -p "$TARGET_DIR"
if [ "$SRC_DIR" != "$TARGET_DIR" ]; then
    # Dynamically handle git repository metadata
    EXCLUDE_GIT=""
    if [ ! -d "$SRC_DIR/.git" ]; then
        EXCLUDE_GIT="--exclude=.git*"
    fi

    if command -v rsync &> /dev/null; then
        rsync -a --delete \
            $EXCLUDE_GIT \
            --exclude="*.zip" \
            --exclude="*.bak" \
            --exclude="checkthisthingblyat" \
            --exclude="gnome-shell" \
            --exclude="pro.js" \
            --exclude="src/pro" \
            --exclude="crossSessionManager.js" \
            "$SRC_DIR/" "$TARGET_DIR/"
    else
        echo "rsync not found, falling back to cp..."
        if [ -d "$SRC_DIR/.git" ]; then
            cp -rT "$SRC_DIR" "$TARGET_DIR"
        else
            mkdir -p "$TARGET_DIR"
            find "$SRC_DIR" -maxdepth 1 -not -name ".git" -not -name "." -not -name ".." -exec cp -r -t "$TARGET_DIR" {} +
        fi
    fi
else
    echo "   Source and Target are the same directory. Skipping extension files sync."
fi

# 2. Deploy DLC modules and restore unstripped hook files if needed
echo "-> Deploying DLC modules and restoring hook files..."
REPO_RAW_URL="https://raw.githubusercontent.com/rinzler69-wastaken/wack-sonoma-lockscreen/main"

# Clean up legacy root pro.js if present
rm -f "$TARGET_DIR/pro.js"

mkdir -p "$TARGET_DIR/src/pro"
PRO_FILES=(
    "pro.js"
    "gdmUtils.js"
    "gdmClockManager.js"
    "gdmWallpaperManager.js"
    "gdmUserListManager.js"
    "gdmMessageManager.js"
    "gdmPromptStyling.js"
    "gdmAvatarManager.js"
    "gdmAnimationController.js"
    "gdmPowerButtons.js"
    "gdm.css"
    "gdmThemePipeline.js"
    "gdmAuthState.js"
)
for pro_file in "${PRO_FILES[@]}"; do
    if [ -f "$SRC_DIR/src/pro/$pro_file" ]; then
        if [ "$SRC_DIR" != "$TARGET_DIR" ]; then
            echo "   Copying local src/pro/$pro_file..."
            cp "$SRC_DIR/src/pro/$pro_file" "$TARGET_DIR/src/pro/"
        fi
    else
        echo "   Downloading src/pro/$pro_file from repository..."
        curl -sSL "$REPO_RAW_URL/src/pro/$pro_file" -o "$TARGET_DIR/src/pro/$pro_file"
    fi
done

for file in "crossSessionManager.js" "extension.js" "prefs.js" "src/prefs/prefsUtils.js" "src/prefs/groups/extrasGroup.js"; do
    USE_LOCAL=false
    if [ -f "$SRC_DIR/$file" ]; then
        if [ "$file" = "crossSessionManager.js" ]; then
            USE_LOCAL=true
        else
            if grep -q "GDM_EXCLUDE" "$SRC_DIR/$file"; then
                USE_LOCAL=true
            fi
        fi
    fi

    mkdir -p "$(dirname "$TARGET_DIR/$file")"
    if [ "$USE_LOCAL" = true ]; then
        if [ "$SRC_DIR" != "$TARGET_DIR" ]; then
            echo "   Copying local $file..."
            cp "$SRC_DIR/$file" "$TARGET_DIR/$file"
        else
            echo "   Local $file already in target directory."
        fi
    else
        echo "   Downloading unstripped $file from repository..."
        curl -sSL "$REPO_RAW_URL/$file" -o "$TARGET_DIR/$file"
    fi
done

# 3. Patch metadata.json to include 'gdm' in session-modes and 'PRO' in version-name
echo "-> Adding 'gdm' session-mode and 'PRO' version tag in metadata.json..."
python3 -c "
import json, sys
metadata_path = '$TARGET_DIR/metadata.json'
try:
    with open(metadata_path, 'r') as f:
        data = json.load(f)
    modes = data.get('session-modes', [])
    updated = False
    if 'gdm' not in modes:
        modes.append('gdm')
        data['session-modes'] = modes
        updated = True
    vname = str(data.get('version-name', ''))
    if vname and 'PRO' not in vname:
        data['version-name'] = f'{vname} PRO'
        updated = True
    if updated:
        with open(metadata_path, 'w') as f:
            json.dump(data, f, indent=2)
        print('Successfully updated metadata.json for PRO/GDM.')
    else:
        print('metadata.json already up to date.')
except Exception as e:
    print(f'Error patching metadata.json: {e}', file=sys.stderr)
    sys.exit(1)
"

# 4. Compile schemas system-wide
echo "-> Compiling GSettings schemas..."
if [ -d "$TARGET_DIR/schemas" ]; then
    glib-compile-schemas "$TARGET_DIR/schemas/"
else
    echo "Warning: No schemas directory found in target!"
fi

# 5. Compile gettext translations if generator is present
if [ -f "$TARGET_DIR/po/generate.py" ]; then
    echo "-> Compiling gettext translations..."
    python3 "$TARGET_DIR/po/generate.py" || true
fi

# 6. Ensure correct file ownership and permissions for GDM
echo "-> Setting system-wide permissions and ownership (root:root, 755/644)..."
if [ -n "${SUDO_USER:-}" ]; then
    chown -R "$SUDO_USER:$SUDO_USER" "$TARGET_DIR"
else
    chown -R root:root "$TARGET_DIR"
fi
chmod -R u=rwX,go=rX "$TARGET_DIR"
find "$TARGET_DIR" -type d -exec chmod 755 {} +
find "$TARGET_DIR" -type f -exec chmod 644 {} +
if [ -d "$TARGET_DIR/scripts" ]; then
    find "$TARGET_DIR/scripts" -type f -name "*.sh" -exec chmod 755 {} + || true
fi

# 7a. Make sure GDM's dconf profile reads the gdm system-db.
ensure_gdm_dconf_profile

# 7. Configure GDM dconf system-db overrides
echo "-> Configuring GDM dconf system-db overrides..."
mkdir -p "$DCONF_GDM_DIR"
chmod 755 "$DCONF_GDM_DIR"
rm -f "$DCONF_LEGACY_FILE"
cat <<EOF > "$DCONF_FILE"
[org/gnome/shell]
enabled-extensions=['$UUID']
disable-user-extensions=false
EOF
chown root:root "$DCONF_FILE"
chmod 644 "$DCONF_FILE"

# 8. Compile the GDM dconf binary database
echo "-> Compiling dconf database..."
dconf update

# 9. Remove user-level extension copy to prevent session conflicts
if [ -d "$LOCAL_USER_DIR" ]; then
    echo "-> Removing user-level extension copy to prevent conflicts..."
    if [ -d "$LOCAL_USER_DIR/.git" ]; then
        # Preserve git directory/files if this is a development clone
        find "$LOCAL_USER_DIR" -maxdepth 1 -not -name ".git" -not -name "." -not -name ".." -not -name ".gitignore" -exec rm -rf {} +
    else
        rm -rf "$LOCAL_USER_DIR"
    fi
fi

echo "========================================="
echo "GDM DLC installation complete!"
echo "To fully apply changes, you can restart GDM (WARNING: this terminates your current session)."
echo "Alternatively, lock your screen and click 'Switch User' to preview the new GDM look!"
echo ""
choice="n"
if [ -t 0 ]; then
    read -rp "Would you like to restart GDM now? (y/N): " choice || choice="n"
elif [ -e /dev/tty ]; then
    read -rp "Would you like to restart GDM now? (y/N): " choice < /dev/tty || choice="n"
fi
case "$choice" in
    [yY][eE][sS]|[yY])
        echo "Restarting GDM..."
        systemctl restart gdm || service gdm restart
        ;;
    *)
        echo "Please run 'sudo systemctl restart gdm' later when you are ready to fully apply the changes,"
        echo "or lock your screen and click 'Switch User' to see your new GDM lockscreen."
        ;;
esac
