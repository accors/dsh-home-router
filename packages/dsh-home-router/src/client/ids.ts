/** Settings entry id in cordis.patch.yml; the browser half edits this entry's form. */
export const ENTRY_ID = 'home-router'
export const PACKAGE_NAME = 'dsh-home-router'

/** Owner-only data route of the router tab, absolute below `/api` (the host half registers it). */
export const OVERVIEW_PATH = '/api/home-router/overview'
/** The tab's page type in the right sidebar; also its registry id and body slot key. */
export const TAB_ID = `${PACKAGE_NAME}#router`
export const TAB_KIND = 'home-router'
