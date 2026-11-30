// A keyframe transition's shape (model/easing.js), for the key menu and the
// Keyframes controller's inspector.

import React from 'react';
import { ease } from '../model/easing';

/** A transition's shape, 0..1 in time across, drawn in a small box. */
export default function EaseCurve({ kind, bez, size = 72 }) {
    const pad = 0.3; // room above and below for a bezier's overshoot
    const pts = [];
    for (let j = 0; j <= 48; j++) {
        const f = j / 48;
        const v = kind === 'hold' ? (j === 48 ? 1 : 0) : ease(kind, f, bez);
        pts.push(`${f.toFixed(3)},${(1 - v).toFixed(4)}`);
    }
    return (
        <svg width={size} height={size} viewBox={`-0.05 ${-pad} 1.1 ${1 + 2 * pad}`} style={{ display: 'block' }}>
            <rect x="0" y="0" width="1" height="1" fill="none" stroke="var(--line)" strokeWidth="0.01" />
            {kind === 'bezier' && (
                <>
                    <line x1="0" y1="1" x2={bez[0]} y2={1 - bez[1]} stroke="var(--faint)" strokeWidth="0.012" />
                    <line x1="1" y1="0" x2={bez[2]} y2={1 - bez[3]} stroke="var(--faint)" strokeWidth="0.012" />
                </>
            )}
            <polyline points={pts.join(' ')} fill="none" stroke="currentColor" strokeWidth="0.03" />
        </svg>
    );
}
