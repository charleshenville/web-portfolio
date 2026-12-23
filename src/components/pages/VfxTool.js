import React, { Suspense, lazy } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import Loading from '../ui/Loading';
import { VFX_TOOLS } from '../../data/nav';
import styles from './vfx.module.css';

// Each tool is its own chunk; only the one being opened is downloaded.
const TOOLS = {
    'blob-tracker': lazy(() => import('../BlobTracker')),
    'pixel-sorter': lazy(() => import('../PixelSorter')),
    ascii: lazy(() => import('../AsciiTool')),
    procedural: lazy(() => import('../ProceduralAscii')),
    compositor: lazy(() => import('../compositor')),
    'quad-trees': lazy(() => import('../quadtree')),
    manifolds: lazy(() => import('../manifolds')),
    bulbs: lazy(() => import('../bulbs')),
    fractalizer: lazy(() => import('../fractalizer')),
};

// Tools the compositor replaced: their old links land on it.
const MERGED = ['visualizer', 'scan-compositor', 'track-editor'];

// A tool's own sub-pages, drawn by the tool itself (it stays mounted between them).
const SUBPAGES = { compositor: ['pipeline'] };

function VfxTool() {
    const { slug, '*': sub = '' } = useParams();
    if (MERGED.includes(slug)) return <Navigate to="/vfx/compositor" replace />;
    const page = sub.replace(/\/+$/, '');
    if (page && !(SUBPAGES[slug] || []).includes(page)) return <Navigate to={`/vfx/${slug}`} replace />;
    const Tool = TOOLS[slug];
    const tool = VFX_TOOLS.find((t) => t.slug === slug);
    if (!Tool || !tool) return <Navigate to="/vfx" replace />;

    return (
        <div className={styles.shell}>
            <h1 className="visually-hidden">{tool.label}</h1>
            <Suspense fallback={<Loading fullscreen />}>
                <Tool key={slug} />
            </Suspense>
        </div>
    );
}

export default VfxTool;
