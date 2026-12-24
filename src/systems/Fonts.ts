/**
 * Fonts bundled with the game (public/fonts/, @font-face in src/style.css).
 *
 * Never use a bare generic family (`cursive`, `fantasy`) for game text: each
 * computer substitutes its own font for it (Apple Chancery on macOS, Comic
 * Sans on Windows), so the game looks different on every machine.
 */
export const FONTS = {
  /** Calligraphic script for Victory / GAME OVER titles (Tangerine Bold, OFL). */
  script: `'Tangerine', 'Apple Chancery', cursive`,
} as const

/**
 * Start loading the bundled fonts now, so the first Victory / Game Over screen
 * never flashes the fallback font (they are only used much later in a session).
 */
export function preloadFonts(): void {
  if (typeof document === 'undefined' || !document.fonts?.load) return
  for (const spec of ['bold 64px "Tangerine"', '400 48px "Storm Gust"']) {
    document.fonts.load(spec).catch(() => { /* fallback font stays */ })
  }
}
