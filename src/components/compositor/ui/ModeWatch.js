// What the editor watches for its modes, apart from Compositor.js: nothing is
// drawn. (Its own component on purpose. A hook added to Compositor.js makes
// the dev server's live update start that component again, and with it the
// open project, saved or not; one added here doesn't.)

import { useEffect } from 'react';
import { releaseAfterMouse } from './keys';

/** `recordGone`: a path is being recorded that can't go on; `endRecord` ends it. */
export default function ModeWatch({ recordGone, endRecord }) {
    useEffect(() => releaseAfterMouse(), []);
    useEffect(() => { if (recordGone) endRecord(); }, [recordGone, endRecord]);
    return null;
}
