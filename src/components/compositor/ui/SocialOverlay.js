// What a vertical video app lays over a post (Reels, TikTok, Shorts): the
// buttons down the right, the name and caption at the bottom, the tabs at
// the top and the bar along the bottom, roughly where each app puts them,
// and the area they leave clear. Drawn over the frame while editing only:
// it is page elements over the engine's stage, never in the picture, so no
// export or still ever has it. Sizes are fractions of the frame (cqw / cqh),
// so it fits whatever size the frame is shown at.

import React from 'react';
import { createPortal } from 'react-dom';
import {
    Heart, MessageCircle, Send, Bookmark, MoreHorizontal, Music2, Camera, Search, Plus, Home, User, Share2,
    ThumbsUp, ThumbsDown, Repeat2, Inbox, Users, Film, SquarePlay,
} from 'lucide-react';
import styles from '../compositor.module.css';

export const SOCIAL_UIS = [
    ['reels', 'Instagram Reels'],
    ['tiktok', 'TikTok'],
    ['shorts', 'YouTube Shorts'],
];

// What each app leaves clear, on a 1080 × 1920 frame (px): its margins
// `m` [left, top, right, bottom], and `steps` cut from its lower right where
// the buttons are (from y `from` down, everything right of W - `right`).
//
// Reels: Meta's own safe-zone file (14% top, 35% bottom, 6% sides, and its
// button rail: 227 px in from 1150 px down), with the buttons where the app
// actually draws them (x 880-970, y 970-1670, measured from the app; the
// like button starts above Meta's rail). `marks` are those, the progress
// bar and the tab bar floating over the reel. In the home feed a Reel shows
// cropped to 4:5 (`feed`: y 285-1635 only).
// TikTok and Shorts: the usual published margins (not checked as closely).
const W = 1080;
const H = 1920;
const ZONES = {
    reels: {
        m: [64, 270, 64, 672],
        steps: [{ right: W - 880, from: 970 }, { right: 227, from: 1150 }],
        marks: [
            { x: 880, y: 970, w: 90, h: 700, label: 'buttons' },
            { x: 0, y: 1700, w: W, h: 12, label: 'progress' },
            { x: 0, y: 1740, w: W, h: 130, label: 'tab bar' },
        ],
        feed: [285, 1635],
    },
    tiktok: { m: [65, 154, 162, 518], steps: [] },
    shorts: { m: [65, 192, 173, 576], steps: [] },
};

/** The clear area of `zone` as a polygon's points (px): its box, stepped in at the lower right. */
function clearPoints({ m, steps }) {
    const [l, t, r, b] = m;
    const x0 = l;
    const x1 = W - r;
    const y1 = H - b;
    const pts = [[x0, t], [x1, t]];
    let x = x1;
    [...steps].sort((p, q) => p.from - q.from).forEach(({ right, from }) => {
        const nx = W - right;
        if (from >= y1 || nx >= x || from <= t) return;
        pts.push([x, from], [nx, from]);
        x = nx;
    });
    pts.push([x, y1], [x0, y1]);
    return pts;
}

/** What every app leaves clear: the tightest margins, and every app's steps. */
const ALL_CLEAR = {
    m: [0, 1, 2, 3].map((i) => Math.max(...Object.values(ZONES).map((z) => z.m[i]))),
    steps: Object.values(ZONES).flatMap((z) => z.steps),
};

const pointsAttr = (pts) => pts.map(([x, y]) => `${x},${y}`).join(' ');
const pct = (v, of) => `${(v / of) * 100}%`;

/** An app's clear area outlined over the frame (an SVG stretched to it, in frame px). */
function ClearShape({ zone, color, dash = '6 5', width = 1.2, label = null, labelColor = color }) {
    const pts = clearPoints(zone);
    const [, , , b] = zone.m;
    const bottomRight = pts[pts.length - 2];
    return (
        <>
            <svg className={styles.safeSvg} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
                <polygon points={pointsAttr(pts)} fill="none" stroke={color} strokeWidth={width} strokeDasharray={dash} vectorEffect="non-scaling-stroke" />
            </svg>
            {label && <span className={styles.safeLabel} style={{ right: pct(W - bottomRight[0], W), top: pct(H - b, H), color: labelColor }}>{label}</span>}
        </>
    );
}

// Reels' buttons are centred about 925 px across (x 880-970, measured from the app): this far in, in cqw.
const REELS_RIGHT = 100 - (925 / 1080) * 100 - 6;

const ic = { strokeWidth: 2.2, style: { width: '6.4cqw', height: '6.4cqw' } };

function Action({ icon: Icon, label, top, right = null }) {
    return (
        <div className={styles.socialAction} style={{ top: `${top}%`, ...(right != null ? { right: `${right}cqw` } : {}) }}>
            <Icon {...ic} />
            {label && <span>{label}</span>}
        </div>
    );
}

function Reels() {
    return (
        <>
            <div className={styles.socialTop} style={{ justifyContent: 'space-between' }}>
                <b style={{ fontSize: '4.4cqw' }}>Reels</b>
                <Camera {...ic} />
            </div>
            <Action icon={Heart} label="12.4K" top={51} right={REELS_RIGHT} />
            <Action icon={MessageCircle} label="318" top={59.5} right={REELS_RIGHT} />
            <Action icon={Repeat2} label="1,204" top={68} right={REELS_RIGHT} />
            <Action icon={Send} label="2,041" top={76.5} right={REELS_RIGHT} />
            <Action icon={MoreHorizontal} top={82.5} right={REELS_RIGHT} />
            <div className={styles.socialDisc} style={{ top: '84.5%', right: `${REELS_RIGHT + 2}cqw`, borderRadius: '1cqw' }} />
            <div className={styles.socialCaption} style={{ bottom: '11.5%' }}>
                <div className={styles.socialWho}>
                    <span className={styles.socialAvatar} />
                    <b>username</b>
                    <span className={styles.socialFollow}>Follow</span>
                </div>
                <div>A caption goes here, a line or two of it…</div>
                <div className={styles.socialAudio}><Music2 {...ic} style={{ width: '3.4cqw', height: '3.4cqw' }} /> username · Original audio</div>
            </div>
            <div className={styles.socialNav}>
                <Home {...ic} />
                <Search {...ic} />
                <Plus {...ic} />
                <SquarePlay {...ic} />
                <User {...ic} />
            </div>
        </>
    );
}

function TikTok() {
    return (
        <>
            <div className={styles.socialTop} style={{ justifyContent: 'space-between' }}>
                <span style={{ fontSize: '3.4cqw', opacity: 0.8 }}>LIVE</span>
                <span style={{ fontSize: '4cqw' }}>
                    <span style={{ opacity: 0.6 }}>Following</span>
                    <b style={{ marginLeft: '4cqw', borderBottom: '0.5cqw solid #fff', paddingBottom: '0.6cqw' }}>For You</b>
                </span>
                <Search {...ic} />
            </div>
            <div className={styles.socialAction} style={{ top: '49%' }}>
                <span className={styles.socialAvatar} style={{ width: '10cqw', height: '10cqw', border: '0.4cqw solid #fff' }} />
            </div>
            <Action icon={Heart} label="98.1K" top={58} />
            <Action icon={MessageCircle} label="1,234" top={66} />
            <Action icon={Bookmark} label="5,678" top={74} />
            <Action icon={Share2} label="Share" top={81.5} />
            <div className={styles.socialDisc} style={{ top: '89%', borderRadius: '50%' }} />
            <div className={styles.socialCaption} style={{ bottom: '9.5%' }}>
                <b>@username</b>
                <div>A caption goes here #hashtag #another</div>
                <div className={styles.socialAudio}><Music2 {...ic} style={{ width: '3.4cqw', height: '3.4cqw' }} /> original sound - username</div>
            </div>
            <div className={styles.socialNav}>
                <Home {...ic} />
                <Users {...ic} />
                <span className={styles.socialPlus}><Plus {...ic} /></span>
                <Inbox {...ic} />
                <User {...ic} />
            </div>
        </>
    );
}

function Shorts() {
    return (
        <>
            <div className={styles.socialTop} style={{ justifyContent: 'flex-end', gap: '5cqw' }}>
                <Search {...ic} />
                <MoreHorizontal {...ic} />
            </div>
            <Action icon={ThumbsUp} label="45K" top={52} />
            <Action icon={ThumbsDown} label="Dislike" top={60} />
            <Action icon={MessageCircle} label="812" top={68} />
            <Action icon={Share2} label="Share" top={76} />
            <Action icon={Repeat2} label="Remix" top={84} />
            <div className={styles.socialDisc} style={{ top: '90.5%', borderRadius: '1cqw' }} />
            <div className={styles.socialCaption} style={{ bottom: '9.5%' }}>
                <div>A title goes here, a line of it</div>
                <div className={styles.socialWho}>
                    <span className={styles.socialAvatar} />
                    <b>@channel</b>
                    <span className={styles.socialFollow} style={{ background: '#fff', color: '#000' }}>Subscribe</span>
                </div>
            </div>
            <div className={styles.socialNav}>
                <Home {...ic} />
                <Film {...ic} />
                <span className={styles.socialPlus}><Plus {...ic} /></span>
                <Users {...ic} />
                <User {...ic} />
            </div>
        </>
    );
}

export default function SocialOverlay({ mount, kind, safe = true }) {
    if (!mount || !kind) return null;
    const zone = ZONES[kind] || ZONES.reels;
    return createPortal(
        <div className={styles.social} aria-hidden="true">
            {safe && <ClearShape zone={zone} color="rgba(124, 196, 255, 0.9)" label="Clear of the app" />}
            {kind === 'reels' && <Reels />}
            {kind === 'tiktok' && <TikTok />}
            {kind === 'shorts' && <Shorts />}
        </div>,
        mount,
    );
}

// Each app's colour in the safe-zone guide.
const ZONE_COLOURS = { reels: '#ff7ab8', tiktok: '#5ff0e4', shorts: '#ffb04a' };

/**
 * The safe zones of all three apps at once, without their UI: each app's
 * clear area outlined in its colour, and what any of them covers shaded, so
 * whatever is meant to be read is kept inside the solid line. For Reels
 * also where its buttons, progress bar and tab bar really are, and the part
 * the home feed shows (4:5). Like SocialOverlay, page elements over the
 * stage: never in an export or a still.
 */
export function SafeZoneGuide({ mount }) {
    if (!mount) return null;
    const frame = `M0 0H${W}V${H}H0Z`;
    const covered = (zone) => `${frame} M${pointsAttr(clearPoints(zone)).replace(/ /g, ' L')}Z`;
    const reels = ZONES.reels;
    return createPortal(
        <div className={styles.social} aria-hidden="true">
            <svg className={styles.safeSvg} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
                {/* What any app covers, shaded once (a group's opacity, so overlaps don't darken). */}
                <g opacity="0.34">
                    {Object.values(ZONES).map((z, i) => <path key={i} d={covered(z)} fillRule="evenodd" fill="#000000" />)}
                </g>
                {/* Reels, as the app draws it: its buttons, progress bar and tab bar. */}
                {reels.marks.map((k) => (
                    <rect key={k.label} x={k.x} y={k.y} width={k.w} height={k.h} fill="rgba(255, 122, 184, 0.16)" stroke={ZONE_COLOURS.reels} strokeWidth="1" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
                ))}
                {/* The home feed shows a Reel cropped to 4:5: only between these. */}
                {reels.feed.map((y) => (
                    <line key={y} x1="0" x2={W} y1={y} y2={y} stroke="rgba(255, 255, 255, 0.55)" strokeWidth="1" strokeDasharray="10 6" vectorEffect="non-scaling-stroke" />
                ))}
            </svg>
            <span className={styles.safeLabel} style={{ left: '1cqw', top: pct(reels.feed[0], H), color: 'rgba(255, 255, 255, 0.75)' }}>home feed (4:5) shows from here…</span>
            <span className={styles.safeLabel} style={{ left: '1cqw', top: pct(reels.feed[1], H), color: 'rgba(255, 255, 255, 0.75)' }}>…to here</span>
            {reels.marks.map((k) => (
                <span key={k.label} className={styles.safeLabel} style={{ left: pct(k.x + 4, W), top: pct(k.y + 4, H), color: ZONE_COLOURS.reels, marginTop: 0 }}>{k.label}</span>
            ))}
            {SOCIAL_UIS.map(([kind, name]) => <ClearShape key={kind} zone={ZONES[kind]} color={ZONE_COLOURS[kind]} label={name} />)}
            <ClearShape zone={ALL_CLEAR} color="rgba(255, 255, 255, 0.95)" dash="none" width={2} />
            <span className={styles.safeLabel} style={{ left: pct(ALL_CLEAR.m[0] + 10, W), top: pct(ALL_CLEAR.m[1] + 8, H), color: '#ffffff', marginTop: 0 }}>Clear on all three</span>
        </div>,
        mount,
    );
}
