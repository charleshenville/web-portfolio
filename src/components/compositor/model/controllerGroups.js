// Controller groups: named folders the controllers' lanes (and outliner
// rows) gather under, so a long list folds away. A group is
// `{ id, name }` in `project.controllerGroups`; a controller is in one by its
// `group` id. Groups change nothing that plays.
//
// A group's members keep their places in `project.controllers`; the group
// shows where its first member is, all its members together under it. An
// empty group shows after everything else, ready to take some.
// Whether a group is open is the outliner's fold 'ctlgroup:<id>' (UI state,
// kept with the project but not in its history), shared by the timeline.

export const groupsOf = (project) => project.controllerGroups || [];

export const groupFoldKey = (id) => `ctlgroup:${id}`;

/** A controller's group here, or null (none, or one this project lacks). */
export function groupOf(project, ctrl) {
    return (ctrl?.group && groupsOf(project).find((g) => g.id === ctrl.group)) || null;
}

/**
 * The controllers in the order they show: `{ group, members }` for a group,
 * `{ ctrl }` for one in none.
 */
export function controllerRows(project) {
    const groups = new Map(groupsOf(project).map((g) => [g.id, g]));
    const members = new Map();
    project.controllers.forEach((c) => {
        if (!groups.has(c.group)) return;
        if (!members.has(c.group)) members.set(c.group, []);
        members.get(c.group).push(c);
    });
    const rows = [];
    const shown = new Set();
    project.controllers.forEach((c) => {
        if (!groups.has(c.group)) { rows.push({ ctrl: c }); return; }
        if (shown.has(c.group)) return;
        shown.add(c.group);
        rows.push({ group: groups.get(c.group), members: members.get(c.group) });
    });
    groupsOf(project).forEach((g) => { if (!shown.has(g.id)) rows.push({ group: g, members: [] }); });
    return rows;
}

/** A free "Group N" name. */
export function nextGroupName(project) {
    const taken = new Set(groupsOf(project).map((g) => g.name));
    let n = groupsOf(project).length + 1;
    while (taken.has(`Group ${n}`)) n++;
    return `Group ${n}`;
}

/**
 * `project` with controller `id` moved: into `group` (an id, or null for
 * none), just before controller `at.before` or after `at.after` (neither:
 * after the group's last member, or where it is when that group has no other).
 */
export function moveController(project, id, group, at0 = {}) {
    const ctrl = project.controllers.find((c) => c.id === id);
    if (!ctrl || at0.before === id || at0.after === id) return project;
    const g = group && groupsOf(project).some((x) => x.id === group) ? group : null;
    const moved = { ...ctrl };
    if (g) moved.group = g; else delete moved.group;
    const rest = project.controllers.filter((c) => c.id !== id);
    let at = -1;
    if (at0.before) at = rest.findIndex((c) => c.id === at0.before);
    else if (at0.after) { at = rest.findIndex((c) => c.id === at0.after); if (at >= 0) at++; }
    if (at < 0) {
        // After the group's last member, or (none) where it was.
        let last = -1;
        if (g) rest.forEach((c, i) => { if (c.group === g) last = i; });
        at = last >= 0 ? last + 1 : project.controllers.findIndex((c) => c.id === id);
    }
    const controllers = [...rest];
    controllers.splice(at, 0, moved);
    return { ...project, controllers };
}

/** `project` with a new group `{ id, name }`, holding controller `ctrlId` if given. */
export function addGroup(project, group, ctrlId = null) {
    const next = { ...project, controllerGroups: [...groupsOf(project), group] };
    return ctrlId ? moveController(next, ctrlId, group.id) : next;
}

/** `project` without group `id`: its controllers stay, in no group. */
export function ungroup(project, id) {
    return {
        ...project,
        controllerGroups: groupsOf(project).filter((g) => g.id !== id),
        controllers: project.controllers.map((c) => {
            if (c.group !== id) return c;
            const { group, ...rest } = c;
            return rest;
        }),
    };
}

/** `project` with group `id` renamed. */
export function renameGroup(project, id, name) {
    return { ...project, controllerGroups: groupsOf(project).map((g) => (g.id === id ? { ...g, name } : g)) };
}
