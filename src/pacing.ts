/**
 * Shared pacing constants (in milliseconds, except `typingCps` in chars/sec).
 * Every beat is tuned so a viewer can orient, read, follow pointer motion,
 * register state changes, and experience a seamless loop.
 */
export interface PaceConfig {
	/** Viewer orients after a new screen appears. */
	afterNavigation: number
	/** Base reading time before the pointer heads to the next target. */
	read: number
	/** Pointer travel duration to a target. Shorter feels robotic; longer feels lost. */
	pointerTravel: number
	/** Menu or dropdown open before choosing an item. */
	menuOpen: number
	/** Hold after a selection, click, or toggle so the result registers. */
	afterChange: number
	/** Hold after a scroll lands on a new section. */
	afterScroll: number
	/** Smooth scroll duration; must be >= 1000ms. */
	scroll: number
	/** Camera ease in or out of a zoom. */
	zoomEase: number
	/** Hold on the payoff (the moment the clip exists for). */
	payoff: number
	/** Duration for the camera/pointer return to frame 0 before loop close. */
	loopReturn: number
	/** Crossfade into frame 0 at the end of the clip so the loop has no seam (0 disables). */
	loopCrossfade: number
	/** Typing speed in characters per second (jittered deterministically per keystroke). */
	typingCps: number
}

export const DEFAULT_PACE: Readonly<PaceConfig> = {
	afterNavigation: 2200,
	read: 1500,
	pointerTravel: 650,
	menuOpen: 700,
	afterChange: 1600,
	afterScroll: 2000,
	scroll: 1600,
	zoomEase: 1000,
	payoff: 2600,
	loopReturn: 1800,
	loopCrossfade: 600,
	typingCps: 22,
}

/** Default whole-clip duration guardrail in milliseconds. */
export const DEFAULT_CLIP_BOUNDS_MS: readonly [minMs: number, maxMs: number] = [12_000, 45_000]

/** Merges partial pacing overrides onto `DEFAULT_PACE`. */
export function resolvePace(overrides?: Partial<PaceConfig>): Readonly<PaceConfig> {
	if (!overrides) return DEFAULT_PACE
	return {...DEFAULT_PACE, ...overrides}
}
