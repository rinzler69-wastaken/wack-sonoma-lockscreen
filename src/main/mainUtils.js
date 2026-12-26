import Clutter from 'gi://Clutter';
import St from 'gi://St';

// St.BoxLayout has `vertical` through GNOME 50 and `orientation` from 50; 51 dropped `vertical`.
export const VERTICAL_BOX = St.BoxLayout.find_property('orientation')
    ? {orientation: Clutter.Orientation.VERTICAL}
    : {vertical: true};

// get_context() was added in GNOME 48; Clutter.get_default_backend() was removed in GNOME 51.
// Prefer the actor's context, then global.stage's, before falling back on 46-47.
export function getClutterBackend(actor = null) {
    const actorContext = actor && actor.get_context ? actor.get_context() : null;
    if (actorContext)
        return actorContext.get_backend();

    if (typeof global !== 'undefined' && global.stage) {
        const stageContext = global.stage.context
            ? global.stage.context
            : (global.stage.get_context ? global.stage.get_context() : null);
        if (stageContext)
            return stageContext.get_backend();
    }

    return Clutter.get_default_backend();
}

export function _log(msg) {
    console.debug(msg);
}

export function _logError(msg) {
    console.error(msg);
}

export function _setActorVisible(actor, visible, opacity) {
    if (!actor)
        return;

    actor.visible = visible;
    actor.opacity = opacity;
}

export const PowerProfilesIface = `<node>
<interface name="net.hadess.PowerProfiles">
    <property name="ActiveProfile" type="s" access="readwrite"/>
</interface>
</node>`;
