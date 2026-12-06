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

// The area each leaves clear, as fractions of the frame: [left, top, right, bottom] margins.
const SAFE = {
    reels: [0.06, 0.14, 0.17, 0.33],
    tiktok: [0.06, 0.08, 0.15, 0.27],
    shorts: [0.06, 0.1, 0.16, 0.3],
};

const ic = { strokeWidth: 2.2, style: { width: '6.4cqw', height: '6.4cqw' } };

function Action({ icon: Icon, label, top }) {
    return (
        <div className={styles.socialAction} style={{ top: `${top}%` }}>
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
            <Action icon={Heart} label="12.4K" top={58} />
            <Action icon={MessageCircle} label="318" top={66} />
            <Action icon={Repeat2} label="1,204" top={74} />
            <Action icon={Send} label="2,041" top={81} />
            <Action icon={MoreHorizontal} top={87.5} />
            <div className={styles.socialDisc} style={{ top: '92%', borderRadius: '1cqw' }} />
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
    const [l, t, r, b] = SAFE[kind] || SAFE.reels;
    return createPortal(
        <div className={styles.social} aria-hidden="true">
            {safe && (
                <div className={styles.socialSafe} style={{ left: `${l * 100}%`, top: `${t * 100}%`, right: `${r * 100}%`, bottom: `${b * 100}%` }}>
                    <span>Clear of the app</span>
                </div>
            )}
            {kind === 'reels' && <Reels />}
            {kind === 'tiktok' && <TikTok />}
            {kind === 'shorts' && <Shorts />}
        </div>,
        mount,
    );
}
