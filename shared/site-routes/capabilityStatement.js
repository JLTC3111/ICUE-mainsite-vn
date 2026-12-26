import { normalizeUiLocale } from './mainSitePaths.js'

/**
 * Site-root path, not an app asset. `_redirects` sends it to Cloudflare R2
 * (see cloudflare/files), so the ~88 MB PDF does not use Netlify bandwidth.
 */
export const CAPABILITY_STATEMENT_URL = '/docs/capability_statement.pdf'

/**
 * Suggested Save As names for the shared capability statement. The file on
 * disk does not change — browsers that honor the HTML `download` attribute
 * use this as the local filename. Korean/Japanese stay ASCII plus a locale
 * suffix so the name is safe on filesystems that mishandle Hangul/Kanji.
 */
const CAPABILITY_STATEMENT_FILENAMES = {
  vi: 'ICUE-ho-so-nang-luc.pdf',
  en: 'ICUE-capability-statement.pdf',
  de: 'ICUE-Leistungsprofil.pdf',
  fr: 'ICUE-dossier-de-references.pdf',
  ko: 'ICUE-capability-statement-ko.pdf',
  ja: 'ICUE-capability-statement-ja.pdf',
}

export function capabilityStatementFilename(lang) {
  const locale = normalizeUiLocale(lang, 'en')
  return CAPABILITY_STATEMENT_FILENAMES[locale] || CAPABILITY_STATEMENT_FILENAMES.en
}

/**
 * Browsers ignore the `download` name once a link leaves the site, so the
 * file server is told the name too.
 */
export function capabilityStatementUrl(lang) {
  return `${CAPABILITY_STATEMENT_URL}?name=${encodeURIComponent(capabilityStatementFilename(lang))}`
}
