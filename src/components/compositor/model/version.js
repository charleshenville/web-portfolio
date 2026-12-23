// The compositor's version: the site's (package.json), raised with a git tag
// (v1.8.0) whenever what a project looks like changes. A saved project keeps
// the versions it was saved in (`savedIn`), so one that looked right in an
// earlier one can be opened in it again: `git checkout v1.7.0`.
//
//   1.7.0  the original lighting. Projects with no `savedIn` are from it or before.
//   1.8.0  one lighting model for everything (engine/lighting.js): lines light
//          as lines, surfaces have kinds, Lights light the footage.
//   1.8.1  Lit areas: a real surface that takes the light, found from a click.

export const COMPOSITOR_VERSION = '1.8.1';
export const BEFORE_VERSIONS = '1.7.0';
