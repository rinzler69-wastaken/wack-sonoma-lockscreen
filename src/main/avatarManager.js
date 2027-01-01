export class AvatarManager {
    constructor(extension) {
        this._extension = extension;
        this.cupertinoAvatarSetup = false;
        this.origUpdateUser = null;
        this.origMethodName = null;
        this._lastAvatarColor = null;
    }

    setupCupertinoAvatarOverride() {
        if (this.cupertinoAvatarSetup) return;
        if (this._extension._dialogUnavailable) return;
        const dialog = this._extension._dialog;
        const authPrompt = dialog?._authPrompt ?? dialog?._promptBox?._authPrompt;
        if (!authPrompt) return;
        this.cupertinoAvatarSetup = true;

        if (!this.origUpdateUser) {
            const methodName = authPrompt.setUser ? 'setUser' : 'updateUser';
            this.origMethodName = methodName;
            this.origUpdateUser = authPrompt[methodName].bind(authPrompt);
            authPrompt[methodName] = (user) => {
                this.origUpdateUser(user);
                const uw = authPrompt._userWell?.get_child();
                if (uw && uw._avatar) {
                    uw._avatar.visible = true;
                    uw._avatar.opacity = 0;
                }
            };
            const promptUserWidget = authPrompt._userWell?.get_child();
            if (promptUserWidget?._avatar) {
                promptUserWidget._avatar.visible = true;
                promptUserWidget._avatar.opacity = 0;
            }
        }

        authPrompt.connectObject('destroy', () => this.onDialogDestroyed(), this);
    }

    onDialogDestroyed() {
        this.origUpdateUser = null;
        this.origMethodName = null;
        this.cupertinoAvatarSetup = false;
    }

    teardownCupertinoAvatarOverride() {
        if (!this.cupertinoAvatarSetup && !this.origUpdateUser)
            return;
        if (this._extension._dialogUnavailable || !this._extension._dialog) {
            this.onDialogDestroyed();
            return;
        }
        const dialog = this._extension._dialog;
        const authPrompt = dialog?._authPrompt ?? dialog?._promptBox?._authPrompt;
        if (authPrompt) authPrompt.disconnectObject(this);

        if (authPrompt && this.origUpdateUser && this.origMethodName) {
            authPrompt[this.origMethodName] = this.origUpdateUser;
        }
        this.origUpdateUser = null;
        this.origMethodName = null;

        const promptUserWidget = authPrompt?._userWell?.get_child();
        if (promptUserWidget?._avatar) {
            promptUserWidget._avatar.visible = true;
            promptUserWidget._avatar.opacity = 255;
        }
        this.cupertinoAvatarSetup = false;
    }
}
